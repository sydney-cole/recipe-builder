import { fetchQuery } from "convex/nextjs";
import type { Metadata } from "next";
import { cache } from "react";
import { api } from "@/convex/_generated/api";
import { convexAuthNextjsAccessToken } from "@/lib/convex-auth";

export const fetchRecipe = cache(async (recipeId: string) => {
  const token = await convexAuthNextjsAccessToken();
  return fetchQuery(api.recipes.get, { recipeId }, { token: token ?? undefined });
});

export async function recipeMetadata(recipeId: string, fallback: string): Promise<Metadata> {
  try {
    const data = await fetchRecipe(recipeId);
    return { title: data?.recipe.title ?? fallback };
  } catch {
    return { title: fallback };
  }
}
