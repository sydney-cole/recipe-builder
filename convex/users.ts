import { getAuthUserId } from "@convex-dev/auth/server";
import { v } from "convex/values";
import { cancel as cancelWorkflow, type WorkflowId } from "@convex-dev/workflow";
import { components, internal } from "./_generated/api";
import type { Doc, Id, TableNames } from "./_generated/dataModel";
import { internalMutation, mutation, query, type MutationCtx } from "./_generated/server";
import { requireUser } from "./lib/auth";

const UNVERIFIED_USER_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const UNVERIFIED_USER_BATCH_SIZE = 100;

const emailPasswordMethod = v.object({
  name: v.literal("emailPassword"),
  profile: v.object({}),
});

/**
 * Convex Auth's `createUser` callback for email and password sign-up. The
 * method passes no profile data, and the row is created before the emailed
 * link is opened, so the user starts without an email (see `syncUserEmail`).
 */
export const createUserEmailPassword = internalMutation({
  args: { method: emailPasswordMethod },
  returns: v.id("users"),
  handler: async (ctx) => {
    return await ctx.db.insert("users", { createdAt: Date.now() });
  },
});

/**
 * Convex Auth's `onSignIn` callback. Copies the user's primary verified email
 * from the auth email component, so `users.email` is set only for addresses
 * whose owner opened the confirmation link.
 */
export const syncUserEmail = internalMutation({
  args: { method: emailPasswordMethod, userId: v.id("users") },
  returns: v.null(),
  handler: async (ctx, { userId }) => {
    await copyVerifiedEmail(ctx, userId);
    return null;
  },
});

/**
 * Copies the user's primary verified email from the auth email component
 * onto `users.email`. Runs at every sign-in and after an email change.
 */
export async function copyVerifiedEmail(ctx: MutationCtx, userId: Id<"users">) {
  const user = await ctx.db.get(userId);
  if (user === null) return;
  const primaryEmail = await ctx.runQuery(components.authEmail.verifiedEmails.getPrimaryEmail, { userId });
  // Forwarded mail is matched on the lowercased sender address.
  const email = primaryEmail?.trim().toLowerCase();
  if (email !== undefined && email !== user.email) {
    await ctx.db.patch(userId, { email, updatedAt: Date.now() });
  }
}

/**
 * Deletes accounts whose confirmation link was never opened. Sign-up creates
 * the user before the link is opened, and a new link means signing up again,
 * so these rows can never sign in once their link has expired.
 */
export const deleteUnverifiedUsers = internalMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const cutoff = Date.now() - UNVERIFIED_USER_MAX_AGE_MS;
    // Oldest first, so the stale rows come before any recent sign-ups.
    const candidates = await ctx.db
      .query("users")
      .withIndex("email", (q) => q.eq("email", undefined))
      .take(UNVERIFIED_USER_BATCH_SIZE);
    for (const user of candidates) {
      const createdAt = user.createdAt ?? user._creationTime;
      if (user.deletionStage === undefined && createdAt < cutoff) {
        await ctx.db.delete(user._id);
      }
    }
    return null;
  },
});

/** Returns the signed-in user's profile, or null for an anonymous client. */
export const current = query({
  args: {},
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) return null;
    const user = await ctx.db.get(userId);
    return user?.deletionRequestedAt === undefined ? user : null;
  },
});

/** Updates the editable portion of the signed-in user's profile. */
export const updateProfile = mutation({
  args: { name: v.string() },
  returns: v.null(),
  handler: async (ctx, { name }) => {
    const userId = await requireUser(ctx);

    const normalizedName = name.trim();
    if (normalizedName.length === 0) throw new Error("Name is required");
    if (normalizedName.length > 100) throw new Error("Name is too long");

    await ctx.db.patch(userId, {
      name: normalizedName,
      updatedAt: Date.now(),
    });
    return null;
  },
});

/** Starts a bounded background cleanup so large accounts can be deleted safely. */
export const deleteAccount = mutation({
  args: { confirmation: v.literal("DELETE") },
  returns: v.null(),
  handler: async (ctx) => {
    const userId = await requireUser(ctx);

    await ctx.db.patch(userId, {
      deletionRequestedAt: Date.now(),
      deletionStage: "auth",
      updatedAt: Date.now(),
    });
    await ctx.scheduler.runAfter(0, internal.users.continueAccountDeletion, { userId });
    return null;
  },
});

