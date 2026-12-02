import { ConvexError } from "convex/values";
import { describe, expect, it } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { initAuthTest, signedInUser, type AuthTest } from "./testing.helpers";

async function createRecipe(
  t: AuthTest,
  userId: Id<"users">,
  title: string,
  options: { servings?: number; ingredients?: { name: string; quantity: number; unit: string }[] } = {},
) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const recipeId = await ctx.db.insert("recipes", {
      sourceUrl: `https://example.com/${title}`,
      normalizedSourceUrl: `https://example.com/${title}`,
      title,
      servings: options.servings,
      cuisines: [],
      categories: [],
      keywords: [],
      instructions: [],
      createdAt: now,
      updatedAt: now,
    });
    await ctx.db.insert("savedRecipes", { userId, recipeId, isFavorite: false, createdAt: now, updatedAt: now });
    for (const [position, ingredient] of (options.ingredients ?? []).entries()) {
      await ctx.db.insert("recipeIngredients", {
        recipeId,
        position,
        originalText: `${ingredient.quantity} ${ingredient.unit} ${ingredient.name}`,
        name: ingredient.name,
        normalizedName: ingredient.name,
        quantity: ingredient.quantity,
        unit: ingredient.unit,
        isOptional: false,
      });
    }
    return recipeId;
  });
}

async function listItems(t: AuthTest, listId: Id<"groceryLists">) {
  return await t.run(async (ctx) =>
    (await ctx.db.query("groceryListItems").withIndex("by_list", (q) => q.eq("listId", listId)).collect())
      .map((item) => ({ name: item.name, quantity: item.quantity }))
      .sort((first, second) => first.name.localeCompare(second.name)),
  );
}

const week = { startDate: "2026-11-15", endDate: "2026-11-21" };

async function syncWeek(as: Pick<AuthTest, "mutation">, startDate = week.startDate, name = "Week") {
  return (await as.mutation(api.mealPlanGrocery.sync, { startDate, name })).listId;
}

