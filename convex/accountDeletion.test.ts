import agentTest from "@convex-dev/agent/test";
import { createThread } from "@convex-dev/agent";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api, components, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { insertUserRecipe } from "./lib/userRecipes";
import { initAuthTest, signedInUser, type AuthTest } from "./testing.helpers";

function initTest() {
  const t = initAuthTest();
  agentTest.register(t);
  return t;
}

afterEach(() => {
  vi.useRealTimers();
});

async function storeImage(ctx: MutationCtx) {
  return await ctx.storage.store(new Blob(["image bytes"], { type: "image/jpeg" }));
}

/** An import the way the ingestion workflow leaves it, with `ingredientCount` ingredients. */
async function createImportedRecipe(
  ctx: MutationCtx,
  userId: Id<"users">,
  title: string,
  ingredientCount = 3,
) {
  const now = Date.now();
  const url = `https://example.com/${title}`;
  const importId = await ctx.db.insert("recipeImports", {
    requestedBy: userId,
    sourceUrl: url,
    normalizedUrl: url,
    status: "completed",
    attemptCount: 1,
    createdAt: now,
    updatedAt: now,
  });
  const artifactId = await ctx.db.insert("recipeScrapeArtifacts", {
    importId,
    sourceUrl: url,
    normalizedUrl: url,
    markdown: `# ${title}`,
    truncated: false,
    scrapedAt: now,
    createdAt: now,
    updatedAt: now,
  });
  const imageStorageId = await storeImage(ctx);
  const recipeId = await ctx.db.insert("recipes", {
    importId,
    sourceUrl: url,
    normalizedSourceUrl: url,
    isPublic: false,
    title,
    imageStorageId,
    cuisines: [],
    categories: [],
    keywords: [],
    instructions: [{ position: 1, text: "Cook." }],
    createdAt: now,
    updatedAt: now,
  });
  const ingredientIds: Id<"recipeIngredients">[] = [];
  for (let position = 1; position <= ingredientCount; position += 1) {
    ingredientIds.push(
      await ctx.db.insert("recipeIngredients", {
        recipeId,
        position,
        originalText: `ingredient ${position}`,
        name: `ingredient ${position}`,
        normalizedName: `ingredient ${position}`,
        isOptional: false,
      }),
    );
  }
  const threadId = await createThread(ctx, components.agent, { userId, title: `Recipe import ${importId}` });
  await ctx.db.patch(importId, { recipeId, scrapeArtifactId: artifactId, agentThreadId: threadId });
  await ctx.db.insert("savedRecipes", { userId, recipeId, notes: "my notes", isFavorite: true, createdAt: now, updatedAt: now });
  return { importId, artifactId, imageStorageId, recipeId, ingredientIds, threadId };
}

type CreatedRecipe = Awaited<ReturnType<typeof createImportedRecipe>>;

async function expectRecipeGone(ctx: MutationCtx, created: CreatedRecipe) {
  expect(await ctx.db.get(created.importId)).toBeNull();
  expect(await ctx.db.get(created.artifactId)).toBeNull();
  expect(await ctx.db.get(created.recipeId)).toBeNull();
  for (const id of created.ingredientIds) expect(await ctx.db.get(id)).toBeNull();
  expect(await ctx.db.system.get(created.imageStorageId)).toBeNull();
  expect(await ctx.runQuery(components.agent.threads.getThread, { threadId: created.threadId })).toBeNull();
}

async function expectRecipeKept(ctx: MutationCtx, created: CreatedRecipe) {
  expect(await ctx.db.get(created.importId)).not.toBeNull();
  expect(await ctx.db.get(created.artifactId)).not.toBeNull();
  expect(await ctx.db.get(created.recipeId)).not.toBeNull();
  for (const id of created.ingredientIds) expect(await ctx.db.get(id)).not.toBeNull();
  expect(await ctx.db.system.get(created.imageStorageId)).not.toBeNull();
  expect(await ctx.runQuery(components.agent.threads.getThread, { threadId: created.threadId })).not.toBeNull();
}

async function runDeletion(t: AuthTest, as: ReturnType<AuthTest["withIdentity"]>) {
  vi.useFakeTimers();
  await as.mutation(api.users.deleteAccount, { confirmation: "DELETE" });
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  vi.useRealTimers();
}

