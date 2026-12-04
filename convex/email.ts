import { getAuthUserId } from "@convex-dev/auth/server";
import { v } from "convex/values";
import { components, internal } from "./_generated/api";
import {
  internalAction,
  internalMutation,
  mutation,
  query,
  type MutationCtx,
} from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import {
  optionalStringField,
  primaryRecipeLinkFromMessage,
} from "./lib/urls";
import { queueRecipeSource } from "./recipeIngestion";
import { requireUser } from "./lib/auth";
import { canRetryImport } from "./lib/importAttempts";
import { importStatus } from "./schema";
import { isRateLimitError } from "./lib/rateLimits";

const inboundEmailStatus = v.union(
  v.literal("received"),
  v.literal("processing"),
  v.literal("imported"),
  v.literal("needs_review"),
  v.literal("failed"),
  v.literal("no_links"),
  v.literal("already_imported"),
);

function boundedField(value: unknown, key: string, maxLength: number) {
  return optionalStringField(value, key)?.trim().slice(0, maxLength) || undefined;
}

function messageTimestamp(message: unknown) {
  const timestamp = optionalStringField(message, "timestamp");
  if (timestamp === undefined) return Date.now();
  const parsed = Date.parse(timestamp);
  return Number.isFinite(parsed) ? parsed : Date.now();
}

export const currentInbox = query({
  args: {},
  returns: v.union(v.null(), v.object({ email: v.string() })),
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) return null;
    const inbox = await ctx.db
      .query("userInboxes")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .first();
    return inbox === null ? null : { email: inbox.email };
  },
});

/**
 * Starts creating the user's private recipe inbox if they don't have one.
 * Its address is unguessable, and mail is attributed by the inbox it arrives
 * at, because a From header can be forged.
 */
export const ensureInbox = mutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const userId = await requireUser(ctx);
    const existing = await ctx.db
      .query("userInboxes")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .first();
    if (existing === null) {
      await ctx.scheduler.runAfter(0, internal.email.createUserInbox, { userId });
    }
    return null;
  },
});

const INBOX_NAME_ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";

function randomInboxName() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return `recipes-${[...bytes].map((byte) => INBOX_NAME_ALPHABET[byte % INBOX_NAME_ALPHABET.length]).join("")}`;
}

export const createUserInbox = internalAction({
  args: { userId: v.id("users") },
  returns: v.null(),
  handler: async (ctx, { userId }) => {
    // The client id makes creation idempotent, so a repeated request returns
    // the inbox already made for this user.
    const inbox: { inbox_id: string; email: string } = await ctx.runAction(
      components.agentmail.lib.createInbox,
      {
        request: {
          username: randomInboxName(),
          display_name: "PerfectPlate recipes",
          client_id: `perfectplate-user-${userId}`,
        },
      },
    );
    await ctx.runMutation(internal.email.saveUserInbox, {
      userId,
      inboxId: inbox.inbox_id,
      email: inbox.email,
    });
    return null;
  },
});

export const saveUserInbox = internalMutation({
  args: { userId: v.id("users"), inboxId: v.string(), email: v.string() },
  returns: v.null(),
  handler: async (ctx, { userId, inboxId, email }) => {
    const user = await ctx.db.get(userId);
    const existing = await ctx.db
      .query("userInboxes")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .first();
    if (user === null || user.deletionRequestedAt !== undefined) {
      await ctx.scheduler.runAfter(0, internal.email.deleteRemoteInbox, { inboxId });
      return null;
    }
    if (existing !== null) return null;
    const now = Date.now();
    await ctx.db.insert("userInboxes", { userId, inboxId, email, createdAt: now, updatedAt: now });
    return null;
  },
});

export const deleteRemoteInbox = internalAction({
  args: { inboxId: v.string() },
  returns: v.null(),
  handler: async (ctx, { inboxId }) => {
    await ctx.runAction(components.agentmail.lib.deleteInbox, { inboxId });
    return null;
  },
});

export const recentInboundEmails = query({
  args: {},
  returns: v.array(
    v.object({
      _id: v.id("inboundRecipeEmails"),
      subject: v.optional(v.string()),
      sender: v.optional(v.string()),
      receivedAt: v.number(),
      linkCount: v.number(),
      status: inboundEmailStatus,
      recipeId: v.optional(v.id("recipes")),
    }),
  ),
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) return [];

    const emails = await ctx.db
      .query("inboundRecipeEmails")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .order("desc")
      .take(20);

    return await Promise.all(
      emails.map(async (email) => {
        // Only expose a recipe through the import explicitly selected for this
        // email. Older multi-link events may contain unrelated successful or
        // failed attempts and must not borrow a button from event history.
        const primaryImport = email.primaryImportId === undefined
          ? null
          : await ctx.db.get(email.primaryImportId);
        const ownedPrimaryImport = primaryImport?.requestedBy === userId
          ? primaryImport
          : null;
        const referencedRecipe = ownedPrimaryImport?.recipeId === undefined
          ? null
          : await ctx.db.get(ownedPrimaryImport.recipeId);
        const recipeId = referencedRecipe !== null && referencedRecipe.deletedAt === undefined
          ? referencedRecipe._id
          : undefined;
        let status:
          | "received"
          | "processing"
          | "imported"
          | "needs_review"
          | "failed"
          | "no_links"
          | "already_imported";

        if (email.linkCount === 0) status = "no_links";
        else if (ownedPrimaryImport?.status === "failed") status = "failed";
        else if (ownedPrimaryImport !== null && !["completed", "needs_review"].includes(ownedPrimaryImport.status)) status = "processing";
        else if (email.queuedCount === 0) status = "already_imported";
        else if (ownedPrimaryImport === null) status = "failed";
        else if (ownedPrimaryImport.status === "needs_review" && recipeId !== undefined) status = "needs_review";
        else if (ownedPrimaryImport.status === "completed" && recipeId !== undefined) status = "imported";
        else status = "failed";

        return {
          _id: email._id,
          subject: email.subject,
          sender: email.sender,
          receivedAt: email.receivedAt,
          linkCount: email.linkCount,
          status,
          recipeId,
        };
      }),
    );
  },
});

