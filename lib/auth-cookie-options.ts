import type { AuthCookieOptions } from "@convex-dev/auth/ssr";

/**
 * The auth cookie attributes, shared by the route handlers and the Next.js
 * proxy and server helpers so both write the same cookies.
 */
export const authCookieOptions: AuthCookieOptions = {
  secure: process.env.NODE_ENV === "production",
};
