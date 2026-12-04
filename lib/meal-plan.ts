import type { FunctionReturnType } from "convex/server";
import { ConvexError } from "convex/values";
import type { api } from "@/convex/_generated/api";
import { DATE_KEY } from "@/convex/lib/mealPlan";
import { addDays, type MealSlot } from "@/convex/lib/mealPlanGrocery";

export type MealPlanEntry = FunctionReturnType<typeof api.mealPlans.listRange>[number];

export const MEAL_SLOTS: ReadonlyArray<{ id: MealSlot; label: string }> = [
  { id: "breakfast", label: "Breakfast" },
  { id: "lunch", label: "Lunch" },
  { id: "dinner", label: "Dinner" },
];

export { addDays, isQuickPick, MAX_SERVINGS, QUICK_PICKS, type MealSlot } from "@/convex/lib/mealPlanGrocery";

const WEEK_STARTS_ON = 0;

// Date keys are calendar days, not instants, so they are read and formatted
// in UTC; only "today" comes from the local clock.
function fromDateKey(dateKey: string) {
  return new Date(`${dateKey}T00:00:00Z`);
}

export function toDateKey(date: Date) {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${String(date.getFullYear()).padStart(4, "0")}-${month}-${day}`;
}

export function startOfWeek(dateKey: string) {
  const daysIntoWeek = (fromDateKey(dateKey).getUTCDay() - WEEK_STARTS_ON + 7) % 7;
  return addDays(dateKey, -daysIntoWeek);
}

export function weekDays(weekStart: string) {
  return Array.from({ length: 7 }, (_, index) => addDays(weekStart, index));
}

export function formatDay(dateKey: string, options: Intl.DateTimeFormatOptions) {
  return fromDateKey(dateKey).toLocaleDateString("en-US", { ...options, timeZone: "UTC" });
}

export function formatWeekRange(weekStart: string) {
  const format = (dateKey: string) => formatDay(dateKey, { month: "short", day: "numeric" });
  return `${format(weekStart)} – ${format(addDays(weekStart, 6))}`;
}

export function slotLabel(slot: MealSlot) {
  return MEAL_SLOTS.find((item) => item.id === slot)!.label;
}

export function plannedServings(entry: MealPlanEntry) {
  return entry.servings ?? entry.recipe?.servings;
}

export function weekFromParam(value: string | string[] | null | undefined) {
  return typeof value === "string" && DATE_KEY.test(value) ? startOfWeek(value) : null;
}

export function recipeHrefFromMealPlan(entry: MealPlanEntry & { recipe: NonNullable<MealPlanEntry["recipe"]> }) {
  const path = entry.recipe.isSaved ? "/app/recipe-book" : "/app/recipes";
  return `${path}/${entry.recipe.id}?mealPlanWeek=${startOfWeek(entry.date)}`;
}

export function mealPlanBackLink(mealPlanWeek: string | string[] | undefined) {
  const week = weekFromParam(mealPlanWeek);
  return week === null ? undefined : { href: `/app/meal-plan?week=${week}`, label: "Back to Meal Plan" };
}

export function mealPlanErrorMessage(error: unknown, fallback: string) {
  return error instanceof ConvexError && typeof error.data === "string" ? error.data : fallback;
}

export function groceryEntries(entries: MealPlanEntry[]) {
  return {
    cooking: entries.filter((entry) => entry.recipe !== null && !entry.isLeftovers),
    extras: entries.filter((entry) => entry.recipe === null && entry.groceryItems.length > 0),
  };
}

export function parseGroceryItems(text: string) {
  return text.split(",").map((item) => item.trim()).filter((item) => item.length > 0);
}
