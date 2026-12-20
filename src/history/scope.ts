import type { FindingHistoryEntryV2, HistoryBasis, HistoryIdentity } from "../types/index.js";
import { posixPath, shortHash } from "./identity.js";

/** What one recorded run covered, indexed for set lookups. File keys are the hashes stored in `scopeFiles`. */
export interface RunScope {
  analyzed: ReadonlySet<string>;
  filtered: ReadonlySet<string> | null;
  production: boolean;
  /** True when a `--changed-since` or `--diff-file` filter was applied (a fallback to a full check is not one). */
  usesRanges: boolean;
  ranges: Record<string, string> | null | undefined;
  contents: ReadonlyMap<string, string>;
}

function appliedRanges(scope: HistoryBasis["scope"]): boolean {
  return (scope.diffFile && !scope.fellBack.includes("diff-file")) || (scope.changedSince !== null && !scope.fellBack.includes("changed-since"));
}

export function runScope(entry: FindingHistoryEntryV2): RunScope {
  return {
    analyzed: new Set(entry.scopeFiles.analyzed),
    filtered: entry.scopeFiles.filtered ? new Set(entry.scopeFiles.filtered) : null,
    production: entry.basis.scope.production,
    usesRanges: appliedRanges(entry.basis.scope),
    ranges: entry.scopeFiles.ranges,
    contents: new Map(Object.entries(entry.scopeFiles.contents ?? {})),
  };
}

export function fileKey(identity: Pick<HistoryIdentity, "file">): string {
  return shortHash(posixPath(identity.file), 10);
}

/** The line-range signature a run applied to a file: null when none, undefined when the entry has no such evidence. */
function signatureOf(run: RunScope, key: string): string | null | undefined {
  if (!run.usesRanges) return null;
  if (!run.ranges) return undefined;
  return run.ranges[key] ?? null;
}

/**
 * True when the lines evaluated in this file differ between the runs, or cannot be told. A finding that
 * enters or leaves because its lines entered or left the range is not a change in the code.
 */
export function rangesDiffer(previous: RunScope, latest: RunScope, key: string): boolean {
  const before = signatureOf(previous, key);
  const after = signatureOf(latest, key);
  return before === undefined || after === undefined || before !== after;
}

/** Files with findings whose evaluated lines differ between the runs, plus any run that lacks range evidence. */
export function rangeDifferences(previous: FindingHistoryEntryV2, latest: FindingHistoryEntryV2): { files: number; missing: string[] } {
  const before = runScope(previous);
  const after = runScope(latest);
  const missing = [
    before.usesRanges && !before.ranges ? "previous entry has no line-range evidence" : null,
    after.usesRanges && !after.ranges ? "latest entry has no line-range evidence" : null,
  ].filter((reason): reason is string => reason !== null);
  if (missing.length > 0) return { files: 0, missing };
  const keys = new Set([...previous.identities, ...latest.identities].map(fileKey));
  return { files: [...keys].filter((key) => rangesDiffer(before, after, key)).length, missing };
}
