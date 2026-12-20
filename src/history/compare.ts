import { isTestOrDevPath } from "../rules/check.js";
import type {
  FindingHistoryEntry,
  FindingHistoryEntryV2,
  HistoryBasis,
  HistoryComparability,
  HistoryComparison,
  HistoryEntrySummary,
  HistoryFingerprintBucket,
  HistoryIdentity,
  HistoryIdentityBucket,
  HistoryMetricComparison,
  HistoryVerdictChange,
} from "../types/index.js";
import { identityKey, posixPath, shortHash } from "./identity.js";
import { isSchema2 } from "./schema.js";

/** Lists in a comparison are capped for display; every `total` is always the full count. */
export const HISTORY_LIST_CAP = 20;

type AnyEntry = FindingHistoryEntry | FindingHistoryEntryV2;

/**
 * The scope a run actually covered. A requested filter that fell back to a full check is not
 * part of it, so a new-only run that fell back compares equal to an `--all` run.
 * `--changed-workspaces` only adds a summary to the CI output and never changes findings or health.
 */
export function effectiveScope(scope: HistoryBasis["scope"]): string {
  const parts: string[] = [];
  if (scope.gate === "new-only" && !scope.fellBack.includes("new-only")) parts.push(`new-only(${scope.base ?? "?"})`);
  if (scope.changedSince !== null && !scope.fellBack.includes("changed-since")) parts.push(`changed-since(${scope.changedSince})`);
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

function metric(reasons: Array<string | null>): HistoryMetricComparison {
  const found = reasons.filter((reason): reason is string => reason !== null);
  return { status: found.length === 0 ? "comparable" : "not-comparable", reasons: found };
}

function unknownMetric(previous: AnyEntry, latest: AnyEntry, what: string): HistoryMetricComparison {
  const missing = [
    isSchema2(previous) ? null : "previous entry predates schema 2",
    isSchema2(latest) ? null : "latest entry predates schema 2",
  ].filter((reason): reason is string => reason !== null);
  return { status: "unknown", reasons: missing.map((reason) => `${reason}: no ${what} evidence`) };
}

function healthComparability(previous: HistoryBasis, latest: HistoryBasis): HistoryMetricComparison {
  return metric([
    change("tool version", previous.toolVersion, latest.toolVersion),
    change("analysis mode", previous.analysisMode, latest.analysisMode),
    change("coverage source", previous.coverage.source, latest.coverage.source),
    change("coverage basis", previous.coverage.basis, latest.coverage.basis),
    change("scope", effectiveScope(previous.scope), effectiveScope(latest.scope)),
    change("analysis config (include/exclude/entry/ignore)", previous.config.analysis, latest.config.analysis),
    change("git shape", previous.git, latest.git),
  ]);
}

function findingsComparability(previous: HistoryBasis, latest: HistoryBasis): HistoryMetricComparison {
  return metric([
    change("tool version", previous.toolVersion, latest.toolVersion),
    change("analysis mode", previous.analysisMode, latest.analysisMode),
    change("scope", effectiveScope(previous.scope), effectiveScope(latest.scope)),
    change("baseline", previous.baseline.hash, latest.baseline.hash),
    change("rule config", previous.config.rules, latest.config.rules),
    change("analysis config (include/exclude/entry/ignore)", previous.config.analysis, latest.config.analysis),
  ]);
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

function bucket(items: HistoryIdentityBucket["items"]): HistoryIdentityBucket {
  const total = items.reduce((sum, item) => sum + item.count, 0);
  return { total, items: items.slice(0, HISTORY_LIST_CAP), truncated: items.length > HISTORY_LIST_CAP };
}

function fingerprintBucket(values: readonly string[]): HistoryFingerprintBucket {
  return { total: values.length, items: values.slice(0, HISTORY_LIST_CAP), truncated: values.length > HISTORY_LIST_CAP };
}

interface RunScope {
  analyzed: ReadonlySet<string>;
  filtered: ReadonlySet<string> | null;
  production: boolean;
}

function runScope(entry: FindingHistoryEntryV2): RunScope {
  return {
    analyzed: new Set(entry.scopeFiles.analyzed),
    filtered: entry.scopeFiles.filtered ? new Set(entry.scopeFiles.filtered) : null,
    production: entry.basis.scope.production,
  };
}

/** True when the latest run could not have reported this finding's file, so its absence is not a fix. */
function isOutOfScope(identity: HistoryIdentity, latest: RunScope): boolean {
  const hash = shortHash(posixPath(identity.file), 10);
  if (latest.filtered !== null && !latest.filtered.has(hash)) return true;
  if (identity.analyzed && !latest.analyzed.has(hash)) return true;
  return latest.production && isTestOrDevPath(identity.file);
}

/**
 * True when the previous run could not have reported this finding's file although the file already existed,
 * so its appearance is not a new finding. A file the previous run never analyzed is genuinely new.
 */
function wasOutOfScope(identity: HistoryIdentity, previous: RunScope): boolean {
  const hash = shortHash(posixPath(identity.file), 10);
  const existed = !identity.analyzed || previous.analyzed.has(hash);
  if (!existed) return false;
  if (previous.production && isTestOrDevPath(identity.file)) return true;
  return previous.filtered !== null && !previous.filtered.has(hash);
}

function compareIdentities(previous: FindingHistoryEntryV2, latest: FindingHistoryEntryV2): NonNullable<HistoryComparison["findings"]> {
  const before = new Map(previous.identities.map((identity) => [identityKey(identity), identity]));
  const after = new Map(latest.identities.map((identity) => [identityKey(identity), identity]));
  const added: HistoryIdentityBucket["items"] = [];
  const noLongerSeen: HistoryIdentityBucket["items"] = [];
  const outOfScope: HistoryIdentityBucket["items"] = [];
  const newlyInScope: HistoryIdentityBucket["items"] = [];
  const previousScope = runScope(previous);
  const latestScope = runScope(latest);
  let persisting = 0;
  for (const [key, identity] of after) {
    const old = before.get(key)?.count ?? 0;
    persisting += Math.min(old, identity.count);
    if (identity.count <= old) continue;
    const appeared = { ruleId: identity.ruleId, file: identity.file, count: identity.count - old };
    (wasOutOfScope(identity, previousScope) ? newlyInScope : added).push(appeared);
  }
  for (const [key, identity] of before) {
    const current = after.get(key)?.count ?? 0;
    if (identity.count <= current) continue;
    const gone = { ruleId: identity.ruleId, file: identity.file, count: identity.count - current };
    (isOutOfScope(identity, latestScope) ? outOfScope : noLongerSeen).push(gone);
  }
  return {
    added: bucket(added),
    persisting: { total: persisting },
    noLongerSeen: bucket(noLongerSeen),
    outOfScope: bucket(outOfScope),
    newlyInScope: bucket(newlyInScope),
  };
}

function fingerprintObservations(previous: AnyEntry, latest: AnyEntry): HistoryComparison["observations"] {
  const before = new Set(previous.fingerprints);
  const after = new Set(latest.fingerprints);
  return {
    newlySeenFingerprints: fingerprintBucket([...after].filter((value) => !before.has(value)).sort()),
    noLongerSeenFingerprints: fingerprintBucket([...before].filter((value) => !after.has(value)).sort()),
  };
}

function roundDelta(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Compare the latest entry with the one before it, metric by metric.
 * Evidence an entry does not carry (legacy entries) is reported as `unknown`, never as a change.
 * A delta is reported only when the metric is comparable.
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
  const findings = findingsComparability(previous.basis, latest.basis);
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
    findings: compareIdentities(previous, latest),
    observations: fingerprintObservations(previous, latest),
  };
}
