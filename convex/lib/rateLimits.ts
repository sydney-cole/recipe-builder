import { ConvexError } from "convex/values";
import type { Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";

const HOUR_MS = 60 * 60 * 1000;

// Each new import costs a page scrape and a model call, and each uncached
// search a search API call plus page fetches, so both are capped per user.
const IMPORT_LIMITS = [
  { windowMs: HOUR_MS, max: 30 },
  { windowMs: 24 * HOUR_MS, max: 100 },
];
export const SEARCH_LIMIT = { windowMs: HOUR_MS, max: 20 };

export type RateLimitCode = "import_rate_limited" | "search_rate_limited";

export function isRateLimitError(error: unknown, code: RateLimitCode) {
  return error instanceof ConvexError && (error.data as { code?: string } | undefined)?.code === code;
}

export async function assertImportAllowed(ctx: MutationCtx, userId: Id<"users">) {
  const now = Date.now();
  for (const { windowMs, max } of IMPORT_LIMITS) {
    const recent = await ctx.db
      .query("recipeImports")
      .withIndex("by_requester", (q) => q.eq("requestedBy", userId).gt("_creationTime", now - windowMs))
      .take(max);
    if (recent.length >= max) throw new ConvexError({ code: "import_rate_limited" });
  }
}

export async function recordSearchRequest(ctx: MutationCtx, userId: Id<"users">) {
  const windowStart = Date.now() - SEARCH_LIMIT.windowMs;
  const expired = await ctx.db
    .query("searchRequests")
    .withIndex("by_user", (q) => q.eq("userId", userId).lte("_creationTime", windowStart))
    .take(SEARCH_LIMIT.max);
  await Promise.all(expired.map((row) => ctx.db.delete(row._id)));
  const recent = await ctx.db
    .query("searchRequests")
    .withIndex("by_user", (q) => q.eq("userId", userId).gt("_creationTime", windowStart))
    .take(SEARCH_LIMIT.max);
  if (recent.length >= SEARCH_LIMIT.max) throw new ConvexError({ code: "search_rate_limited" });
  await ctx.db.insert("searchRequests", { userId });
}
