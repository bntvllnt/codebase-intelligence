/**
 * The message of a thrown value; anything that is not an `Error` is stringified.
 *
 * @param thrown - A caught value.
 * @returns Human-readable text for it.
 */
export function errorMessage(thrown: unknown): string {
  return thrown instanceof Error ? thrown.message : String(thrown);
}