type DeletionStage = NonNullable<Doc<"users">["deletionStage"]>;

const DELETION_BATCH_SIZE = 50;

const RUNNING_IMPORT_STATUSES = new Set<Doc<"recipeImports">["status"]>([
  "queued",
  "scraping",
  "scraped",
  "processing",
  "parsed",
]);

/** Deletes one batch of rows; resolves to true once none are left. */
function deleteRowsOf<TableName extends TableNames>(
  select: (ctx: MutationCtx, userId: Id<"users">) => { take(n: number): Promise<{ _id: Id<TableName> }[]> },
) {
  return async (ctx: MutationCtx, userId: Id<"users">) => {
    const rows = await select(ctx, userId).take(DELETION_BATCH_SIZE);
    await Promise.all(rows.map((row) => ctx.db.delete(row._id)));
    return rows.length < DELETION_BATCH_SIZE;
  };
}

async function revokeAuth(ctx: MutationCtx, userId: Id<"users">) {
  // Revoking the sessions signs the user out everywhere, and deleting the
  // verified emails frees the address. The password component has no
  // delete function; its hash is unreachable once the emails are gone.
  const sessions = await ctx.runQuery(components.auth.public.listSessions, { userId });
  await ctx.runMutation(components.auth.public.revokeSessions, {
    sessionIds: sessions.map((session) => session.sessionId),
  });
  await ctx.runMutation(components.authEmail.verifiedEmails.deleteUser, { userId });
  return true;
}

async function deleteRecipeImage(ctx: MutationCtx, recipe: Doc<"recipes">) {
  const storageId = recipe.imageStorageId;
  if (storageId === undefined) return;
  // `fillFromImport` can leave one file on two of the user's recipes; the
  // file goes with the last of them.
  const holders = await ctx.db
    .query("recipes")
    .withIndex("by_image_storage_id_and_deleted_at", (q) => q.eq("imageStorageId", storageId))
    .take(2);
  if (holders.some((holder) => holder._id !== recipe._id)) return;
  if ((await ctx.db.system.get(storageId)) !== null) await ctx.storage.delete(storageId);
}

async function cancelIngestion(ctx: MutationCtx, recipeImport: Doc<"recipeImports">) {
  if (recipeImport.workflowId === undefined || !RUNNING_IMPORT_STATUSES.has(recipeImport.status)) return;
  try {
    await cancelWorkflow(ctx, components.workflow, recipeImport.workflowId as WorkflowId);
  } catch {
    // The workflow can finish before its import's status catches up, and
    // canceling a finished workflow throws. Its steps fail once the import is gone.
  }
}

/**
 * Deletes the user's imports with everything made from them: the recipe (a
 * manual recipe has a synthetic import too), its ingredients and stored
 * image, and the scrape artifact. A run deletes at most a batch of imports
 * and a batch of ingredients; a recipe with more ingredients is finished by
 * the next run.
 */
async function deleteRecipeImports(ctx: MutationCtx, userId: Id<"users">) {
  const imports = await ctx.db
    .query("recipeImports")
    .withIndex("by_requester", (q) => q.eq("requestedBy", userId))
    .take(DELETION_BATCH_SIZE);
  let ingredientBudget = DELETION_BATCH_SIZE;
  for (const recipeImport of imports) {
    const recipe = recipeImport.recipeId === undefined ? null : await ctx.db.get(recipeImport.recipeId);
    if (recipe !== null) {
      const ingredients = await ctx.db
        .query("recipeIngredients")
        .withIndex("by_recipe_and_position", (q) => q.eq("recipeId", recipe._id))
        .take(ingredientBudget);
      await Promise.all(ingredients.map((ingredient) => ctx.db.delete(ingredient._id)));
      ingredientBudget -= ingredients.length;
      if (ingredientBudget === 0) return false;
      await deleteRecipeImage(ctx, recipe);
      await ctx.db.delete(recipe._id);
    }
    const artifacts = await ctx.db
      .query("recipeScrapeArtifacts")
      .withIndex("by_import", (q) => q.eq("importId", recipeImport._id))
      .take(DELETION_BATCH_SIZE);
    await Promise.all(artifacts.map((artifact) => ctx.db.delete(artifact._id)));
    await cancelIngestion(ctx, recipeImport);
    await ctx.db.delete(recipeImport._id);
  }
  return imports.length < DELETION_BATCH_SIZE;
}

