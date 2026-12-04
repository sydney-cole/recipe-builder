import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalMutation } from "./_generated/server";
import { deleteImportAndRecipe, deleteRecipe } from "./lib/recipeDeletion";
import { EXTRACTION_CACHE_MAX_AGE_MS } from "./recipeAgentData";
import { SEARCH_CACHE_TTL_MS } from "./recipeSearch";

const BATCH_SIZE = 50;

// An upload or a downloaded image is attached to its recipe within minutes,
// so a file this old that no recipe shows is a leftover.
const UNUSED_IMAGE_MIN_AGE_MS = 24 * 60 * 60 * 1000;

/** How long a removed recipe is kept before it and its import are deleted. */
export const REMOVED_RECIPE_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

export const runDailyCleanup = internalMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    await ctx.scheduler.runAfter(0, internal.cleanup.purgeExpiredSearches, {});
    await ctx.scheduler.runAfter(0, internal.cleanup.purgeExpiredExtractions, {});
    await ctx.scheduler.runAfter(0, internal.cleanup.purgeRemovedRecipes, {});
    await ctx.scheduler.runAfter(0, internal.cleanup.purgeOrphanedImports, {});
    await ctx.scheduler.runAfter(0, internal.cleanup.purgeUnusedImages, {});
    return null;
  },
});

// Cache rows are read oldest first. A refreshed search keeps its old
// `_creationTime` with a new `createdAt`, so it is skipped rather than deleted,
// and each run continues after the last row it read.
export const purgeExpiredSearches = internalMutation({
  args: { after: v.optional(v.number()) },
  returns: v.null(),
  handler: async (ctx, { after }) => {
    const cutoff = Date.now() - SEARCH_CACHE_TTL_MS;
    const rows = await ctx.db
      .query("recipeSearchCache")
      .withIndex("by_creation_time", (q) =>
        after === undefined ? q.lt("_creationTime", cutoff) : q.gt("_creationTime", after).lt("_creationTime", cutoff),
      )
      .take(BATCH_SIZE);
    for (const row of rows) {
      if (row.createdAt < cutoff) await ctx.db.delete(row._id);
    }
    if (rows.length === BATCH_SIZE) {
      await ctx.scheduler.runAfter(0, internal.cleanup.purgeExpiredSearches, { after: rows[rows.length - 1]._creationTime });
    }
    return null;
  },
});

export const purgeExpiredExtractions = internalMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const rows = await ctx.db
      .query("recipeExtractions")
      .withIndex("by_creation_time", (q) => q.lt("_creationTime", Date.now() - EXTRACTION_CACHE_MAX_AGE_MS))
      .take(BATCH_SIZE);
    for (const row of rows) await ctx.db.delete(row._id);
    if (rows.length === BATCH_SIZE) {
      await ctx.scheduler.runAfter(0, internal.cleanup.purgeExpiredExtractions, {});
    }
    return null;
  },
});

/**
 * Deletes recipes removed more than `REMOVED_RECIPE_RETENTION_MS` ago, with
 * the import they came from. Meal plans keep a title snapshot, and other
 * readers already treat a missing recipe as removed.
 */
export const purgeRemovedRecipes = internalMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const recipes = await ctx.db
      .query("recipes")
      .withIndex("by_deleted_at", (q) => q.gte("deletedAt", 0).lt("deletedAt", Date.now() - REMOVED_RECIPE_RETENTION_MS))
      .take(BATCH_SIZE);
    let budget = BATCH_SIZE;
    let unfinished = false;
    for (const recipe of recipes) {
      const recipeImport = recipe.importId === undefined ? null : await ctx.db.get(recipe.importId);
      const remaining =
        recipeImport?.recipeId === recipe._id
          ? await deleteImportAndRecipe(ctx, recipeImport, budget)
          : await deleteRecipe(ctx, recipe, budget);
      if (remaining === null) {
        unfinished = true;
        break;
      }
      budget = remaining;
    }
    if (unfinished || recipes.length === BATCH_SIZE) {
      await ctx.scheduler.runAfter(0, internal.cleanup.purgeRemovedRecipes, {});
    }
    return null;
  },
});

/**
 * Account deletion used to keep a user's imports, clearing only their
 * owner, so their recipes, ingredients, images and scraped pages stayed.
 * Every import today has an owner, so one without is such a leftover.
 */
export const purgeOrphanedImports = internalMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const imports = await ctx.db
      .query("recipeImports")
      .withIndex("by_requester", (q) => q.eq("requestedBy", undefined))
      .take(BATCH_SIZE);
    let budget = BATCH_SIZE;
    let unfinished = false;
    for (const recipeImport of imports) {
      const remaining = await deleteImportAndRecipe(ctx, recipeImport, budget);
      if (remaining === null) {
        unfinished = true;
        break;
      }
      budget = remaining;
    }
    if (unfinished || imports.length === BATCH_SIZE) {
      await ctx.scheduler.runAfter(0, internal.cleanup.purgeOrphanedImports, {});
    }
    return null;
  },
});

/** Deletes stored files that no recipe shows, such as images of failed imports. */
export const purgeUnusedImages = internalMutation({
  args: { after: v.optional(v.number()) },
  returns: v.null(),
  handler: async (ctx, { after }) => {
    const cutoff = Date.now() - UNUSED_IMAGE_MIN_AGE_MS;
    const files = await ctx.db.system
      .query("_storage")
      .withIndex("by_creation_time", (q) =>
        after === undefined ? q.lt("_creationTime", cutoff) : q.gt("_creationTime", after).lt("_creationTime", cutoff),
      )
      .take(BATCH_SIZE);
    for (const file of files) {
      const holder = await ctx.db
        .query("recipes")
        .withIndex("by_image_storage_id_and_deleted_at", (q) => q.eq("imageStorageId", file._id))
        .first();
      if (holder === null) await ctx.storage.delete(file._id);
    }
    if (files.length === BATCH_SIZE) {
      await ctx.scheduler.runAfter(0, internal.cleanup.purgeUnusedImages, { after: files[files.length - 1]._creationTime });
    }
    return null;
  },
});
