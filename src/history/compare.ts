import type {
  FindingHistoryEntry,
  FindingHistoryEntryV2,
  HistoryBasis,
  HistoryComparability,
  HistoryComparison,
  HistoryEntrySummary,
  HistoryGitRefs,
  HistoryMetricComparison,
  HistoryRefId,
  HistoryVerdictChange,
} from "../types/index.js";
import { compareIdentities, fingerprintObservations } from "./changes.js";
import { rangeDifferences } from "./scope.js";
import { isSchema2 } from "./schema.js";

type AnyEntry = FindingHistoryEntry | FindingHistoryEntryV2;

/** A hashed ref as shown in a scope label. The name itself is never stored, so only its hash prefix can be shown. */
function refLabel(ref: HistoryRefId | null): string {
  return ref === null ? "?" : `${ref.kind}:${ref.hash.slice(0, 8)}`;
}

/**
 * The scope a run actually covered. A requested filter that fell back to a full check is not
 * part of it, so a new-only run that fell back compares equal to an `--all` run.
 * `--changed-workspaces` only adds a summary to the CI output and never changes findings or health.
 */
function effectiveScope(scope: HistoryBasis["scope"]): string {
  const parts: string[] = [];
  if (scope.gate === "new-only" && !scope.fellBack.includes("new-only")) parts.push(`new-only(${refLabel(scope.base)})`);
  if (scope.changedSince !== null && !scope.fellBack.includes("changed-since")) parts.push(`changed-since(${refLabel(scope.changedSince)})`);
  if (scope.diffFile && !scope.fellBack.includes("diff-file")) parts.push("diff-file");
  if (scope.production) parts.push("production");
  return parts.length === 0 ? "all" : parts.join("+");
}

function scopeLabel(scope: HistoryBasis["scope"]): string {
  return scope.fellBack.length === 0 ? effectiveScope(scope) : `${effectiveScope(scope)} (fell back: ${scope.fellBack.join(", ")})`;
}

function change(label: string, previous: unknown, current: unknown): string | null {
  return Object.is(previous, current) ? null : `${label} changed (${String(previous)} -> ${String(current)})`;
}

/** Not comparable when anything changed; unknown when nothing changed but evidence is missing; otherwise comparable. */
function metric(reasons: Array<string | null>, missing: readonly string[] = []): HistoryMetricComparison {
  const found = reasons.filter((reason): reason is string => reason !== null);
  if (found.length > 0) return { status: "not-comparable", reasons: found };
  return missing.length > 0 ? { status: "unknown", reasons: [...missing] } : { status: "comparable", reasons: [] };
}

function unknownMetric(previous: AnyEntry, latest: AnyEntry, what: string): HistoryMetricComparison {
  const missing = [
    isSchema2(previous) ? null : "previous entry predates schema 2",
    isSchema2(latest) ? null : "latest entry predates schema 2",
  ].filter((reason): reason is string => reason !== null);
  return { status: "unknown", reasons: missing.map((reason) => `${reason}: no ${what} evidence`) };
}

function refsLabel(refs: HistoryGitRefs): string {
  return `remote branches ${refs.remoteBranches}, tags ${refs.tags}`;
}

/** A change in what `git log --all` can see. Null when either run could not read its refs (reported as unknown instead). */
function refsChange(previous: HistoryGitRefs | null, latest: HistoryGitRefs | null): string | null {
  return previous === null || latest === null ? null : change("git ref coverage", refsLabel(previous), refsLabel(latest));
}

/**
 * A change in the commits `git log --all` sees beyond HEAD: a commit on another branch (or one that was
 * merged in), a fetch that advanced a remote branch, a stash. HEAD's own progress does not change it. The
 * digests are hashes, so the reason names the kinds of change and never a branch or a commit.
 */
function offHeadChange(previous: string | null, latest: string | null): string | null {
  if (previous === null || latest === null || previous === latest) return null;
  return "commits visible to git log --all but not reachable from HEAD changed (other branch, fetch, stash or merge)";
}

/** Missing git ref evidence only matters for a Git directory: a non-Git one has no refs to read. */
function missingRefs(label: string, basis: HistoryBasis): string | null {
  return basis.git !== "non-git" && basis.gitRefs === null ? `${label} entry could not read its git refs` : null;
}

function missingOffHead(label: string, basis: HistoryBasis): string | null {
  return basis.git !== "non-git" && basis.offHead === null ? `${label} entry has no digest of the commits outside HEAD` : null;
}

/**
 * Health is computed from the whole analyzed graph, so it does not depend on which findings a scope
 * filter kept. It depends on the tool, the analysis settings, coverage, and what Git history was visible
 * (churn reads `git log --all`).
 */
function healthComparability(previous: HistoryBasis, latest: HistoryBasis): HistoryMetricComparison {
  return metric(
    [
      change("tool version", previous.toolVersion, latest.toolVersion),
      change("analysis mode", previous.analysisMode, latest.analysisMode),
      change("coverage source", previous.coverage.source, latest.coverage.source),
      change("coverage basis", previous.coverage.basis, latest.coverage.basis),
      change("analysis config (include/exclude/entry/ignore)", previous.config.analysis, latest.config.analysis),
      change("git shape", previous.git, latest.git),
      refsChange(previous.gitRefs, latest.gitRefs),
      offHeadChange(previous.offHead, latest.offHead),
    ],
    [
      missingRefs("previous", previous),
      missingRefs("latest", latest),
      missingOffHead("previous", previous),
      missingOffHead("latest", latest),
    ].filter((reason): reason is string => reason !== null),
  );
}

