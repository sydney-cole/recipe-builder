"use client";

import { useMutation } from "convex/react";
import { useState } from "react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";

export function useRetryImport() {
  const retryImport = useMutation(api.recipeIngestion.retryImport);
  const [retryingId, setRetryingId] = useState<Id<"recipeImports"> | null>(null);
  const [failedId, setFailedId] = useState<Id<"recipeImports"> | null>(null);

  async function retry(importId: Id<"recipeImports">) {
    if (retryingId !== null) return;
    setRetryingId(importId);
    setFailedId(null);
    try {
      await retryImport({ importId });
    } catch {
      setFailedId(importId);
    } finally {
      setRetryingId(null);
    }
  }

  return {
    retry,
    isRetrying: (importId: Id<"recipeImports">) => retryingId === importId,
    retryFailed: (importId: Id<"recipeImports">) => failedId === importId,
  };
}
