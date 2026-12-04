import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { groceryCategory } from "./groceryCategory";

export const MAX_LIST_ITEMS = 500;

export function validListName(value: string) {
  const name = value.trim();
  if (name.length === 0 || name.length > 200) {
    throw new Error("List name must be between 1 and 200 characters");
  }
  return name;
}

export async function catalogCategory(
  ctx: QueryCtx | MutationCtx,
  ingredientId: Id<"ingredients"> | undefined,
) {
  if (ingredientId === undefined) return undefined;
  return groceryCategory((await ctx.db.get(ingredientId))?.category);
}

export function sourceRecipeIdsOf(lists: Doc<"groceryLists">[], ...extra: Id<"recipes">[]) {
  return [...new Set([
    ...lists.flatMap((list) => [
      ...(list.sourceRecipeIds ?? []),
      ...(list.sourceRecipeId === undefined ? [] : [list.sourceRecipeId]),
    ]),
    ...extra,
  ])].slice(0, 500);
}
