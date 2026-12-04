import { cancel as cancelWorkflow, type WorkflowId } from "@convex-dev/workflow";
import { components } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";

const RUNNING_IMPORT_STATUSES = new Set<Doc<"recipeImports">["status"]>([
  "queued",
  "scraping",
  "scraped",
  "processing",
  "parsed",
]);

/** Deletes a stored file unless a recipe other than `exceptRecipeId` still shows it. */
export async function deleteImageIfUnused(
  ctx: MutationCtx,
  storageId: Id<"_storage">,
  exceptRecipeId?: Id<"recipes">,
) {
  // `fillFromImport` can leave one file on two of the user's recipes; the
  // file goes with the last of them.
  const holders = await ctx.db
    .query("recipes")
    .withIndex("by_image_storage_id_and_deleted_at", (q) => q.eq("imageStorageId", storageId))
    .take(2);
  if (holders.some((holder) => holder._id !== exceptRecipeId)) return;
  if ((await ctx.db.system.get(storageId)) !== null) await ctx.storage.delete(storageId);
}

/**
 * Deletes up to `budget` of the recipe's ingredients, then, once none are
 * left, the recipe and its stored image. Resolves to the unused budget, or
 * to null when ingredients remain for a later run.
 */
export async function deleteRecipe(ctx: MutationCtx, recipe: Doc<"recipes">, budget: number) {
  const ingredients = await ctx.db
    .query("recipeIngredients")
    .withIndex("by_recipe_and_position", (q) => q.eq("recipeId", recipe._id))
    .take(budget);
  await Promise.all(ingredients.map((ingredient) => ctx.db.delete(ingredient._id)));
  const remaining = budget - ingredients.length;
  if (remaining === 0) return null;
  if (recipe.imageStorageId !== undefined) await deleteImageIfUnused(ctx, recipe.imageStorageId, recipe._id);
  await ctx.db.delete(recipe._id);
  return remaining;
}

/**
 * Deletes an import with everything made from it: the recipe (a manual
 * recipe has a synthetic import too), its ingredients and stored image, the
 * scrape artifact and the agent thread. Resolves to the unused ingredient
 * budget, or to null when the recipe has ingredients left for a later run.
 */
export async function deleteImportAndRecipe(
  ctx: MutationCtx,
  recipeImport: Doc<"recipeImports">,
  budget: number,
) {
  const recipe = recipeImport.recipeId === undefined ? null : await ctx.db.get(recipeImport.recipeId);
  let remaining = budget;
  if (recipe !== null) {
    const left = await deleteRecipe(ctx, recipe, budget);
    if (left === null) return null;
    remaining = left;
  }
  const artifacts = await ctx.db
    .query("recipeScrapeArtifacts")
    .withIndex("by_import", (q) => q.eq("importId", recipeImport._id))
    .take(10);
  await Promise.all(artifacts.map((artifact) => ctx.db.delete(artifact._id)));
  await cancelIngestion(ctx, recipeImport);
  if (recipeImport.agentThreadId !== undefined) {
    await ctx.runMutation(components.agent.threads.deleteAllForThreadIdAsync, {
      threadId: recipeImport.agentThreadId,
    });
  }
  await ctx.db.delete(recipeImport._id);
  return remaining;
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
