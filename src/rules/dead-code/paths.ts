export function normalizePath(file: string): string {
  return file.replace(/\\/g, "/");
}

export function isTestPath(file: string): boolean {
  return file.includes("__tests__/") || file.includes(".test.") || file.includes(".spec.");
}

/** Match a repo-relative file against an `entry` glob (`*` within a segment, `**` across segments). */
export function globMatches(file: string, pattern: string): boolean {
  const normalizedFile = normalizePath(file);
  const normalizedPattern = normalizePath(pattern).replace(/^\.\//, "");
  if (normalizedFile === normalizedPattern) return true;

  const escaped = normalizedPattern
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*/g, "\0")
    .replace(/\*/g, "[^/]*")
    .replace(/\0/g, ".*");

  return new RegExp(`^${escaped}$`).test(normalizedFile);
}
