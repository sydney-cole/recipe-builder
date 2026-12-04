import { ConvexError } from "convex/values";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "./_generated/api";
import { isRateLimitError } from "./lib/rateLimits";
import { queueRecipeSource } from "./recipeIngestion";
import { initAuthTest, signedInUser } from "./testing.helpers";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("rate limits", () => {
  it("stops a user from starting more than 30 new imports an hour", async () => {
    const t = initAuthTest();
    const { userId } = await signedInUser(t, "ada@example.com");
    const { userId: otherId } = await signedInUser(t, "grace@example.com");
    const start = vi.fn().mockResolvedValue("workflow");
    const queue = (user: typeof userId, n: number) =>
      t.run((ctx) =>
        queueRecipeSource(ctx, { userId: user, sourceUrl: `https://example.com/recipe?v=${n}`, sourceKind: "direct" }, start),
      );

    for (let n = 0; n < 30; n += 1) await queue(userId, n);
    const blocked = await queue(userId, 30).catch((error: unknown) => error);
    expect(isRateLimitError(blocked, "import_rate_limited")).toBe(true);

    await expect(queue(otherId, 0)).resolves.toMatchObject({ queued: true });
    expect(start).toHaveBeenCalledTimes(31);
  });

  it("caps uncached searches but still serves cached ones", async () => {
    vi.stubEnv("TAVILY_API_KEY", "tvly-test");
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ results: [] }), { status: 200 })));
    const t = initAuthTest();
    const { as } = await signedInUser(t, "ada@example.com");

    for (let n = 0; n < 20; n += 1) await as.action(api.recipeSearch.search, { query: `stew ${n}` });
    const blocked = await as.action(api.recipeSearch.search, { query: "stew 20" }).catch((error: unknown) => error);
    expect(blocked).toBeInstanceOf(ConvexError);
    expect(isRateLimitError(blocked, "search_rate_limited")).toBe(true);
    await expect(as.action(api.recipeSearch.search, { query: "stew 0" })).resolves.toEqual([]);
  });
});
