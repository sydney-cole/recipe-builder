// Pure rules for turning a week of the meal plan into grocery items. The
// Convex side (`convex/mealPlanGrocery.ts`) loads entries, recipes and
// ingredients and writes the list; everything decided about quantities lives
// here, so the client can share `amountEdited`.
import { v } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import {
  canonicalIngredientName,
  combinedNotes,
  displayedQuantity,
  groceryIngredient,
  groceryItemForDisplay,
  ingredientMatchKey,
  mergedAmount,
  normalizedIngredientUnit,
  normalizeIngredientName,
  scaledIngredient,
  strictNumericQuantity,
} from "./groceryMerge";
import { parseManualIngredient } from "./manualIngredient";

export const MEAL_SLOT_ORDER = ["breakfast", "lunch", "dinner"] as const;
export type MealSlot = (typeof MEAL_SLOT_ORDER)[number];
export const mealSlotValidator = v.union(v.literal("breakfast"), v.literal("lunch"), v.literal("dinner"));

export const MAX_SERVINGS = 100;

export const QUICK_PICKS = ["Leftovers", "Eating out"];

export function isQuickPick(title: string) {
  return QUICK_PICKS.some((pick) => pick.toLowerCase() === title.trim().toLowerCase());
}

/** Leftovers are eaten at most this many days after the meal they come from. */
export const LEFTOVER_DAYS = 6;

