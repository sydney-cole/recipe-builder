// One grocery list per meal plan week. The list is an ordinary grocery list
// that remembers its week; "Update from plan" re-derives its plan items. The
// quantity rules are in `lib/mealPlanGrocery.ts`.
//
// What an update keeps:
// - Items added by hand (no `planKey`) are never touched.
// - Check marks, names, categories and order are never changed.
// - A hand-edited amount wins. Each plan item remembers the amount the plan
//   last wrote (`planQuantityText`, `planUnit`). If the item now shows a
//   different amount, the user changed it: the update keeps their amount and
//   only refreshes the remembered plan amount, which the list shows beside it.
// - A plan item whose meal left the plan is deleted, unless its amount was
//   edited by hand or another recipe was added into it; then it stays as an
//   ordinary hand-added item, so no typed input is lost.
// - A plan item the user deleted comes back on the next update while its
//   meal is still planned.
import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { catalogCategory, sourceRecipeIdsOf, validListName } from "./groceryLists";
import { requireUser } from "./lib/auth";
import { displayedQuantity, ingredientMatchKey } from "./lib/groceryMerge";
import { mealPlanEntriesInRange, validDateKey } from "./lib/mealPlan";
import {
  addDays,
  amountEdited,
  derivePlanItems,
  LEFTOVER_DAYS,
  planCooks,
  sortNotIncluded,
  type PlanEntry,
  type PlanItemSource,
} from "./lib/mealPlanGrocery";
import { canAccessRecipe } from "./lib/recipeAccess";

const MAX_LIST_ITEMS = 500;
const INGREDIENTS_PER_RECIPE = 200;
const SOURCES_PER_ITEM = 100;

const mealSlot = v.union(v.literal("breakfast"), v.literal("lunch"), v.literal("dinner"));
const slotRef = { entryId: v.id("mealPlanEntries"), date: v.string(), slot: mealSlot };
const notIncludedValidator = v.object({
  ...slotRef,
  title: v.string(),
  reason: v.union(
    v.literal("no-recipe"),
    v.literal("recipe-unavailable"),
    v.literal("no-ingredients"),
    v.literal("leftovers-earlier-week"),
    v.literal("leftovers-no-meal"),
  ),
});

type Entry = PlanEntry<Id<"mealPlanEntries">, Id<"recipes">>;

async function loadPlan(ctx: QueryCtx, userId: Id<"users">, start: string) {
  validDateKey(start);
  const entries = await mealPlanEntriesInRange(
    ctx,
    userId,
    addDays(start, -LEFTOVER_DAYS),
    addDays(start, 6 + LEFTOVER_DAYS),
  );
  const recipes = new Map<Id<"recipes">, Doc<"recipes"> | null>();
  const planEntries: Entry[] = [];
  for (const entry of entries) {
    let recipe: Doc<"recipes"> | null = null;
    if (entry.recipeId !== undefined) {
      if (!recipes.has(entry.recipeId)) {
        const found = await ctx.db.get(entry.recipeId);
        const usable = found !== null && found.deletedAt === undefined && (await canAccessRecipe(ctx, userId, found));
        recipes.set(entry.recipeId, usable ? found : null);
      }
      recipe = recipes.get(entry.recipeId) ?? null;
    }
    planEntries.push({
      entryId: entry._id,
      date: entry.date,
      slot: entry.slot,
      title: entry.title,
      isLeftovers: entry.isLeftovers,
      servings: entry.servings,
      groceryItems: entry.groceryItems ?? [],
      recipeId: entry.recipeId,
      recipe: recipe === null ? null : { title: recipe.title, servings: recipe.servings },
    });
  }
  return planCooks(planEntries, start);
}