function findingsComparability(previous: FindingHistoryEntryV2, latest: FindingHistoryEntryV2): HistoryMetricComparison {
  const before = previous.basis;
  const after = latest.basis;
  const ranges = rangeDifferences(previous, latest);
  return metric(
    [
      change("tool version", before.toolVersion, after.toolVersion),
      change("analysis mode", before.analysisMode, after.analysisMode),
      change("scope", effectiveScope(before.scope), effectiveScope(after.scope)),
      change("baseline", before.baseline.hash, after.baseline.hash),
      change("rule config", before.config.rules, after.config.rules),
      change("analysis config (include/exclude/entry/ignore)", before.config.analysis, after.config.analysis),
      ranges.files > 0 ? `evaluated line ranges differ in ${String(ranges.files)} file(s) with findings` : null,
    ],
    ranges.missing,
  );
}

/** Effective gate thresholds that differ, by the gate they feed: the check gate, the health gate and max-new. */
function thresholdChanges(previous: HistoryBasis, latest: HistoryBasis): Record<"check" | "health" | "maxNew", Array<string | null>> {
  return {
    check: [
      change("fail-on", previous.gates.failOn, latest.gates.failOn),
      change("max warnings", previous.gates.maxWarnings, latest.gates.maxWarnings),
    ],
    health: [change("min score", previous.gates.minScore, latest.gates.minScore)],
    maxNew: [change("max new", previous.gates.maxNew, latest.gates.maxNew)],
  };
}

function statusOf(reasons: ReadonlyArray<string | null>): HistoryComparability {
  return reasons.some((reason) => reason !== null) ? "not-comparable" : "comparable";
}

function combine(...parts: HistoryComparability[]): HistoryComparability {
  if (parts.includes("not-comparable")) return "not-comparable";
  return parts.includes("unknown") ? "unknown" : "comparable";
}

function verdictChange(previous: string | null, current: string | null, status: HistoryComparability): HistoryVerdictChange {
  return { previous, current, status, changed: previous !== null && current !== null ? previous !== current : null };
}

function summarize(entry: AnyEntry): HistoryEntrySummary {
  return isSchema2(entry)
    ? { timestamp: entry.timestamp, schema: 2, scope: scopeLabel(entry.basis.scope) }
    : { timestamp: entry.timestamp, schema: 1, scope: null };
}

function roundDelta(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Compare the latest entry with the one before it, metric by metric.
 * Evidence an entry does not carry (legacy entries) is reported as `unknown`, never as a change.
 * A delta is reported only when the metric is comparable, and the finding buckets carry the findings
 * status, so a consumer can tell a trend from two unrelated observations.
 */
export function compareEntries(previous: AnyEntry, latest: AnyEntry): HistoryComparison {
  if (!isSchema2(previous) || !isSchema2(latest)) {
    return {
      latest: summarize(latest),
      previous: summarize(previous),
      metrics: {
        health: unknownMetric(previous, latest, "health"),
        findings: unknownMetric(previous, latest, "finding identity"),
        gates: unknownMetric(previous, latest, "gate"),
      },
      verdicts: {
        overall: verdictChange(isSchema2(previous) ? previous.overallVerdict : null, isSchema2(latest) ? latest.overallVerdict : null, "unknown"),
        health: verdictChange(isSchema2(previous) ? previous.healthVerdict : null, isSchema2(latest) ? latest.healthVerdict : null, "unknown"),
        check: verdictChange(previous.verdict, latest.verdict, "unknown"),
      },
      health: {
        previous: isSchema2(previous) ? previous.health.score : null,
        current: isSchema2(latest) ? latest.health.score : null,
        delta: null,
      },
      findings: null,
      observations: fingerprintObservations(previous, latest),
    };
  }

  const health = healthComparability(previous.basis, latest.basis);
  const findings = findingsComparability(previous, latest);
  const thresholds = thresholdChanges(previous.basis, latest.basis);
  const gates = metric([...thresholds.check, ...thresholds.health, ...thresholds.maxNew]);
  return {
    latest: summarize(latest),
    previous: summarize(previous),
    metrics: { health, findings, gates },
    verdicts: {
      overall: verdictChange(previous.overallVerdict, latest.overallVerdict, combine(gates.status, health.status, findings.status)),
      health: verdictChange(previous.healthVerdict, latest.healthVerdict, combine(statusOf(thresholds.health), health.status)),
      check: verdictChange(previous.checkVerdict, latest.checkVerdict, combine(statusOf(thresholds.check), findings.status)),
    },
    health: {
      previous: previous.health.score,
      current: latest.health.score,
      delta: health.status === "comparable" ? roundDelta(latest.health.score - previous.health.score) : null,
    },
    findings: { status: findings.status, ...compareIdentities(previous, latest) },
    observations: fingerprintObservations(previous, latest),
  };
}
