"use client";

import { useQuery } from "convex/react";
import { BookPlus, LoaderCircle, RotateCcw } from "lucide-react";
import { useRouter } from "next/navigation";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { recipeImportFailureMessage } from "@/lib/recipe-import-errors";
import { useRetryImport } from "@/components/recipes/use-retry-import";

export function ImportResultDialog({
  importId,
  open,
  onOpenChange,
}: {
  importId: Id<"recipeImports"> | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const router = useRouter();
  const { retry, isRetrying, retryFailed } = useRetryImport();
  const importResult = useQuery(
    api.email.importResult,
    importId === null ? "skip" : { importId },
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[min(94vw,640px)]">
        <DialogTitle>Recipe result</DialogTitle>
        <DialogDescription>
          Choose the result to open its recipe page before deciding whether to save it.
        </DialogDescription>
        {importResult === null ? (
          <Alert className="mt-5 border-red-300 bg-red-50 text-red-900" role="alert">
            <AlertTitle>Recipe import not found</AlertTitle>
            <AlertDescription>It may have been removed. Try importing the link again.</AlertDescription>
          </Alert>
        ) : importId !== null && importResult?.status === "failed" ? (
          <Alert className="mt-5 border-red-300 bg-red-50 text-red-900" role="alert">
            <AlertTitle>Recipe import failed</AlertTitle>
            <AlertDescription>{recipeImportFailureMessage(importResult.errorMessage)}</AlertDescription>
            {importResult.canRetry
              ? <Button className="mt-3" size="sm" variant="secondary" disabled={isRetrying(importId)} onClick={() => void retry(importId)}><RotateCcw size={16} />{isRetrying(importId) ? "Retrying…" : "Try again"}</Button>
              : <p className="mt-3 text-sm font-bold">This link can’t be retried again.</p>}
            {retryFailed(importId) && <p className="mt-2 text-sm font-bold">Couldn’t retry this import. Try again.</p>}
          </Alert>
        ) : importResult?.recipeId ? (
          <Card className="mt-5">
            <CardContent className="stack p-5">
              <div>
                <h3>{importResult.title ?? "Imported recipe"}</h3>
                {importResult.description && (
                  <p className="mt-2 text-sm leading-6 text-muted-foreground">{importResult.description}</p>
                )}
              </div>
              <Button onClick={() => router.push(`/app/recipes/${importResult.recipeId}`)}>
                <BookPlus size={16} />
                Choose recipe
              </Button>
            </CardContent>
          </Card>
        ) : (
          <p className="mt-5 flex items-center gap-2 rounded-lg bg-primary-soft p-4 text-sm font-semibold text-primary" role="status">
            <LoaderCircle className="animate-spin" size={17} />
            Reading the recipe and preparing your result…
          </p>
        )}
      </DialogContent>
    </Dialog>
  );
}