export function addDays(dateKey: string, days: number) {
  const date = new Date(`${dateKey}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export type PlanEntry<E extends string = string, R extends string = string> = {
  entryId: E;
  date: string;
  slot: MealSlot;
  title: string;
  isLeftovers: boolean;
  servings?: number;
  groceryItems: string[];
  recipeId?: R;
  /** Set when the recipe exists, is not deleted and the user can open it. */
  recipe: { title: string; servings?: number } | null;
};

export type SlotRef<E extends string = string> = { entryId: E; date: string; slot: MealSlot };

export type NotIncludedReason =
  | "no-recipe"
  | "recipe-unavailable"
  | "no-ingredients"
  | "leftovers-earlier-week"
  | "leftovers-no-meal";
export type NotIncluded<E extends string = string> = SlotRef<E> & { title: string; reason: NotIncludedReason };

export type PlannedCook<E extends string = string, R extends string = string> = SlotRef<E> & {
  recipeId: R;
  title: string;
  /** Leftovers entries, this week or within six days after, eating this meal. */
  leftovers: SlotRef<E>[];
  multiplier: number;
};

function slotOrder(entry: { date: string; slot: MealSlot }) {
  return `${entry.date}:${MEAL_SLOT_ORDER.indexOf(entry.slot)}`;
}

function bySlotOrder(first: { date: string; slot: MealSlot }, second: { date: string; slot: MealSlot }) {
  return slotOrder(first).localeCompare(slotOrder(second));
}

function ref<E extends string>(entry: PlanEntry<E>): SlotRef<E> {
  return { entryId: entry.entryId, date: entry.date, slot: entry.slot };
}

/**
 * How many batches of a recipe to buy for one cooked meal: the meal's planned
 * servings over the recipe's own, once for the meal and once more for each
 * leftovers meal that eats it. A recipe with no servings recorded is used as
 * written for each of those meals.
 */
export function portionMultiplier(recipeServings: number | undefined, mealServings: number | undefined, leftovers: number) {
  const meals = 1 + leftovers;
  if (recipeServings === undefined || !Number.isFinite(recipeServings) || recipeServings <= 0) return meals;
  return ((mealServings ?? recipeServings) / recipeServings) * meals;
}

/**
 * The cooked meals in the week starting `start`, with the leftovers each one
 * covers, and the week's meals that add nothing to the list. `entries` must
 * cover six days either side of the week, so leftovers can be matched to a
 * meal cooked just before it and leftovers next week still count toward a
 * meal cooked this week. A leftovers entry belongs to the latest earlier
 * meal that cooks the same recipe within six days.
 */
export function planCooks<E extends string, R extends string>(entries: PlanEntry<E, R>[], start: string) {
  const end = addDays(start, 6);
  const inWeek = (entry: { date: string }) => entry.date >= start && entry.date <= end;
  const sorted = [...entries].sort(bySlotOrder);
  const cooked = sorted.filter((entry) => !entry.isLeftovers && entry.recipeId !== undefined && entry.recipe !== null);
  const leftoversByCook = new Map<E, SlotRef<E>[]>();
  const notIncluded: NotIncluded<E>[] = [];

  for (const entry of sorted) {
    if (!entry.isLeftovers || entry.recipe === null) continue;
    const earliest = addDays(entry.date, -LEFTOVER_DAYS);
    const source = cooked.findLast(
      (cook) => cook.recipeId === entry.recipeId && cook.date >= earliest && slotOrder(cook) < slotOrder(entry),
    );
    if (source !== undefined) {
      leftoversByCook.set(source.entryId, [...(leftoversByCook.get(source.entryId) ?? []), ref(entry)]);
      if (!inWeek(source) && inWeek(entry)) {
        notIncluded.push({ ...ref(entry), title: entry.recipe.title, reason: "leftovers-earlier-week" });
      }
    } else if (inWeek(entry)) {
      notIncluded.push({ ...ref(entry), title: entry.recipe.title, reason: "leftovers-no-meal" });
    }
  }

  const cooks: PlannedCook<E, R>[] = [];
  for (const entry of sorted) {
    if (!inWeek(entry) || entry.isLeftovers) continue;
    if (entry.recipeId !== undefined && entry.recipe !== null) {
      const leftovers = leftoversByCook.get(entry.entryId) ?? [];
      cooks.push({
        ...ref(entry),
        recipeId: entry.recipeId,
        title: entry.recipe.title,
        leftovers,
        multiplier: portionMultiplier(entry.recipe.servings, entry.servings, leftovers.length),
      });
    } else if (entry.recipeId !== undefined) {
      notIncluded.push({ ...ref(entry), title: entry.title, reason: "recipe-unavailable" });
    } else if (entry.groceryItems.length === 0 && !isQuickPick(entry.title)) {
      notIncluded.push({ ...ref(entry), title: entry.title, reason: "no-recipe" });
    }
  }
  const extras = sorted.filter((entry) => inWeek(entry) && entry.recipeId === undefined && entry.groceryItems.length > 0);
  return { cooks, extras, notIncluded };
}

export type PlanItemSource<R extends string = string> = {
  recipeId: R;
  recipeIngredientId: Id<"recipeIngredients">;
  servingsMultiplier: number;
  quantityAdded?: number;
  quantityTextAdded?: string;
};

export type PlanItem<R extends string = string> = {
  /** `ingredientMatchKey` of the merged grocery; identifies it across updates. */
  key: string;
  ingredientId?: Id<"ingredients">;
  name: string;
  normalizedName: string;
  quantity?: number;
  quantityText?: string;
  unit?: string;
  notes?: string;
  sources: PlanItemSource<R>[];
};

type Grocery = {
  ingredientId?: Id<"ingredients">;
  name: string;
  normalizedName: string;
  quantity?: number;
  quantityText?: string;
  unit?: string;
  notes?: string;
};

/**
 * The week's groceries: each cooked meal's required ingredients scaled by its
 * multiplier, plus the items typed for meals without a recipe, merged with
 * the grocery list's own matching and unit conversion. A cooked recipe with
 * no required ingredients adds nothing and is reported instead.
 */
export function derivePlanItems<E extends string, R extends string>(
  cooks: Array<PlannedCook<E, R> & { ingredients: Doc<"recipeIngredients">[] }>,
  extras: PlanEntry<E, R>[],
) {
  const items = new Map<string, PlanItem<R>>();
  const notIncluded: NotIncluded<E>[] = [];

  function add(grocery: Grocery, source?: PlanItemSource<R>) {
    const key = ingredientMatchKey(grocery);
    const existing = items.get(key);
    if (existing === undefined) {
      items.set(key, {
        key,
        ingredientId: grocery.ingredientId,
        name: normalizeIngredientName(grocery.name),
        normalizedName: grocery.normalizedName,
        quantity: grocery.quantity,
        quantityText: grocery.quantityText,
        unit: normalizedIngredientUnit(grocery.name, grocery.unit),
        notes: grocery.notes,
        sources: source === undefined ? [] : [source],
      });
      return;
    }
    const canonicalName = canonicalIngredientName(grocery.name);
    const amount = mergedAmount(canonicalName, existing, grocery);
    existing.name = canonicalName;
    existing.normalizedName = canonicalName;
    existing.quantity = amount.quantity;
    existing.quantityText = amount.quantityText;
    existing.unit = amount.unit;
    existing.notes = combinedNotes(existing.notes, grocery.notes);
    if (existing.ingredientId !== grocery.ingredientId) existing.ingredientId = undefined;
    if (source !== undefined) existing.sources.push(source);
  }

  for (const cook of cooks) {
    const required = cook.ingredients.filter((ingredient) => !ingredient.isOptional);
    if (required.length === 0) {
      notIncluded.push({ entryId: cook.entryId, date: cook.date, slot: cook.slot, title: cook.title, reason: "no-ingredients" });
      continue;
    }
    for (const ingredient of required.map(groceryIngredient)) {
      const scaled = scaledIngredient(ingredient, cook.multiplier);
      add(scaled, {
        recipeId: cook.recipeId,
        recipeIngredientId: ingredient._id,
        servingsMultiplier: cook.multiplier,
        quantityAdded: scaled.quantity,
        quantityTextAdded: scaled.quantityText,
      });
    }
  }
  for (const entry of extras) {
    for (const text of entry.groceryItems) {
      const { name, normalizedName, quantity, quantityText, unit } = groceryItemForDisplay(parseManualIngredient(text));
      add({ name, normalizedName, quantity, quantityText, unit });
    }
  }
  return { items: [...items.values()], notIncluded };
}

export function sortNotIncluded<E extends string>(items: NotIncluded<E>[]) {
  return [...items].sort(bySlotOrder);
}

type Amount = { name: string; quantity?: number; quantityText?: string; unit?: string };

/**
 * Whether a plan-derived item's amount was changed by hand since the plan
 * last wrote it. The list editor saves every row's quantity as text, so this
 * compares what is shown (numbers as numbers, units by their normal names)
 * rather than the stored fields.
 */
export function amountEdited(item: Amount, plan: { planQuantityText?: string; planUnit?: string }) {
  if (normalizedIngredientUnit(item.name, item.unit) !== normalizedIngredientUnit(item.name, plan.planUnit)) {
    return true;
  }
  const shownText = displayedQuantity(item);
  const current = strictNumericQuantity({ quantityText: shownText });
  const planned = strictNumericQuantity({ quantityText: plan.planQuantityText });
  if (current !== undefined && planned !== undefined) return Math.abs(current - planned) > 1e-9;
  const shown = (value?: string) => (value ?? "").trim().toLowerCase();
  return shown(shownText) !== shown(plan.planQuantityText);
}