async function deriveWeek(ctx: QueryCtx, userId: Id<"users">, start: string) {
  const plan = await loadPlan(ctx, userId, start);
  const ingredientsByRecipe = new Map<Id<"recipes">, Doc<"recipeIngredients">[]>();
  for (const cook of plan.cooks) {
    if (ingredientsByRecipe.has(cook.recipeId)) continue;
    ingredientsByRecipe.set(
      cook.recipeId,
      await ctx.db
        .query("recipeIngredients")
        .withIndex("by_recipe_and_position", (q) => q.eq("recipeId", cook.recipeId))
        .take(INGREDIENTS_PER_RECIPE),
    );
  }
  const derived = derivePlanItems(
    plan.cooks.map((cook) => ({ ...cook, ingredients: ingredientsByRecipe.get(cook.recipeId) ?? [] })),
    plan.extras,
  );
  return {
    cooks: plan.cooks,
    items: derived.items,
    notIncluded: sortNotIncluded([...plan.notIncluded, ...derived.notIncluded]),
  };
}

async function weekList(ctx: QueryCtx, userId: Id<"users">, start: string) {
  return await ctx.db
    .query("groceryLists")
    .withIndex("by_user_and_meal_plan_start", (q) => q.eq("userId", userId).eq("mealPlanStartDate", start))
    .order("desc")
    .first();
}

export const forWeek = query({
  args: { startDate: v.string() },
  returns: v.union(v.null(), v.id("groceryLists")),
  handler: async (ctx, { startDate }) => {
    const userId = await requireUser(ctx);
    return (await weekList(ctx, userId, startDate))?._id ?? null;
  },
});

/** What an update would do: each cooked meal with the leftovers it covers, and the meals left out. */
export const preview = query({
  args: { startDate: v.string() },
  returns: v.object({
    cooks: v.array(v.object({ ...slotRef, multiplier: v.number(), leftovers: v.array(v.object(slotRef)) })),
    notIncluded: v.array(notIncludedValidator),
  }),
  handler: async (ctx, { startDate }) => {
    const userId = await requireUser(ctx);
    const { cooks, notIncluded } = await deriveWeek(ctx, userId, startDate);
    return {
      cooks: cooks.map(({ entryId, date, slot, multiplier, leftovers }) => ({ entryId, date, slot, multiplier, leftovers })),
      notIncluded,
    };
  },
});

async function replacePlanSources(
  ctx: MutationCtx,
  itemId: Id<"groceryListItems">,
  sources: PlanItemSource<Id<"recipes">>[],
  now: number,
) {
  const existing = await ctx.db
    .query("groceryListItemSources")
    .withIndex("by_grocery_list_item", (q) => q.eq("groceryListItemId", itemId))
    .take(SOURCES_PER_ITEM);
  for (const source of existing) if (source.fromPlan) await ctx.db.delete(source._id);
  const kept = existing.filter((source) => !source.fromPlan);
  for (const source of sources.slice(0, Math.max(0, SOURCES_PER_ITEM - kept.length))) {
    await ctx.db.insert("groceryListItemSources", { groceryListItemId: itemId, ...source, fromPlan: true, createdAt: now });
  }
  return kept.map((source) => source.recipeId);
}

/**
 * Creates the week's grocery list from the plan, or updates it (see the
 * rules at the top of this file). `name` is used only when creating.
 */
