"use node";

import { v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import { internalAction, type ActionCtx } from "./_generated/server";
import { readBodyWithLimit } from "./lib/boundedFetch";
import { ALLOWED_IMAGE_TYPES, MAX_IMAGE_BYTES } from "./lib/images";
import { fetchFromPublicHost } from "./lib/publicFetch";
import { isPublicUrlHostname } from "./lib/urls";

const MAX_REDIRECTS = 3;
const FETCH_TIMEOUT_MS = 20_000;

function safeImageUrl(value: string) {
  const url = new URL(value);
  if (!(["http:", "https:"] as string[]).includes(url.protocol)) {
    throw new Error("Unsupported recipe image protocol");
  }
  if (url.username || url.password) throw new Error("Image URL credentials are not allowed");
  if (!isPublicUrlHostname(url.hostname)) {
    throw new Error("Recipe image host is not public");
  }
  return url;
}

async function storeImageFromUrl(
  ctx: ActionCtx,
  url: string,
): Promise<Id<"_storage"> | null> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const { response } = await fetchFromPublicHost(safeImageUrl(url.slice(0, 2_000)), {
      validateUrl: safeImageUrl,
      maxRedirects: MAX_REDIRECTS,
      signal: controller.signal,
    });
    if (!response.ok) return null;

    const contentType = response.headers
      .get("content-type")
      ?.split(";", 1)[0]
      ?.trim()
      .toLowerCase();
    if (!contentType || !ALLOWED_IMAGE_TYPES.has(contentType)) return null;
    const bytes = await readBodyWithLimit(response, MAX_IMAGE_BYTES);
    if (bytes === null || bytes.byteLength === 0) return null;
    return await ctx.storage.store(new Blob([bytes], { type: contentType }));
  } catch {
    // Image retrieval is optional. The UI retains its default artwork.
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

export const storeFromUrl = internalAction({
  args: { url: v.string() },
  returns: v.union(v.id("_storage"), v.null()),
  handler: async (ctx, { url }) => await storeImageFromUrl(ctx, url),
});
