"use node";

import { Agent, fetch } from "undici";
import { assertPublicResolution, publicOnlyLookup } from "./publicDns";

const publicOnlyAgent = new Agent({ connect: { lookup: publicOnlyLookup } });
const REDIRECT_STATUSES = [301, 302, 303, 307, 308];

export class PublicFetchError extends Error {
  constructor(
    readonly reason: "host_not_public" | "unreachable" | "bad_redirect",
    readonly hostname: string,
  ) {
    super(`${reason}: ${hostname}`);
  }
}

/**
 * Fetches a URL on a public host, following redirects by hand so every hop is
 * checked by `validateUrl` and resolves only to public addresses.
 */
export async function fetchFromPublicHost(
  url: URL,
  {
    validateUrl,
    maxRedirects,
    signal,
    headers,
  }: {
    validateUrl: (url: string) => URL;
    maxRedirects: number;
    signal: AbortSignal;
    headers?: Record<string, string>;
  },
) {
  let currentUrl = url;
  for (let redirect = 0; ; redirect += 1) {
    try {
      await assertPublicResolution(currentUrl.hostname);
    } catch {
      throw new PublicFetchError("host_not_public", currentUrl.hostname);
    }
    let response;
    try {
      response = await fetch(currentUrl, {
        redirect: "manual",
        signal,
        headers,
        dispatcher: publicOnlyAgent,
      });
    } catch {
      throw new PublicFetchError("unreachable", currentUrl.hostname);
    }
    if (!REDIRECT_STATUSES.includes(response.status)) {
      return { response, finalUrl: currentUrl };
    }
    const location = response.headers.get("location");
    if (!location || redirect === maxRedirects) {
      throw new PublicFetchError("bad_redirect", currentUrl.hostname);
    }
    currentUrl = validateUrl(new URL(location, currentUrl).toString());
  }
}
