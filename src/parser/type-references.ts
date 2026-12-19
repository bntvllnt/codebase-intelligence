const TYPE_REFERENCE_STOP_WORDS = new Set([
  "Array",
  "Date",
  "Error",
  "Map",
  "Promise",
  "Readonly",
  "ReadonlyArray",
  "Record",
  "Set",
  "WeakMap",
  "WeakSet",
]);

/** Distinct values in locale order. */
export function uniqueSorted(values: readonly string[]): string[] {
  return [...new Set(values)].sort((left, right) => left.localeCompare(right));
}

/** Capitalised identifiers mentioned in a type's text, minus well-known built-in containers. */
export function extractTypeReferences(typeText: string | undefined): string[] {
  if (!typeText) return [];
  const matches = typeText.match(/\b[A-Z][A-Za-z0-9_$]*\b/g) ?? [];
  return uniqueSorted(matches.filter((name) => !TYPE_REFERENCE_STOP_WORDS.has(name)));
}
