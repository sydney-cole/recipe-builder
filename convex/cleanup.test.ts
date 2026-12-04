import { Blob as NodeBlob } from "node:buffer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { insertUserRecipe } from "./lib/userRecipes";
import { initAuthTest, signedInUser, type AuthTest } from "./testing.helpers";

const DAY = 24 * 60 * 60 * 1000;

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

async function finishScheduled(t: AuthTest) {
  await t.finishAllScheduledFunctions(vi.runAllTimers);
}

async function storeFile(ctx: MutationCtx) {
  return await ctx.storage.store(new NodeBlob(["image"], { type: "image/png" }) as unknown as Blob);
}

/** A recipe with an image, a scrape artifact and two ingredients, as an import leaves it. */
async function importedRecipe(ctx: MutationCtx, requestedBy: Id<"users"> | undefined, title: string) {
  const now = Date.now();
  const url = `https://example.com/${title}`;
  const importId = await ctx.db.insert("recipeImports", {
    requestedBy,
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
  const imageStorageId = await storeFile(ctx);
  const recipeId = await insertUserRecipe(ctx, requestedBy ?? (await ctx.db.insert("users", {})), {
    title,
    ingredients: ["1 cup rice", "2 eggs"],
    instructions: ["Cook."],
  });
  const recipe = await ctx.db.get(recipeId);
  // `insertUserRecipe` makes its own import; point the recipe at this one instead.
  if (recipe?.importId !== undefined) await ctx.db.delete(recipe.importId);
  await ctx.db.patch(recipeId, { importId, imageStorageId });
  await ctx.db.patch(importId, { recipeId, scrapeArtifactId: artifactId });
  return { importId, artifactId, recipeId, imageStorageId };
}

async function expectGone(t: AuthTest, created: Awaited<ReturnType<typeof importedRecipe>>) {
  await t.run(async (ctx) => {
    expect(await ctx.db.get(created.importId)).toBeNull();
    expect(await ctx.db.get(created.artifactId)).toBeNull();
    expect(await ctx.db.get(created.recipeId)).toBeNull();
    expect(await ctx.db.system.get(created.imageStorageId)).toBeNull();
    const ingredients = await ctx.db
      .query("recipeIngredients")
      .withIndex("by_recipe_and_position", (q) => q.eq("recipeId", created.recipeId))
      .collect();
    expect(ingredients).toEqual([]);
  });
}

async function expectKept(t: AuthTest, created: Awaited<ReturnType<typeof importedRecipe>>) {
  await t.run(async (ctx) => {
    expect(await ctx.db.get(created.importId)).not.toBeNull();
    expect(await ctx.db.get(created.recipeId)).not.toBeNull();
    expect(await ctx.db.system.get(created.imageStorageId)).not.toBeNull();
  });
}

describe("daily cleanup", () => {
  it("deletes expired cache rows and keeps fresh ones", async () => {
    const t = initAuthTest();
    const extraction = {
      title: "Rice",
      description: null,
      sourceSite: null,
      sourceAuthor: null,
      yieldText: null,
      servings: null,
      prepTimeMinutes: null,
      cookTimeMinutes: null,
      totalTimeMinutes: null,
      cuisines: [],
      categories: [],
      keywords: [],
      ingredients: [],
      instructions: [],
      warnings: [],
    };
    await t.mutation(internal.recipeSearch.store, { normalizedQuery: "old", results: [] });
    await t.mutation(internal.recipeSearch.store, { normalizedQuery: "refreshed", results: [] });
    await t.mutation(internal.recipeAgentData.cacheExtraction, {
      normalizedUrl: "https://example.com/old",
      model: "test",
      extraction,
    });
    vi.advanceTimersByTime(31 * DAY);
    await t.mutation(internal.recipeSearch.store, { normalizedQuery: "refreshed", results: [] });
    await t.mutation(internal.recipeSearch.store, { normalizedQuery: "fresh", results: [] });
    await t.mutation(internal.recipeAgentData.cacheExtraction, {
      normalizedUrl: "https://example.com/fresh",
      model: "test",
      extraction,
    });

    await t.mutation(internal.cleanup.runDailyCleanup, {});
    await finishScheduled(t);

    await t.run(async (ctx) => {
      const searches = await ctx.db.query("recipeSearchCache").collect();
      expect(searches.map((row) => row.normalizedQuery).sort()).toEqual(["fresh", "refreshed"]);
      const extractions = await ctx.db.query("recipeExtractions").collect();
      expect(extractions.map((row) => row.normalizedUrl)).toEqual(["https://example.com/fresh"]);
    });
  });

  it("deletes recipes removed more than 30 days ago, with their imports", async () => {
    const t = initAuthTest();
    const ada = await signedInUser(t, "ada@example.com");
    const { old, recent, active } = await t.run(async (ctx) => ({
      old: await importedRecipe(ctx, ada.userId, "old"),
      recent: await importedRecipe(ctx, ada.userId, "recent"),
      active: await importedRecipe(ctx, ada.userId, "active"),
    }));
    await ada.as.mutation(api.recipeCards.removeCard, { recipeId: old.recipeId });
    vi.advanceTimersByTime(31 * DAY);
    await ada.as.mutation(api.recipeCards.removeCard, { recipeId: recent.recipeId });

    await t.mutation(internal.cleanup.runDailyCleanup, {});
    await finishScheduled(t);

    await expectGone(t, old);
    await expectKept(t, recent);
    await expectKept(t, active);
  });

  it("deletes the imports and recipes that the old account deletion left without an owner", async () => {
    const t = initAuthTest();
    const ada = await signedInUser(t, "ada@example.com");
    const { orphans, owned } = await t.run(async (ctx) => {
      const orphans = [];
      for (let index = 0; index < 60; index += 1) orphans.push(await importedRecipe(ctx, undefined, `orphan-${index}`));
      return { orphans, owned: await importedRecipe(ctx, ada.userId, "owned") };
    });

    await t.mutation(internal.cleanup.runDailyCleanup, {});
    await finishScheduled(t);

    for (const orphan of orphans) await expectGone(t, orphan);
    await expectKept(t, owned);
  });

  it("deletes day-old files no recipe shows", async () => {
    const t = initAuthTest();
    const ada = await signedInUser(t, "ada@example.com");
    const { unused, shown } = await t.run(async (ctx) => ({
      unused: await storeFile(ctx),
      shown: await importedRecipe(ctx, ada.userId, "shown"),
    }));
    vi.advanceTimersByTime(2 * DAY);
    const fresh = await t.run(storeFile);

    await t.mutation(internal.cleanup.runDailyCleanup, {});
    await finishScheduled(t);

    await t.run(async (ctx) => {
      expect(await ctx.db.system.get(unused)).toBeNull();
      expect(await ctx.db.system.get(fresh)).not.toBeNull();
    });
    await expectKept(t, shown);
  });
});

describe("unverified account cleanup", () => {
  it("deletes every stale unverified account, past one batch", async () => {
    const t = initAuthTest();
    await t.run(async (ctx) => {
      for (let index = 0; index < 250; index += 1) await ctx.db.insert("users", { createdAt: Date.now() });
    });
    vi.advanceTimersByTime(2 * DAY);
    const recent = await t.run((ctx) => ctx.db.insert("users", { createdAt: Date.now() }));

    await t.mutation(internal.users.deleteUnverifiedUsers, {});
    await finishScheduled(t);

    await t.run(async (ctx) => {
      expect((await ctx.db.query("users").collect()).map((user) => user._id)).toEqual([recent]);
    });
  });
});

describe("grocery list removal", () => {
  it("deletes every item of a list longer than one batch", async () => {
    const t = initAuthTest();
    const ada = await signedInUser(t, "ada@example.com");
    const listId = await t.run(async (ctx) => {
      const now = Date.now();
      const listId = await ctx.db.insert("groceryLists", {
        userId: ada.userId,
        name: "Huge",
        status: "active",
        createdAt: now,
        updatedAt: now,
      });
      for (let index = 0; index < 650; index += 1) {
        await ctx.db.insert("groceryListItems", {
          listId,
          name: `item ${index}`,
          normalizedName: `item ${index}`,
          isChecked: false,
          sortOrder: index,
          createdAt: now,
          updatedAt: now,
        });
      }
      return listId;
    });

    await ada.as.mutation(api.groceryLists.removeList, { listId });
    await finishScheduled(t);

    await t.run(async (ctx) => {
      expect(await ctx.db.get(listId)).toBeNull();
      expect(await ctx.db.query("groceryListItems").collect()).toEqual([]);
    });
  });
});
