"use client";

import { useMutation } from "convex/react";
import { useState } from "react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";

export function useAddToBook(recipeId: Id<"recipes">) {
  const addToBook = useMutation(api.recipeCards.addToBook);
  const [isSaving, setIsSaving] = useState(false);
  const [savedLocally, setSavedLocally] = useState(false);
  const [failed, setFailed] = useState(false);

  async function save() {
    if (isSaving) return false;
    setIsSaving(true);
    setFailed(false);
    try {
      await addToBook({ recipeId });
      setSavedLocally(true);
      return true;
    } catch {
      setFailed(true);
      return false;
    } finally {
      setIsSaving(false);
    }
  }

  return { save, isSaving, savedLocally, failed };
}