describe("meal plan entries", () => {
  it("adds free-text and recipe meals and lists them for the week", async () => {
    const t = initAuthTest();
    const ada = await signedInUser(t, "ada@example.com");
    const recipeId = await createRecipe(t, ada.userId, "Chili", { servings: 4 });

    await ada.as.mutation(api.mealPlans.add, { date: "2026-11-16", slot: "lunch", title: "  Eating out  ", isLeftovers: true });
    await ada.as.mutation(api.mealPlans.add, { date: "2026-11-16", slot: "dinner", recipeId, title: "ignored" });
    await ada.as.mutation(api.mealPlans.add, { date: "2026-11-22", slot: "dinner", title: "Next week" });

    expect(await ada.as.query(api.mealPlans.listRange, week)).toMatchObject([
      { date: "2026-11-16", slot: "lunch", title: "Eating out", isLeftovers: false, recipe: null },
      { date: "2026-11-16", slot: "dinner", title: "Chili", recipe: { id: recipeId, title: "Chili", servings: 4, isSaved: true } },
    ]);
  });

  it("keeps each user's plan private", async () => {
    const t = initAuthTest();
    const ada = await signedInUser(t, "ada@example.com");
    const grace = await signedInUser(t, "grace@example.com");
    const privateRecipe = await createRecipe(t, ada.userId, "Secret stew");
    const entryId = await ada.as.mutation(api.mealPlans.add, { date: "2026-11-16", slot: "dinner", recipeId: privateRecipe });

    expect(await grace.as.query(api.mealPlans.listRange, week)).toEqual([]);
    await expect(grace.as.mutation(api.mealPlans.add, { date: "2026-11-16", slot: "dinner", recipeId: privateRecipe })).rejects.toThrow(/Forbidden/);
    await expect(grace.as.mutation(api.mealPlans.remove, { entryId })).rejects.toThrow(/Forbidden/);
    await expect(grace.as.mutation(api.mealPlans.setLeftovers, { entryId, isLeftovers: true })).rejects.toThrow(/Forbidden/);
    await expect(t.query(api.mealPlans.listRange, week)).rejects.toThrow(/Unauthenticated/);

    await ada.as.mutation(api.mealPlans.remove, { entryId });
    expect(await ada.as.query(api.mealPlans.listRange, week)).toEqual([]);
    await expect(ada.as.mutation(api.mealPlans.remove, { entryId })).rejects.toThrow(/not found/);
  });

  it("validates dates, names and slot size", async () => {
    const t = initAuthTest();
    const ada = await signedInUser(t, "ada@example.com");
    const add = (args: { date: string; title?: string }) =>
      ada.as.mutation(api.mealPlans.add, { slot: "dinner", ...args });

    await expect(add({ date: "11/16/2026", title: "Soup" })).rejects.toThrow(/YYYY-MM-DD/);
    await expect(add({ date: "2026-02-30", title: "Soup" })).rejects.toThrow(/YYYY-MM-DD/);
    await expect(add({ date: "2026-11-16", title: "   " })).rejects.toThrow(/between 1 and 80/);
    await expect(add({ date: "2026-11-16" })).rejects.toThrow(/between 1 and 80/);
    await expect(add({ date: "2026-11-16", title: "x".repeat(81) })).rejects.toThrow(/between 1 and 80/);
    await expect(ada.as.query(api.mealPlans.listRange, { startDate: "2026-11-21", endDate: "2026-11-15" })).rejects.toThrow(/before the start/);
    await expect(ada.as.query(api.mealPlans.listRange, { startDate: "2026-01-01", endDate: "2026-03-01" })).rejects.toThrow(/at most 31 days/);

    for (let count = 0; count < 10; count++) await add({ date: "2026-11-16", title: `Meal ${count}` });
    await expect(add({ date: "2026-11-16", title: "One too many" })).rejects.toThrow(/at most 10/);
    await ada.as.mutation(api.mealPlans.add, { date: "2026-11-16", slot: "lunch", title: "Other slots still have room" });
  });

  it("marks leftovers and servings on recipe meals only", async () => {
    const t = initAuthTest();
    const ada = await signedInUser(t, "ada@example.com");
    const recipeId = await createRecipe(t, ada.userId, "Chili", { servings: 4 });
    const recipeEntry = await ada.as.mutation(api.mealPlans.add, { date: "2026-11-16", slot: "dinner", recipeId, isLeftovers: true });
    const textEntry = await ada.as.mutation(api.mealPlans.add, { date: "2026-11-17", slot: "dinner", title: "Takeout" });

    await ada.as.mutation(api.mealPlans.setLeftovers, { entryId: recipeEntry, isLeftovers: false });
    await ada.as.mutation(api.mealPlans.setServings, { entryId: recipeEntry, servings: 6 });
    expect(await ada.as.query(api.mealPlans.listRange, week)).toMatchObject([
      { isLeftovers: false, servings: 6 },
      { title: "Takeout" },
    ]);

    await expect(ada.as.mutation(api.mealPlans.setServings, { entryId: recipeEntry, servings: 0 })).rejects.toThrow(/whole number/);
    await expect(ada.as.mutation(api.mealPlans.setServings, { entryId: recipeEntry, servings: 2.5 })).rejects.toThrow(/whole number/);
    await expect(ada.as.mutation(api.mealPlans.setServings, { entryId: textEntry, servings: 2 })).rejects.toThrow(/linked to a recipe/);
    await expect(ada.as.mutation(api.mealPlans.setLeftovers, { entryId: textEntry, isLeftovers: true })).rejects.toThrow(/linked to a recipe/);
  });

  it("keeps a meal readable after its recipe is deleted", async () => {
    const t = initAuthTest();
    const ada = await signedInUser(t, "ada@example.com");
    const recipeId = await createRecipe(t, ada.userId, "Chili");
    await ada.as.mutation(api.mealPlans.add, { date: "2026-11-16", slot: "dinner", recipeId });
    await t.run(async (ctx) => ctx.db.patch(recipeId, { deletedAt: Date.now() }));

    expect(await ada.as.query(api.mealPlans.listRange, week)).toMatchObject([{ title: "Chili", recipe: null }]);
    await expect(ada.as.mutation(api.mealPlans.add, { date: "2026-11-17", slot: "dinner", recipeId })).rejects.toThrow(/not found/);
    await expect(syncWeek(ada.as)).rejects.toThrow(/Nothing to buy is planned/);
  });

  it("turns a meal whose recipe is gone into a plain meal when items to buy are saved", async () => {
    const t = initAuthTest();
    const ada = await signedInUser(t, "ada@example.com");
    const recipeId = await createRecipe(t, ada.userId, "Chili", { servings: 4 });
    const entryId = await ada.as.mutation(api.mealPlans.add, { date: "2026-11-16", slot: "dinner", recipeId, isLeftovers: true });
    await ada.as.mutation(api.mealPlans.setServings, { entryId, servings: 6 });
    await t.run(async (ctx) => ctx.db.patch(recipeId, { deletedAt: Date.now() }));

    await ada.as.mutation(api.mealPlans.setGroceryItems, { entryId, groceryItems: ["beans"] });

    expect(await ada.as.query(api.mealPlans.listRange, week)).toMatchObject([
      { title: "Chili", recipe: null, isLeftovers: false, groceryItems: ["beans"] },
    ]);
    expect(await t.run(async (ctx) => ctx.db.get(entryId))).not.toHaveProperty("recipeId");
    const listId = await syncWeek(ada.as);
    expect(await listItems(t, listId)).toEqual([{ name: "beans", quantity: undefined }]);
  });

  it("reports limits the user can act on as readable errors", async () => {
    const t = initAuthTest();
    const ada = await signedInUser(t, "ada@example.com");
    const add = (title: string) => ada.as.mutation(api.mealPlans.add, { date: "2026-11-16", slot: "dinner", title });
    for (let count = 0; count < 10; count++) await add(`Meal ${count}`);

    const slotFull = await add("One too many").catch((error: unknown) => error);
    expect(slotFull).toBeInstanceOf(ConvexError);
    expect((slotFull as ConvexError<string>).data).toBe("A meal can hold at most 10 entries");

    const nothingPlanned = await syncWeek(ada.as)
      .catch((error: unknown) => error);
    expect((nothingPlanned as ConvexError<string>).data).toBe("Nothing to buy is planned for this week");
  });
});