describe("account deletion", () => {
  it("removes the user's recipes, ingredients, images, artifacts, imports and agent threads", async () => {
    const t = initTest();
    const leaving = await signedInUser(t, "leaving@example.com");
    const staying = await signedInUser(t, "staying@example.com");

    const fixture = await t.run(async (ctx) => {
      const imported = await createImportedRecipe(ctx, leaving.userId, "leaving-imported");
      // More ingredients than one deletion run removes.
      const large = await createImportedRecipe(ctx, leaving.userId, "leaving-large", 120);
      const manualRecipeId = await insertUserRecipe(ctx, leaving.userId, {
        title: "Manual",
        ingredients: ["1 cup flour", "2 eggs"],
        instructions: ["Mix."],
      });
      const manualImage = await storeImage(ctx);
      await ctx.db.patch(manualRecipeId, { imageStorageId: manualImage });
      // As `fillFromImport` leaves it when the user kept the draft too.
      await ctx.db.patch(large.recipeId, { imageStorageId: imported.imageStorageId });
      await ctx.storage.delete(large.imageStorageId);
      // A recipe the user removed earlier is still theirs.
      await ctx.db.patch(imported.recipeId, { deletedAt: Date.now() });
      const other = await createImportedRecipe(ctx, staying.userId, "staying-imported");
      await ctx.db.insert("searchRequests", { userId: leaving.userId });
      await ctx.db.insert("searchRequests", { userId: staying.userId });
      return { imported, large, manualRecipeId, manualImage, other };
    });

    await runDeletion(t, leaving.as);

    await t.run(async (ctx) => {
      expect(await ctx.db.get(leaving.userId)).toBeNull();
      await expectRecipeGone(ctx, fixture.imported);
      await expectRecipeGone(ctx, { ...fixture.large, imageStorageId: fixture.imported.imageStorageId });
      expect(await ctx.db.get(fixture.manualRecipeId)).toBeNull();
      expect(await ctx.db.system.get(fixture.manualImage)).toBeNull();

      const leftovers = {
        imports: await ctx.db.query("recipeImports").collect(),
        recipes: await ctx.db.query("recipes").collect(),
        ingredients: await ctx.db.query("recipeIngredients").collect(),
        artifacts: await ctx.db.query("recipeScrapeArtifacts").collect(),
        saved: await ctx.db.query("savedRecipes").collect(),
        files: await ctx.db.system.query("_storage").collect(),
        searches: await ctx.db.query("searchRequests").collect(),
      };
      expect(leftovers.imports.map((row) => row._id)).toEqual([fixture.other.importId]);
      expect(leftovers.recipes.map((row) => row._id)).toEqual([fixture.other.recipeId]);
      expect(leftovers.ingredients.map((row) => row._id).sort()).toEqual([...fixture.other.ingredientIds].sort());
      expect(leftovers.artifacts.map((row) => row._id)).toEqual([fixture.other.artifactId]);
      expect(leftovers.saved.map((row) => row.userId)).toEqual([staying.userId]);
      expect(leftovers.files.map((row) => row._id)).toEqual([fixture.other.imageStorageId]);
      expect(leftovers.searches.map((row) => row.userId)).toEqual([staying.userId]);

      await expectRecipeKept(ctx, fixture.other);
      expect(await ctx.db.get(staying.userId)).not.toBeNull();
    });
    expect(await staying.as.query(api.recipes.listBook)).toHaveLength(1);
  });

  it("deletes more imports than fit in one run", async () => {
    const t = initTest();
    const leaving = await signedInUser(t, "many@example.com");
    await t.run(async (ctx) => {
      for (let index = 0; index < 60; index += 1) {
        await insertUserRecipe(ctx, leaving.userId, {
          title: `Recipe ${index}`,
          ingredients: ["1 cup rice"],
          instructions: [],
        });
      }
    });

    await runDeletion(t, leaving.as);

    await t.run(async (ctx) => {
      expect(await ctx.db.get(leaving.userId)).toBeNull();
      expect(await ctx.db.query("recipeImports").collect()).toEqual([]);
      expect(await ctx.db.query("recipes").collect()).toEqual([]);
      expect(await ctx.db.query("recipeIngredients").collect()).toEqual([]);
      expect(await ctx.db.query("savedRecipes").collect()).toEqual([]);
    });
  });

  it("hides another user's saved copy of a removed recipe, as removing a card does", async () => {
    const t = initTest();
    const leaving = await signedInUser(t, "author@example.com");
    const staying = await signedInUser(t, "reader@example.com");
    const shared = await t.run(async (ctx) => {
      const created = await createImportedRecipe(ctx, leaving.userId, "shared");
      await ctx.db.patch(created.recipeId, { isPublic: true });
      return created;
    });
    await staying.as.mutation(api.recipeCards.addToBook, { recipeId: shared.recipeId });
    expect(await staying.as.query(api.recipes.listBook)).toHaveLength(1);

    await runDeletion(t, leaving.as);

    await t.run(async (ctx) => {
      await expectRecipeGone(ctx, shared);
    });
    expect(await staying.as.query(api.recipes.listBook)).toEqual([]);
  });

  it("finishes a deletion that was already past the recipe stages", async () => {
    const t = initTest();
    const { userId, threadId, otherThreadId } = await t.run(async (ctx) => {
      const userId = await ctx.db.insert("users", {
        createdAt: Date.now(),
        deletionRequestedAt: Date.now(),
        deletionStage: "groceryLists",
      });
      const otherUserId = await ctx.db.insert("users", { createdAt: Date.now() });
      return {
        userId,
        threadId: await createThread(ctx, components.agent, { userId }),
        otherThreadId: await createThread(ctx, components.agent, { userId: otherUserId }),
      };
    });

    vi.useFakeTimers();
    await t.mutation(internal.users.continueAccountDeletion, { userId });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    vi.useRealTimers();

    await t.run(async (ctx) => {
      expect(await ctx.db.get(userId)).toBeNull();
      expect(await ctx.runQuery(components.agent.threads.getThread, { threadId })).toBeNull();
      expect(await ctx.runQuery(components.agent.threads.getThread, { threadId: otherThreadId })).not.toBeNull();
    });
  });
});