export const recentImports = query({
  args: {},
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) return [];
    return await ctx.db
      .query("recipeImports")
      .withIndex("by_requester", (q) => q.eq("requestedBy", userId))
      .order("desc")
      .take(20);
  },
});

export const importResult = query({
  args: { importId: v.id("recipeImports") },
  returns: v.union(
    v.null(),
    v.object({
      status: importStatus,
      recipeId: v.optional(v.id("recipes")),
      title: v.optional(v.string()),
      description: v.optional(v.string()),
      sourceUrl: v.string(),
      errorMessage: v.optional(v.string()),
      canRetry: v.boolean(),
    }),
  ),
  handler: async (ctx, { importId }) => {
    const userId = await requireUser(ctx);
    const recipeImport = await ctx.db.get(importId);
    if (recipeImport === null || recipeImport.requestedBy !== userId) return null;
    const recipe =
      recipeImport.recipeId === undefined
        ? null
        : await ctx.db.get(recipeImport.recipeId);
    return {
      status: recipeImport.status,
      recipeId: recipeImport.recipeId,
      title: recipe?.title,
      description: recipe?.description,
      sourceUrl: recipeImport.sourceUrl,
      errorMessage: recipeImport.errorMessage,
      canRetry: canRetryImport(recipeImport),
    };
  },
});

export const queueUrl = mutation({
  args: {
    sourceUrl: v.string(),
  },
  returns: v.id("recipeImports"),
  handler: async (ctx, { sourceUrl }) => {
    const userId = await requireUser(ctx);
    const queued = await queueRecipeSource(ctx, {
      userId,
      sourceUrl,
      sourceKind: "direct",
    });
    return queued.importId;
  },
});

/** The account whose private inbox received a message, unless it is being deleted. */
async function inboxOwner(ctx: MutationCtx, inboxId: string) {
  const inbox = await ctx.db
    .query("userInboxes")
    .withIndex("by_inbox", (q) => q.eq("inboxId", inboxId))
    .unique();
  if (inbox === null) return null;
  const user = await ctx.db.get(inbox.userId);
  return user === null || user.deletionRequestedAt !== undefined ? null : user;
}

export const onMessageReceived = internalMutation({
  args: { message: v.any(), thread: v.any(), eventId: v.string() },
  returns: v.object({ queued: v.number() }),
  handler: async (ctx, { message, eventId }) => {
    const sourceEventId = eventId.trim().slice(0, 500);
    if (sourceEventId.length === 0) return { queued: 0 };
    const inboxId = optionalStringField(message, "inbox_id");
    if (inboxId === undefined) return { queued: 0 };

    const user = await inboxOwner(ctx, inboxId);
    if (user === null) return { queued: 0 };

    const alreadyHandled = await ctx.db
      .query("inboundRecipeEmails")
      .withIndex("by_event", (q) => q.eq("eventId", sourceEventId))
      .unique();
    if (alreadyHandled !== null) return { queued: 0 };

    const sourceMessageId = boundedField(message, "message_id", 500);
    const sourceSubject = boundedField(message, "subject", 300);
    // Forwarded messages commonly contain unrelated links in signatures and
    // footers. Import only the first plausible recipe page from each email.
    const links = primaryRecipeLinkFromMessage(message);
    let queued = 0;
    let primaryImportId: Id<"recipeImports"> | undefined;

    for (const normalizedUrl of links) {
      let result;
      try {
        result = await queueRecipeSource(ctx, {
          userId: user._id,
          sourceUrl: normalizedUrl,
          sourceKind: "email",
          sourceMessageId,
          sourceEventId,
          sourceSubject,
        });
      } catch (error) {
        if (isRateLimitError(error, "import_rate_limited")) break;
        throw error;
      }
      primaryImportId ??= result.importId;
      if (result.queued) queued += 1;
    }

    await ctx.db.insert("inboundRecipeEmails", {
      userId: user._id,
      inboxId,
      eventId: sourceEventId,
      messageId: sourceMessageId,
      sender: boundedField(message, "from", 320),
      subject: sourceSubject,
      receivedAt: messageTimestamp(message),
      linkCount: links.length,
      queuedCount: queued,
      primaryImportId,
    });

    return { queued };
  },
});