describe("grocery list from a meal plan", () => {
  it("combines the week's recipes, scaled by planned servings and the leftovers they cover", async () => {
    const t = initAuthTest();
    const ada = await signedInUser(t, "ada@example.com");
    const chili = await createRecipe(t, ada.userId, "Chili", {
      servings: 4,
      ingredients: [{ name: "beans", quantity: 2, unit: "cups" }, { name: "onion", quantity: 1, unit: "whole" }],
    });
    const soup = await createRecipe(t, ada.userId, "Soup", {
      ingredients: [{ name: "onion", quantity: 1, unit: "whole" }, { name: "carrot", quantity: 3, unit: "whole" }],
    });
    const add = (date: string, recipeId: Id<"recipes">, isLeftovers = false) =>
      ada.as.mutation(api.mealPlans.add, { date, slot: "dinner", recipeId, isLeftovers });

    const bigBatch = await add("2026-11-15", chili);
    await ada.as.mutation(api.mealPlans.setServings, { entryId: bigBatch, servings: 8 });
    await add("2026-11-16", chili, true);
    await add("2026-11-17", chili);
    await add("2026-11-18", soup);
    await add("2026-11-22", soup);
    await ada.as.mutation(api.mealPlans.add, { date: "2026-11-19", slot: "dinner", title: "Eating out" });

    const listId = await syncWeek(ada.as, week.startDate, " Meal plan ");

    // Sunday's chili is 2 batches for 8 servings, doubled for Monday's
    // leftovers; Tuesday's is 1 batch. Next Sunday's soup is next week's.
    expect(await listItems(t, listId)).toEqual([
      { name: "beans", quantity: 10 },
      { name: "carrot", quantity: 3 },
      { name: "onion", quantity: 6 },
    ]);
    const list = await t.run(async (ctx) => ctx.db.get(listId));
    expect(list).toMatchObject({ name: "Meal plan", status: "active", userId: ada.userId, mealPlanStartDate: week.startDate });
    expect(list?.sourceRecipeIds).toEqual([chili, soup]);
  });

  it("matches leftovers to the latest earlier meal of the same recipe within six days", async () => {
    const t = initAuthTest();
    const ada = await signedInUser(t, "ada@example.com");
    const ingredients = [{ name: "rice", quantity: 1, unit: "cup" }];
    const chili = await createRecipe(t, ada.userId, "Chili", { ingredients });
    const soup = await createRecipe(t, ada.userId, "Soup", { ingredients });
    const pasta = await createRecipe(t, ada.userId, "Pasta", { ingredients });
    const add = (date: string, slot: "lunch" | "dinner", recipeId: Id<"recipes">, isLeftovers = false) =>
      ada.as.mutation(api.mealPlans.add, { date, slot, recipeId, isLeftovers });

    await add("2026-11-14", "dinner", chili);
    const earlier = await add("2026-11-15", "lunch", chili, true);
    const soupDinner = await add("2026-11-20", "dinner", soup);
    const nextWeek = await add("2026-11-22", "lunch", soup, true);
    const orphan = await add("2026-11-16", "lunch", pasta, true);
    const tooLate = await add("2026-11-21", "lunch", chili, true);
    const sameSlot = await add("2026-11-20", "dinner", soup, true);

    const preview = await ada.as.query(api.mealPlanGrocery.preview, { startDate: week.startDate });
    expect(preview.cooks).toEqual([
      { entryId: soupDinner, date: "2026-11-20", slot: "dinner", multiplier: 2, leftovers: [{ entryId: nextWeek, date: "2026-11-22", slot: "lunch" }] },
    ]);
    expect(preview.notIncluded).toEqual([
      { entryId: earlier, date: "2026-11-15", slot: "lunch", title: "Chili", reason: "leftovers-earlier-week" },
      { entryId: orphan, date: "2026-11-16", slot: "lunch", title: "Pasta", reason: "leftovers-no-meal" },
      { entryId: sameSlot, date: "2026-11-20", slot: "dinner", title: "Soup", reason: "leftovers-no-meal" },
      { entryId: tooLate, date: "2026-11-21", slot: "lunch", title: "Chili", reason: "leftovers-no-meal" },
    ]);
    expect(await listItems(t, await syncWeek(ada.as))).toEqual([{ name: "rice", quantity: 2 }]);
  });

  it("reports the week's meals that add nothing to the list", async () => {
    const t = initAuthTest();
    const ada = await signedInUser(t, "ada@example.com");
    const empty = await createRecipe(t, ada.userId, "Mystery stew");
    const gone = await createRecipe(t, ada.userId, "Old chili");
    const add = (args: { date: string; recipeId?: Id<"recipes">; title?: string; groceryItems?: string[] }) =>
      ada.as.mutation(api.mealPlans.add, { slot: "dinner", ...args });

    const emptyEntry = await add({ date: "2026-11-16", recipeId: empty });
    const goneEntry = await add({ date: "2026-11-17", recipeId: gone });
    await t.run(async (ctx) => ctx.db.patch(gone, { deletedAt: Date.now() }));
    const tacos = await add({ date: "2026-11-18", title: "Tacos" });
    await add({ date: "2026-11-19", title: "Eating out" });
    await add({ date: "2026-11-20", title: "Toast", groceryItems: [] });
    await add({ date: "2026-11-22", title: "Next week" });

    const { notIncluded } = await ada.as.query(api.mealPlanGrocery.preview, { startDate: week.startDate });
    expect(notIncluded).toEqual([
      { entryId: emptyEntry, date: "2026-11-16", slot: "dinner", title: "Mystery stew", reason: "no-ingredients" },
      { entryId: goneEntry, date: "2026-11-17", slot: "dinner", title: "Old chili", reason: "recipe-unavailable" },
      { entryId: tacos, date: "2026-11-18", slot: "dinner", title: "Tacos", reason: "no-recipe" },
      expect.objectContaining({ date: "2026-11-20", title: "Toast", reason: "no-recipe" }),
    ]);
    await expect(t.query(api.mealPlanGrocery.preview, { startDate: week.startDate })).rejects.toThrow(/Unauthenticated/);
  });

  it("adds the items to buy for meals without a recipe, merged with recipe ingredients", async () => {
    const t = initAuthTest();
    const ada = await signedInUser(t, "ada@example.com");
    const soup = await createRecipe(t, ada.userId, "Soup", {
      ingredients: [{ name: "bread", quantity: 1, unit: "loaf" }],
    });
    await ada.as.mutation(api.mealPlans.add, { date: "2026-11-16", slot: "dinner", recipeId: soup, groceryItems: ["ignored"] });
    const toast = await ada.as.mutation(api.mealPlans.add, {
      date: "2026-11-17", slot: "breakfast", title: "Toast with jelly", groceryItems: [" 2 loaves  bread ", "", "Jelly"],
    });
    await ada.as.mutation(api.mealPlans.add, { date: "2026-11-18", slot: "breakfast", title: "More toast", groceryItems: ["jelly"] });

    expect(await ada.as.query(api.mealPlans.listRange, week)).toMatchObject([
      { title: "Soup", groceryItems: [] },
      { title: "Toast with jelly", groceryItems: ["2 loaves bread", "Jelly"] },
      { title: "More toast", groceryItems: ["jelly"] },
    ]);

    const listId = await syncWeek(ada.as);
    expect(await listItems(t, listId)).toEqual([
      { name: "bread", quantity: 3 },
      { name: "jelly", quantity: undefined },
    ]);

    await ada.as.mutation(api.mealPlans.setGroceryItems, { entryId: toast, groceryItems: [] });
    expect((await ada.as.query(api.mealPlans.listRange, week))[1].groceryItems).toEqual([]);
  });

  it("creates a list from items to buy alone and validates them", async () => {
    const t = initAuthTest();
    const ada = await signedInUser(t, "ada@example.com");
    const grace = await signedInUser(t, "grace@example.com");
    const soup = await createRecipe(t, ada.userId, "Soup");
    const recipeEntry = await ada.as.mutation(api.mealPlans.add, { date: "2026-11-16", slot: "dinner", recipeId: soup, isLeftovers: true });
    const toast = await ada.as.mutation(api.mealPlans.add, { date: "2026-11-17", slot: "breakfast", title: "Toast" });
    const setItems = (entryId: Id<"mealPlanEntries">, groceryItems: string[], as = ada.as) =>
      as.mutation(api.mealPlans.setGroceryItems, { entryId, groceryItems });

    await expect(setItems(recipeEntry, ["bread"])).rejects.toThrow(/from the recipe/);
    await expect(setItems(toast, ["bread"], grace.as)).rejects.toThrow(/Forbidden/);
    await expect(setItems(toast, Array.from({ length: 21 }, (_, index) => `item ${index}`))).rejects.toThrow(/at most 20/);
    await expect(setItems(toast, ["x".repeat(101)])).rejects.toThrow(/at most 100 characters/);

    await setItems(toast, ["bread"]);
    const listId = await syncWeek(ada.as);
    expect(await listItems(t, listId)).toEqual([{ name: "bread", quantity: undefined }]);
  });

  it("keeps one list per week and updates it without losing changes made by hand", async () => {
    const t = initAuthTest();
    const ada = await signedInUser(t, "ada@example.com");
    const grace = await signedInUser(t, "grace@example.com");
    const chili = await createRecipe(t, ada.userId, "Chili", {
      ingredients: [{ name: "beans", quantity: 2, unit: "cups" }, { name: "onion", quantity: 1, unit: "whole" }],
    });
    const soup = await createRecipe(t, ada.userId, "Soup", {
      ingredients: [{ name: "carrot", quantity: 3, unit: "whole" }, { name: "celery", quantity: 2, unit: "stalks" }],
    });
    const chiliEntry = await ada.as.mutation(api.mealPlans.add, { date: "2026-11-16", slot: "dinner", recipeId: chili });
    const soupEntry = await ada.as.mutation(api.mealPlans.add, { date: "2026-11-17", slot: "dinner", recipeId: soup });
    await ada.as.mutation(api.mealPlans.add, { date: "2026-11-23", slot: "breakfast", title: "Oats", groceryItems: ["oats"] });

    expect(await ada.as.query(api.mealPlanGrocery.forWeek, { startDate: week.startDate })).toBeNull();
    const listId = await syncWeek(ada.as);
    expect(await ada.as.query(api.mealPlanGrocery.forWeek, { startDate: week.startDate })).toBe(listId);
    expect(await grace.as.query(api.mealPlanGrocery.forWeek, { startDate: week.startDate })).toBeNull();
    await expect(t.query(api.mealPlanGrocery.forWeek, { startDate: week.startDate })).rejects.toThrow(/Unauthenticated/);
    expect(await syncWeek(grace.as).catch((error: unknown) => (error as ConvexError<string>).data)).toBe("Nothing to buy is planned for this week");

    const saved = await ada.as.query(api.groceryLists.get, { listId });
    const item = (name: string) => saved!.items.find((row) => row.name === name)!;
    // The user edits the list: changes the beans, checks off the onion,
    // deletes the carrot and the celery, and adds rice by hand.
    await ada.as.mutation(api.groceryLists.save, {
      listId,
      requestId: "request-1",
      name: "Week",
      items: [
        { itemId: item("beans")._id, name: "beans", quantityText: "3", unit: "cup", isChecked: false, sortOrder: 1 },
        { itemId: item("onion")._id, name: "onion", quantityText: "1", unit: "whole", isChecked: true, sortOrder: 2 },
        { name: "rice", quantityText: "1", unit: "bag", isChecked: false, sortOrder: 3 },
      ],
      removedItemIds: [item("carrot")._id, item("celery")._id],
    });

    // The plan now cooks chili twice and no soup.
    await ada.as.mutation(api.mealPlans.setServings, { entryId: chiliEntry, servings: 1 });
    await ada.as.mutation(api.mealPlans.remove, { entryId: soupEntry });
    await ada.as.mutation(api.mealPlans.add, { date: "2026-11-18", slot: "dinner", recipeId: chili });
    expect(await syncWeek(ada.as)).toBe(listId);

    const updated = await ada.as.query(api.groceryLists.get, { listId });
    const rows = updated!.items.map(({ name, quantityText, unit, isChecked, planKey, planQuantityText }) => ({
      name, quantityText, unit, isChecked, fromPlan: planKey !== undefined, planQuantityText,
    }));
    expect(rows.sort((first, second) => first.name.localeCompare(second.name))).toEqual([
      { name: "beans", quantityText: "3", unit: "cup", isChecked: false, fromPlan: true, planQuantityText: "4" },
      { name: "onion", quantityText: "2", unit: "whole", isChecked: true, fromPlan: true, planQuantityText: "2" },
      { name: "rice", quantityText: "1", unit: "bag", isChecked: false, fromPlan: false, planQuantityText: undefined },
    ]);
    expect(updated?.itemSources.find((source) => source.itemId === item("beans")._id)?.recipeTitles).toEqual(["Chili"]);
    expect((await t.run(async (ctx) => ctx.db.get(listId)))?.sourceRecipeIds).toEqual([chili]);

    // Once the chili leaves the plan, the edited beans stay as a hand-added
    // item and the untouched onion goes.
    await ada.as.mutation(api.mealPlans.remove, { entryId: chiliEntry });
    const remaining = (await ada.as.query(api.mealPlans.listRange, week)).filter((entry) => entry.recipe !== null);
    for (const entry of remaining) await ada.as.mutation(api.mealPlans.remove, { entryId: entry._id });
    expect(await syncWeek(ada.as)).toBe(listId);
    expect(await listItems(t, listId)).toEqual([
      { name: "beans", quantity: undefined },
      { name: "rice", quantity: undefined },
    ]);
    expect((await t.run(async (ctx) => ctx.db.get(listId)))?.sourceRecipeIds).toBeUndefined();

    const nextWeekListId = await syncWeek(ada.as, "2026-11-22");
    expect(nextWeekListId).not.toBe(listId);
    expect(await listItems(t, nextWeekListId)).toEqual([{ name: "oats", quantity: undefined }]);

    await ada.as.mutation(api.groceryLists.removeList, { listId });
    expect(await ada.as.query(api.mealPlanGrocery.forWeek, { startDate: week.startDate })).toBeNull();
  });

  it("keeps a recipe added to the list by hand when the plan changes", async () => {
    const t = initAuthTest();
    const ada = await signedInUser(t, "ada@example.com");
    const chili = await createRecipe(t, ada.userId, "Chili", { ingredients: [{ name: "beans", quantity: 2, unit: "cups" }] });
    const salad = await createRecipe(t, ada.userId, "Salad", { ingredients: [{ name: "beans", quantity: 1, unit: "cup" }] });
    const chiliEntry = await ada.as.mutation(api.mealPlans.add, { date: "2026-11-16", slot: "dinner", recipeId: chili });
    const listId = await syncWeek(ada.as);
    await ada.as.mutation(api.groceryLists.addRecipeToList, { listId, recipeId: salad });
    expect(await listItems(t, listId)).toEqual([{ name: "beans", quantity: 3 }]);

    await ada.as.mutation(api.mealPlans.remove, { entryId: chiliEntry });
    await syncWeek(ada.as);
    expect(await listItems(t, listId)).toEqual([{ name: "beans", quantity: 3 }]);
    expect((await t.run(async (ctx) => ctx.db.get(listId)))?.sourceRecipeIds).toEqual([salad]);
  });

  it("takes over the items of a list made before updates kept hand edits", async () => {
    const t = initAuthTest();
    const ada = await signedInUser(t, "ada@example.com");
    const chili = await createRecipe(t, ada.userId, "Chili", { ingredients: [{ name: "beans", quantity: 2, unit: "cups" }] });
    await ada.as.mutation(api.mealPlans.add, { date: "2026-11-16", slot: "dinner", recipeId: chili });
    const listId = await t.run(async (ctx) => {
      const now = Date.now();
      const id = await ctx.db.insert("groceryLists", {
        userId: ada.userId, name: "Week", mealPlanStartDate: week.startDate, status: "active", createdAt: now, updatedAt: now,
      });
      const ingredient = (await ctx.db.query("recipeIngredients").withIndex("by_recipe_and_position", (q) => q.eq("recipeId", chili)).first())!;
      const beans = await ctx.db.insert("groceryListItems", {
        listId: id, name: "beans", normalizedName: "beans", quantity: 2, quantityText: "2", unit: "cup", isChecked: true, sortOrder: 1, createdAt: now, updatedAt: now,
      });
      await ctx.db.insert("groceryListItemSources", {
        groceryListItemId: beans, recipeId: chili, recipeIngredientId: ingredient._id, servingsMultiplier: 1, createdAt: now,
      });
      await ctx.db.insert("groceryListItems", {
        listId: id, name: "rice", normalizedName: "rice", quantityText: "1", isChecked: false, sortOrder: 2, createdAt: now, updatedAt: now,
      });
      return id;
    });

    await ada.as.mutation(api.mealPlans.add, { date: "2026-11-17", slot: "dinner", recipeId: chili });
    expect(await syncWeek(ada.as)).toBe(listId);
    const { items } = (await ada.as.query(api.groceryLists.get, { listId }))!;
    expect(items.map(({ name, quantity, isChecked, planKey }) => ({ name, quantity, isChecked, fromPlan: planKey !== undefined }))).toEqual([
      { name: "beans", quantity: 4, isChecked: true, fromPlan: true },
      { name: "rice", quantity: undefined, isChecked: false, fromPlan: false },
    ]);
    const sources = await t.run(async (ctx) => ctx.db.query("groceryListItemSources").collect());
    expect(sources.map((source) => source.fromPlan)).toEqual([true, true]);
  });

  it("rejects weeks with nothing to cook and extreme servings", async () => {
    const t = initAuthTest();
    const ada = await signedInUser(t, "ada@example.com");
    const chili = await createRecipe(t, ada.userId, "Chili", { servings: 1, ingredients: [{ name: "beans", quantity: 1, unit: "cup" }] });

    await expect(syncWeek(ada.as)).rejects.toThrow(/Nothing to buy is planned/);
    await ada.as.mutation(api.mealPlans.add, { date: "2026-11-16", slot: "dinner", recipeId: chili, isLeftovers: true });
    await expect(syncWeek(ada.as)).rejects.toThrow(/Nothing to buy is planned/);
    await expect(syncWeek(ada.as, "2026-11-31")).rejects.toThrow(/real calendar days/);
    await expect(t.mutation(api.mealPlanGrocery.sync, { startDate: week.startDate, name: "Week" })).rejects.toThrow(/Unauthenticated/);

    const entryId = await ada.as.mutation(api.mealPlans.add, { date: "2026-11-15", slot: "dinner", recipeId: chili });
    await ada.as.mutation(api.mealPlans.setServings, { entryId, servings: 60 });
    await expect(syncWeek(ada.as)).rejects.toThrow(/planned servings for Chili/);
  });
});
