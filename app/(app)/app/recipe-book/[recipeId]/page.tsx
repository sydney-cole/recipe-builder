import type { Metadata } from "next";
import { mealPlanBackLink } from "@/lib/meal-plan";
import { RecipeDetail } from "@/components/recipes/recipe-detail";
import { recipeMetadata } from "@/lib/recipe-page";

export async function generateMetadata({ params }: { params: Promise<{ recipeId: string }> }): Promise<Metadata> {
  return recipeMetadata((await params).recipeId, "Recipe details");
}

export default async function RecipeDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ recipeId: string }>;
  searchParams: Promise<{ mealPlanWeek?: string | string[] }>;
}) {
  const { recipeId } = await params;
  const { mealPlanWeek } = await searchParams;
  return <RecipeDetail recipeId={recipeId} back={mealPlanBackLink(mealPlanWeek)} />;
}
