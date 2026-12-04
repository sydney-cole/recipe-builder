export const MAX_IMPORT_ATTEMPTS = 5;

export function canRetryImport(recipeImport: { status: string; attemptCount: number }) {
  return recipeImport.status === "failed" && recipeImport.attemptCount < MAX_IMPORT_ATTEMPTS;
}
