/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as auth from "../auth.js";
import type * as cleanup from "../cleanup.js";
import type * as crons from "../crons.js";
import type * as email from "../email.js";
import type * as groceryLists from "../groceryLists.js";
import type * as http from "../http.js";
import type * as legacyAccounts from "../legacyAccounts.js";
import type * as lib_agentmail from "../lib/agentmail.js";
import type * as lib_auth from "../lib/auth.js";
import type * as lib_boundedFetch from "../lib/boundedFetch.js";
import type * as lib_groceryCategory from "../lib/groceryCategory.js";
import type * as lib_groceryLists from "../lib/groceryLists.js";
import type * as lib_groceryMerge from "../lib/groceryMerge.js";
import type * as lib_images from "../lib/images.js";
import type * as lib_importAttempts from "../lib/importAttempts.js";
import type * as lib_ingredientName from "../lib/ingredientName.js";
import type * as lib_manualIngredient from "../lib/manualIngredient.js";
import type * as lib_mealPlan from "../lib/mealPlan.js";
import type * as lib_mealPlanGrocery from "../lib/mealPlanGrocery.js";
import type * as lib_publicDns from "../lib/publicDns.js";
import type * as lib_publicFetch from "../lib/publicFetch.js";
import type * as lib_rateLimits from "../lib/rateLimits.js";
import type * as lib_recipeAccess from "../lib/recipeAccess.js";
import type * as lib_recipeAgentTypes from "../lib/recipeAgentTypes.js";
import type * as lib_recipeDeletion from "../lib/recipeDeletion.js";
import type * as lib_recipeJsonLd from "../lib/recipeJsonLd.js";
import type * as lib_recipeModel from "../lib/recipeModel.js";
import type * as lib_recipePromptSource from "../lib/recipePromptSource.js";
import type * as lib_recipeScrape from "../lib/recipeScrape.js";
import type * as lib_recipeSearch from "../lib/recipeSearch.js";
import type * as lib_urls from "../lib/urls.js";
import type * as lib_userRecipes from "../lib/userRecipes.js";
import type * as mealPlanGrocery from "../mealPlanGrocery.js";
import type * as mealPlans from "../mealPlans.js";
import type * as recipeAgent from "../recipeAgent.js";
import type * as recipeAgentData from "../recipeAgentData.js";
import type * as recipeCards from "../recipeCards.js";
import type * as recipeImages from "../recipeImages.js";
import type * as recipeIngestion from "../recipeIngestion.js";
import type * as recipeSearch from "../recipeSearch.js";
import type * as recipeWebScrape from "../recipeWebScrape.js";
import type * as recipes from "../recipes.js";
import type * as seed from "../seed.js";
import type * as users from "../users.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  auth: typeof auth;
  cleanup: typeof cleanup;
  crons: typeof crons;
  email: typeof email;
  groceryLists: typeof groceryLists;
  http: typeof http;
  legacyAccounts: typeof legacyAccounts;
  "lib/agentmail": typeof lib_agentmail;
  "lib/auth": typeof lib_auth;
  "lib/boundedFetch": typeof lib_boundedFetch;
  "lib/groceryCategory": typeof lib_groceryCategory;
  "lib/groceryLists": typeof lib_groceryLists;
  "lib/groceryMerge": typeof lib_groceryMerge;
  "lib/images": typeof lib_images;
  "lib/importAttempts": typeof lib_importAttempts;
  "lib/ingredientName": typeof lib_ingredientName;
  "lib/manualIngredient": typeof lib_manualIngredient;
  "lib/mealPlan": typeof lib_mealPlan;
  "lib/mealPlanGrocery": typeof lib_mealPlanGrocery;
  "lib/publicDns": typeof lib_publicDns;
  "lib/publicFetch": typeof lib_publicFetch;
  "lib/rateLimits": typeof lib_rateLimits;
  "lib/recipeAccess": typeof lib_recipeAccess;
  "lib/recipeAgentTypes": typeof lib_recipeAgentTypes;
  "lib/recipeDeletion": typeof lib_recipeDeletion;
  "lib/recipeJsonLd": typeof lib_recipeJsonLd;
  "lib/recipeModel": typeof lib_recipeModel;
  "lib/recipePromptSource": typeof lib_recipePromptSource;
  "lib/recipeScrape": typeof lib_recipeScrape;
  "lib/recipeSearch": typeof lib_recipeSearch;
  "lib/urls": typeof lib_urls;
  "lib/userRecipes": typeof lib_userRecipes;
  mealPlanGrocery: typeof mealPlanGrocery;
  mealPlans: typeof mealPlans;
  recipeAgent: typeof recipeAgent;
  recipeAgentData: typeof recipeAgentData;
  recipeCards: typeof recipeCards;
  recipeImages: typeof recipeImages;
  recipeIngestion: typeof recipeIngestion;
  recipeSearch: typeof recipeSearch;
  recipeWebScrape: typeof recipeWebScrape;
  recipes: typeof recipes;
  seed: typeof seed;
  users: typeof users;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {
  agentmail: import("@agentmail/convex/_generated/component.js").ComponentApi<"agentmail">;
  agent: import("@convex-dev/agent/_generated/component.js").ComponentApi<"agent">;
  workflow: import("@convex-dev/workflow/_generated/component.js").ComponentApi<"workflow">;
  auth: import("@convex-dev/auth/_generated/component.js").ComponentApi<"auth">;
  authPassword: import("@convex-dev/auth/components/password/_generated/component.js").ComponentApi<"authPassword">;
  authEmail: import("@convex-dev/auth/components/email/_generated/component.js").ComponentApi<"authEmail">;
  resend: import("@convex-dev/resend/_generated/component.js").ComponentApi<"resend">;
};
