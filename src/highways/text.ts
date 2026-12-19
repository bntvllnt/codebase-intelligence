import { createHash } from "node:crypto";

export function hashId(parts: readonly string[]): string {
  return createHash("sha1").update(parts.join("\0")).digest("hex").slice(0, 10);
}

/** Lower-case words of a symbol name, ignoring a leading `Owner.` qualifier: `UserService.getUserById` -> get, user, by, id. */
export function splitWords(value: string): string[] {
  return value
    .replace(/^[^.]+\./, "")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[^A-Za-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => word.toLowerCase());
}

export function normalizedOptional(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed.toLowerCase() : undefined;
}

export function symbolHasOperation(symbol: string, operation: string): boolean {
  return splitWords(symbol).includes(operation.toLowerCase());
}

function capitalize(value: string): string {
  return `${value[0].toUpperCase()}${value.slice(1)}`;
}

export function pascalWords(value: string): string {
  return splitWords(value).map(capitalize).join("");
}

export function kebabWords(value: string): string {
  return splitWords(value).join("-");
}
