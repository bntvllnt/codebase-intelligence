import { createHash, createHmac } from "crypto";
import path from "path";
import type { Finding, HistoryIdentity, HistoryRefId } from "../types/index.js";

/** Stable short digest used for every hashed value in a history entry. */
export function shortHash(text: string, length = 16): string {
  return createHash("sha256").update(text).digest("hex").slice(0, length);
}

/**
 * A ref name or commit id as a keyed hash plus whether it looked like a commit id, so neither is ever stored
 * and a copy of the history file cannot be used to guess common branch names. Without a key (an entry from
 * before ref hashes were keyed, or a plaintext name from earlier still) the hash is unkeyed: it is kept only
 * so such an entry stays readable, and it never equals a keyed hash.
 */
export function refId(name: string, key?: string): HistoryRefId {
  const kind = /^[0-9a-f]{7,40}$/i.test(name) ? "sha" : "ref";
  return { kind, hash: key === undefined ? shortHash(name, 12) : createHmac("sha256", key).update(name).digest("hex").slice(0, 12) };
}

/** Forward-slash relative path, so identities match across operating systems. */
export function posixPath(file: string): string {
  return file.split(path.sep).join("/").replace(/^\.\//, "");
}

/** JSON with sorted object keys, so equal settings always hash equal. */
export function canonicalJson(value: unknown): string {
  if (value === undefined) return "null";
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

export function identityKey(identity: Pick<HistoryIdentity, "ruleId" | "file" | "messageHash">): string {
  return `${identity.ruleId}\0${identity.file}\0${identity.messageHash}`;
}

/**
 * Line-insensitive finding identities: rule + posix file + hash of the message, with a count for duplicates.
 * Messages are hashed so history never stores raw finding text.
 */
export function buildIdentities(findings: readonly Finding[], analyzedFiles: ReadonlySet<string>): HistoryIdentity[] {
  const byKey = new Map<string, HistoryIdentity>();
  for (const finding of findings) {
    const file = posixPath(finding.file);
    const identity = { ruleId: finding.ruleId, file, messageHash: shortHash(finding.message) };
    const key = identityKey(identity);
    const existing = byKey.get(key);
    if (existing) existing.count += 1;
    else byKey.set(key, { ...identity, analyzed: analyzedFiles.has(file), count: 1 });
  }
  return [...byKey.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, identity]) => identity);
}