export const sync = mutation({
  args: { startDate: v.string(), name: v.string() },
  returns: v.object({ listId: v.id("groceryLists"), created: v.boolean() }),
  handler: async (ctx, { startDate, name }) => {
    const userId = await requireUser(ctx);
    const derived = await deriveWeek(ctx, userId, startDate);
    for (const cook of derived.cooks) {
      if (cook.multiplier < 0.01 || cook.multiplier > 100) {
        throw new ConvexError(`The planned servings for ${cook.title} are too far from the recipe to scale`);
      }
    }

    const now = Date.now();
    let list = await weekList(ctx, userId, startDate);
    const created = list === null;
    if (list === null) {
      if (derived.items.length === 0) throw new ConvexError("Nothing to buy is planned for this week");
      const listId = await ctx.db.insert("groceryLists", {
        userId,
        needsInitialSave: true,
        name: validListName(name),
        mealPlanStartDate: startDate,
        status: "active",
        createdAt: now,
        updatedAt: now,
      });
      list = (await ctx.db.get(listId))!;
    }
    const listId = list._id;

    const existingItems = await ctx.db
      .query("groceryListItems")
      .withIndex("by_list", (q) => q.eq("listId", listId))
      .take(MAX_LIST_ITEMS + 1);
    const planItems = new Map<string, Doc<"groceryListItems">>();
    for (const item of existingItems) if (item.planKey !== undefined) planItems.set(item.planKey, item);
    const derivedKeys = new Set(derived.items.map((item) => item.key));
    // Lists made before updates kept hand edits have no plan items: the items
    // matching the plan are taken over rather than added a second time.
    const adopted = new Set<Id<"groceryListItems">>();
    if (list.mealPlanSyncedAt === undefined) {
      for (const item of existingItems) {
        const key = ingredientMatchKey(item);
        if (item.planKey !== undefined || !derivedKeys.has(key) || planItems.has(key)) continue;
        planItems.set(key, item);
        adopted.add(item._id);
      }
    }
    const removedCount = [...planItems.keys()].filter((key) => !derivedKeys.has(key)).length;
    const addedCount = derived.items.filter((item) => !planItems.has(item.key)).length;
    if (existingItems.length - removedCount + addedCount > MAX_LIST_ITEMS) {
      throw new ConvexError("The grocery list is full");
    }
    let nextSortOrder = existingItems.reduce((maximum, item) => Math.max(maximum, item.sortOrder), 0) + 1;
    // Recipes added to the list other than by the plan, which stay among
    // the list's recipes whatever the plan does.
    const otherRecipeIds: Id<"recipes">[] = [];
    for (const item of existingItems) {
      if (item.planKey !== undefined) continue;
      const sources = await ctx.db
        .query("groceryListItemSources")
        .withIndex("by_grocery_list_item", (q) => q.eq("groceryListItemId", item._id))
        .take(SOURCES_PER_ITEM);
      if (adopted.has(item._id)) {
        for (const source of sources) await ctx.db.delete(source._id);
      } else {
        otherRecipeIds.push(...sources.map((source) => source.recipeId));
      }
    }

    for (const item of derived.items) {
      const planAmount = { planQuantityText: displayedQuantity(item), planUnit: item.unit };
      const existing = planItems.get(item.key);
      if (existing === undefined) {
        const itemId = await ctx.db.insert("groceryListItems", {
          listId,
          ingredientId: item.ingredientId,
          name: item.name,
          normalizedName: item.normalizedName,
          quantity: item.quantity,
          quantityText: item.quantityText,
          unit: item.unit,
          category: await catalogCategory(ctx, item.ingredientId),
          notes: item.notes,
          isChecked: false,
          sortOrder: nextSortOrder++,
          planKey: item.key,
          ...planAmount,
          createdAt: now,
          updatedAt: now,
        });
        await replacePlanSources(ctx, itemId, item.sources, now);
        continue;
      }
      const edited = !adopted.has(existing._id) && amountEdited(existing, existing);
      await ctx.db.patch(existing._id, {
        planKey: item.key,
        ...(edited
          ? {}
          : { quantity: item.quantity, quantityText: item.quantityText, unit: item.unit, notes: item.notes }),
        ...planAmount,
        updatedAt: now,
      });
      otherRecipeIds.push(...(await replacePlanSources(ctx, existing._id, item.sources, now)));
    }

    for (const [key, existing] of planItems) {
      if (derivedKeys.has(key)) continue;
      const kept = await replacePlanSources(ctx, existing._id, [], now);
      otherRecipeIds.push(...kept);
      if (amountEdited(existing, existing) || kept.length > 0) {
        await ctx.db.patch(existing._id, {
          planKey: undefined,
          planQuantityText: undefined,
          planUnit: undefined,
          updatedAt: now,
        });
      } else {
        await ctx.db.delete(existing._id);
      }
    }

    const plannedRecipeIds = derived.items.flatMap((item) => item.sources.map((source) => source.recipeId));
    const sourceRecipeIds = sourceRecipeIdsOf([], ...plannedRecipeIds, ...otherRecipeIds);
    await ctx.db.patch(listId, {
      sourceRecipeIds: sourceRecipeIds.length > 0 ? sourceRecipeIds : undefined,
      mealPlanSyncedAt: now,
      updatedAt: now,
    });
    return { listId, created };
  },
});
