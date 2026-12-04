import type { Metadata } from "next";
import { ArrowLeft, Clock3, Users } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { FoodArt } from "@/components/recipes/food-art";
import { RecipePreviewActions } from "@/components/recipes/recipe-preview-actions";
import { RecipeIngredients } from "@/components/recipes/recipe-ingredients";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { fetchRecipe, recipeMetadata } from "@/lib/recipe-page";
import { mealPlanBackLink } from "@/lib/meal-plan";
import { recipeArt, recipeTotalMinutes } from "@/lib/data/recipe-view";

export async function generateMetadata({ params }: { params: Promise<{ recipeId: string }> }): Promise<Metadata> {
  return recipeMetadata((await params).recipeId, "Recipe preview");
}

export default async function RecipePreviewPage({
  params,
  searchParams,
}: {
  params: Promise<{ recipeId: string }>;
  searchParams: Promise<{ mealPlanWeek?: string | string[] }>;
}) {
  const { recipeId } = await params;
  const back = mealPlanBackLink((await searchParams).mealPlanWeek) ?? { href: "/app", label: "Return home" };
  const data = await fetchRecipe(recipeId);
  if (data === null) notFound();

  const { recipe, ingredients, saved } = data;
  const totalMinutes = recipeTotalMinutes(recipe);
  const tags = recipe.categories.length > 0 ? recipe.categories : recipe.cuisines;

  return (
    <div className="page-container">
      <Button asChild variant="ghost" className="mb-5">
        <Link href={back.href}>
          <ArrowLeft size={17} />
          {back.label}
        </Link>
      </Button>
      <div className="recipe-detail-hero">
        <FoodArt
          variant={recipeArt(recipe.title)}
          label={tags[0] ?? "Recipe"}
          imageUrl={recipe.imageUrl}
          alt={recipe.title}
        />
        <div className="p-6 sm:p-8">
          <div className="cluster">
            {tags.map((tag) => (
              <Badge key={tag}>{tag}</Badge>
            ))}
          </div>
          <h1 className="mt-4 font-display text-4xl font-semibold leading-tight sm:text-5xl">
            {recipe.title}
          </h1>
          {recipe.description && (
            <p className="mt-4 max-w-2xl leading-7 text-muted-foreground">
              {recipe.description}
            </p>
          )}
          <div className="mt-6 cluster text-sm font-bold text-muted-foreground">
            {totalMinutes !== undefined && (
              <span>
                <Clock3 className="inline" size={17} /> {totalMinutes} min
              </span>
            )}
            {recipe.servings !== undefined && (
              <span>
                <Users className="inline" size={17} /> {recipe.servings} servings
              </span>
            )}
          </div>
          <div className="mt-7">
            <RecipePreviewActions recipeId={recipe._id} isSaved={saved !== null} sourceUrl={recipe.sourceUrl} title={recipe.title} canEdit={data.canEdit} />
          </div>
        </div>
      </div>

      <div className="mt-8 grid gap-8 lg:grid-cols-[.85fr_1.15fr]">
        <RecipeIngredients ingredients={ingredients} initialServings={recipe.servings} />
        <section>
          <h2 className="section-heading">Instructions</h2>
          <p className="section-copy mb-4">Review the recipe before deciding where to keep it.</p>
          <ol className="stack">
            {recipe.instructions.map((instruction) => (
              <li
                className="flex gap-4 rounded-xl border border-border bg-white p-5"
                key={instruction.position}
              >
                <span className="grid size-8 shrink-0 place-items-center rounded-full bg-primary text-sm font-extrabold text-white">
                  {instruction.position}
                </span>
                <p className="pt-1 text-sm leading-6">{instruction.text}</p>
              </li>
            ))}
          </ol>
        </section>
      </div>
    </div>
  );
}
