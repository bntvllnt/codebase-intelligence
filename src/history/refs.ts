import { execFileSync } from "child_process";
import { createHmac } from "crypto";
import { DEFAULT_CI_BASE } from "../ci/index.js";
import type { HistoryRefId } from "../types/index.js";
import { shortHash } from "./identity.js";

/** `HEAD` or `@` followed by `~N` / `^N` steps only: no branch, tag or remote name can be in it. */
const RELATIVE_SELECTOR = /^(?:HEAD|@)((?:[~^]\d{0,9})*)$/;
const COMMIT_ID = /^[0-9a-f]{7,40}$/i;

/**
 * One spelling for a HEAD-relative selector, so `HEAD^`, `HEAD~` and `HEAD~1` are the same scope and `HEAD~2`
 * is a different one: first-parent steps (`~N`, `^`, `^1`) add up to `~N`, `^N` for N >= 2 picks that parent,
 * `^0` is the commit itself. Null when the selector is anything else.
 */
export function normalizeRelativeSelector(selector: string): string | null {
  const steps = RELATIVE_SELECTOR.exec(selector)?.[1];
  if (steps === undefined) return null;
  let form = "HEAD";
  let firstParentSteps = 0;
  const flush = (): void => {
    if (firstParentSteps > 0) form += `~${String(firstParentSteps)}`;
    firstParentSteps = 0;
  };
  for (const [, operator, digits] of steps.matchAll(/([~^])(\d*)/g)) {
    const count = digits === "" ? 1 : Number(digits);
    if (operator === "~" || count === 1) firstParentSteps += count;
    else if (count > 1) {
      flush();
      form += `^${String(count)}`;
    }
  }
  flush();
  return form;
}

/** The full commit id a commit-id selector names; the selector itself, lowercased, when git cannot resolve it. */
function fullCommitId(rootDir: string, selector: string): string {
  try {
    const resolved = execFileSync("git", ["rev-parse", "--verify", "--quiet", `${selector}^{commit}`], {
      cwd: rootDir,
      encoding: "utf-8",
      timeout: 10_000,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return resolved === "" ? selector.toLowerCase() : resolved.toLowerCase();
  } catch {
    return selector.toLowerCase();
  }
}

/**
 * How a `--base` or `--changed-since` selector is kept in history (see `HistoryRefId`). Only a named ref needs
 * the secret key, so `key` is asked for lazily: a run that scopes by the default base, by `HEAD~N` or by a
 * commit id never creates one.
 */
export function scopeRefId(selector: string, rootDir: string, key: () => string): HistoryRefId {
  if (selector === DEFAULT_CI_BASE) return { kind: "default" };
  const relative = normalizeRelativeSelector(selector);
  if (relative !== null) return { kind: "relative", form: relative };
  if (COMMIT_ID.test(selector)) return { kind: "commit", hash: shortHash(fullCommitId(rootDir, selector), 12) };
  return { kind: "ref", hash: createHmac("sha256", key()).update(selector).digest("hex").slice(0, 12) };
}

/** A plaintext selector from an entry written before selectors were hashed: hashed on read, never kept or shown. */
export function legacyRefId(name: string): HistoryRefId {
  return { kind: COMMIT_ID.test(name) ? "sha" : "ref", hash: shortHash(name, 12) };
}

/** The whole stored identity, for comparing two scopes. */
export function refIdentity(ref: HistoryRefId | null): string {
  if (ref === null) return "?";
  if (ref.kind === "default") return "default";
  return ref.kind === "relative" ? `relative:${ref.form}` : `${ref.kind}:${ref.hash}`;
}

/** A short form for scope labels. Never a name: a relative selector is public, a hash is cut to 8 hex. */
export function refLabel(ref: HistoryRefId | null): string {
  if (ref === null) return "?";
  if (ref.kind === "default") return "default";
  return ref.kind === "relative" ? ref.form : `${ref.kind}:${ref.hash.slice(0, 8)}`;
}