async function deleteGroceryLists(ctx: MutationCtx, userId: Id<"users">) {
  const list = await ctx.db.query("groceryLists").withIndex("by_user", (q) => q.eq("userId", userId)).first();
  if (list === null) return true;
  const item = await ctx.db.query("groceryListItems").withIndex("by_list", (q) => q.eq("listId", list._id)).first();
  if (item === null) {
    await ctx.db.delete(list._id);
    return false;
  }
  const sources = await ctx.db
    .query("groceryListItemSources")
    .withIndex("by_grocery_list_item", (q) => q.eq("groceryListItemId", item._id))
    .take(DELETION_BATCH_SIZE);
  await Promise.all(sources.map((source) => ctx.db.delete(source._id)));
  if (sources.length < DELETION_BATCH_SIZE) await ctx.db.delete(item._id);
  return false;
}

async function deleteAgentThreads(ctx: MutationCtx, userId: Id<"users">) {
  // The component deletes the threads and their messages in its own
  // scheduled batches.
  await ctx.runMutation(components.agent.users.deleteAllForUserIdAsync, { userId });
  return true;
}

/**
 * The deletion stages in order. A stage resolves to true when it is done;
 * otherwise it runs again. Users part-way through a deletion have a stage
 * stored, so stages can be added but not renamed or removed.
 */
const DELETION_STAGES: { stage: DeletionStage; run: (ctx: MutationCtx, userId: Id<"users">) => Promise<boolean> }[] = [
  { stage: "auth", run: revokeAuth },
  {
    stage: "savedRecipes",
    run: deleteRowsOf((ctx, userId) => ctx.db.query("savedRecipes").withIndex("by_user", (q) => q.eq("userId", userId))),
  },
  {
    stage: "userInboxes",
    run: async (ctx, userId) => {
      const inboxes = await ctx.db
        .query("userInboxes")
        .withIndex("by_user", (q) => q.eq("userId", userId))
        .take(DELETION_BATCH_SIZE);
      for (const inbox of inboxes) {
        await ctx.scheduler.runAfter(0, internal.email.deleteRemoteInbox, { inboxId: inbox.inboxId });
        await ctx.db.delete(inbox._id);
      }
      return inboxes.length < DELETION_BATCH_SIZE;
    },
  },
  {
    stage: "inboundEmails",
    run: deleteRowsOf((ctx, userId) =>
      ctx.db.query("inboundRecipeEmails").withIndex("by_user", (q) => q.eq("userId", userId)),
    ),
  },
  { stage: "recipeImports", run: deleteRecipeImports },
  {
    stage: "mealPlanEntries",
    run: deleteRowsOf((ctx, userId) =>
      ctx.db.query("mealPlanEntries").withIndex("by_user_and_date", (q) => q.eq("userId", userId)),
    ),
  },
  { stage: "groceryLists", run: deleteGroceryLists },
  // The stages below were added later. They come last so that users already
  // past the earlier stages when they were added still reach them.
  { stage: "agentThreads", run: deleteAgentThreads },
  {
    stage: "searchRequests",
    run: deleteRowsOf((ctx, userId) => ctx.db.query("searchRequests").withIndex("by_user", (q) => q.eq("userId", userId))),
  },
];

export const continueAccountDeletion = internalMutation({
  args: { userId: v.id("users") },
  returns: v.null(),
  handler: async (ctx, { userId }) => {
    const user = await ctx.db.get(userId);
    if (user === null || user.deletionStage === undefined) return null;
    const index = DELETION_STAGES.findIndex(({ stage }) => stage === user.deletionStage);
    const done = await DELETION_STAGES[index].run(ctx, userId);
    const next = DELETION_STAGES[index + 1];
    if (done && next === undefined) {
      await ctx.db.delete(userId);
      return null;
    }
    if (done) await ctx.db.patch(userId, { deletionStage: next.stage, updatedAt: Date.now() });
    await ctx.scheduler.runAfter(0, internal.users.continueAccountDeletion, { userId });
    return null;
  },
});
