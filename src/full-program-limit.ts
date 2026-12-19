export const DEFAULT_FULL_PROGRAM_FILE_LIMIT = 1500;

/**
 * File count above which parsing falls back from the full TypeScript program to AST-only mode.
 * Overridable through the `CBI_FULL_PROGRAM_FILE_LIMIT` environment variable; invalid values use the default.
 */
export function getFullProgramFileLimit(): number {
  const rawLimit = process.env.CBI_FULL_PROGRAM_FILE_LIMIT;
  if (!rawLimit) return DEFAULT_FULL_PROGRAM_FILE_LIMIT;

  const parsed = Number.parseInt(rawLimit, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_FULL_PROGRAM_FILE_LIMIT;
}
