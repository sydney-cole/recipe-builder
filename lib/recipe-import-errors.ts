import { isRateLimitError } from "@/convex/lib/rateLimits";

export function recipeImportFailureMessage(errorMessage: string | undefined) {
  if (errorMessage?.includes("did not find a complete recipe")) {
    return "We couldn’t read a complete recipe from that page.";
  }
  if (errorMessage?.includes("recipe_scrape_failed")) {
    return "We couldn’t scrape a complete recipe from that website.";
  }
  return "We couldn’t read a complete recipe from that page.";
}

export function importQueueErrorMessage(error: unknown, fallback: string) {
  return isRateLimitError(error, "import_rate_limited")
    ? "You’ve imported a lot of recipes recently. Try again in an hour, or add the recipe manually."
    : fallback;
}
