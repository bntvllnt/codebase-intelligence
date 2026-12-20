import { isTestOrDevPath } from "../rules/check.js";
import type {
  FindingHistoryEntry,
  FindingHistoryEntryV2,
  HistoryComparison,
  HistoryFingerprintBucket,
  HistoryIdentity,
  HistoryIdentityBucket,
  HistoryMovedBucket,
} from "../types/index.js";
import { identityKey } from "./identity.js";
import { fileKey, rangesDiffer, runScope, type RunScope } from "./scope.js";

/** Lists in a comparison are capped for display; every `total` is always the full count. */
const HISTORY_LIST_CAP = 20;

/** An identity whose count grew or shrank between two runs, by `count`. */
interface Delta {
  identity: HistoryIdentity;
  count: number;
}

type Moved = HistoryMovedBucket["items"][number];

function bucket(deltas: readonly Delta[]): HistoryIdentityBucket {
  const items = deltas.map(({ identity, count }) => ({ ruleId: identity.ruleId, file: identity.file, count }));
  return { total: items.reduce((sum, entry) => sum + entry.count, 0), items: items.slice(0, HISTORY_LIST_CAP), truncated: items.length > HISTORY_LIST_CAP };
}

function movedBucket(moved: readonly Moved[]): HistoryMovedBucket {
  return {
    total: moved.reduce((sum, entry) => sum + entry.count, 0),
    items: moved.slice(0, HISTORY_LIST_CAP),
    truncated: moved.length > HISTORY_LIST_CAP,
  };
}

/** True when the latest run could not have reported this finding's file, so its absence is not a fix. */
function leftScope(identity: HistoryIdentity, previous: RunScope, latest: RunScope): boolean {
  const key = fileKey(identity);
  if (latest.filtered !== null && !latest.filtered.has(key)) return true;
  if (identity.analyzed && !latest.analyzed.has(key)) return true;
  if (latest.production && isTestOrDevPath(identity.file)) return true;
  return rangesDiffer(previous, latest, key);
}

/**
 * True when the previous run could not have reported this finding's file or lines although the file
 * already existed, so its appearance is not a new finding. A file the previous run never analyzed is new.
 */
function enteredScope(identity: HistoryIdentity, previous: RunScope, latest: RunScope): boolean {
  const key = fileKey(identity);
  if (identity.analyzed && !previous.analyzed.has(key)) return false;
  if (previous.production && isTestOrDevPath(identity.file)) return true;
  if (previous.filtered !== null && !previous.filtered.has(key)) return true;
  return rangesDiffer(previous, latest, key);
}

function groupByFile(deltas: readonly Delta[]): Map<string, Delta[]> {
  const groups = new Map<string, Delta[]>();
  for (const delta of deltas) groups.set(delta.identity.file, [...(groups.get(delta.identity.file) ?? []), delta]);
  return groups;
}

/**
 * Pair findings of a file that disappeared with findings of a file that appeared, but only on evidence:
 * the two files share one content hash and nothing else disappeared or appeared with that hash. Same
 * rule, message and count alone prove nothing. Paired counts are taken out of both lists in place.
 */
function pairMoves(previous: RunScope, latest: RunScope, gone: readonly Delta[], fresh: readonly Delta[]): Moved[] {
  const goneByFile = groupByFile(gone);
  const freshByFile = groupByFile(fresh);
  const byContent = new Map<string, { gone: string[]; fresh: string[] }>();
  const slot = (hash: string): { gone: string[]; fresh: string[] } => {
    const existing = byContent.get(hash);
    if (existing) return existing;
    const created = { gone: [], fresh: [] };
    byContent.set(hash, created);
    return created;
  };
  for (const file of goneByFile.keys()) {
    const hash = previous.contents.get(fileKey({ file }));
    if (hash !== undefined) slot(hash).gone.push(file);
  }
  for (const file of freshByFile.keys()) {
    const hash = latest.contents.get(fileKey({ file }));
    if (hash !== undefined) slot(hash).fresh.push(file);
  }
  const moved: Moved[] = [];
  for (const candidates of byContent.values()) {
    const from = candidates.gone.length === 1 ? candidates.gone.at(0) : undefined;
    const to = candidates.fresh.length === 1 ? candidates.fresh.at(0) : undefined;
    if (from === undefined || to === undefined) continue;
    for (const before of goneByFile.get(from) ?? []) {
      const after = (freshByFile.get(to) ?? []).find(
        (delta) => delta.count > 0 && delta.identity.ruleId === before.identity.ruleId && delta.identity.messageHash === before.identity.messageHash,
      );
      if (!after || before.count <= 0) continue;
      const count = Math.min(before.count, after.count);
      before.count -= count;
      after.count -= count;
      moved.push({ ruleId: before.identity.ruleId, from, to, count });
    }
  }
  return moved.sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : a.ruleId < b.ruleId ? -1 : a.ruleId > b.ruleId ? 1 : 0));
}

/**
 * Compare finding identities, with multiplicity. A difference is called added or noLongerSeen only when
 * both runs could have seen it. Otherwise it is outOfScope or newlyInScope (the file or its evaluated
 * lines were not covered), or moved (a renamed file, on content-hash evidence).
 */
export function compareIdentities(previous: FindingHistoryEntryV2, latest: FindingHistoryEntryV2): Omit<NonNullable<HistoryComparison["findings"]>, "status"> {
  const before = new Map(previous.identities.map((identity) => [identityKey(identity), identity]));
  const after = new Map(latest.identities.map((identity) => [identityKey(identity), identity]));
  const appeared: Delta[] = [];
  const vanished: Delta[] = [];
  let persisting = 0;
  for (const [key, identity] of after) {
    const old = before.get(key)?.count ?? 0;
    persisting += Math.min(old, identity.count);
    if (identity.count > old) appeared.push({ identity, count: identity.count - old });
  }
  for (const [key, identity] of before) {
    const current = after.get(key)?.count ?? 0;
    if (identity.count > current) vanished.push({ identity, count: identity.count - current });
  }
  const previousRun = runScope(previous);
  const latestRun = runScope(latest);
  const gone = vanished.filter(({ identity }) => identity.analyzed && !latestRun.analyzed.has(fileKey(identity)));
  const fresh = appeared.filter(({ identity }) => identity.analyzed && !previousRun.analyzed.has(fileKey(identity)));
  const moved = pairMoves(previousRun, latestRun, gone, fresh);
  const lost = vanished.filter((delta) => delta.count > 0);
  const found = appeared.filter((delta) => delta.count > 0);
  const outOfScope = new Set(lost.filter(({ identity }) => leftScope(identity, previousRun, latestRun)));
  const newlyInScope = new Set(found.filter(({ identity }) => enteredScope(identity, previousRun, latestRun)));
  return {
    added: bucket(found.filter((delta) => !newlyInScope.has(delta))),
    persisting: { total: persisting },
    noLongerSeen: bucket(lost.filter((delta) => !outOfScope.has(delta))),
    outOfScope: bucket([...outOfScope]),
    newlyInScope: bucket([...newlyInScope]),
    moved: movedBucket(moved),
  };
}

function fingerprintBucket(values: readonly string[]): HistoryFingerprintBucket {
  return { total: values.length, items: values.slice(0, HISTORY_LIST_CAP), truncated: values.length > HISTORY_LIST_CAP };
}

/** Raw fingerprint set differences. Fingerprints include line numbers, so these are observations only. */
export function fingerprintObservations(previous: FindingHistoryEntry, latest: FindingHistoryEntry): HistoryComparison["observations"] {
  const before = new Set(previous.fingerprints);
  const after = new Set(latest.fingerprints);
  return {
    newlySeenFingerprints: fingerprintBucket([...after].filter((value) => !before.has(value)).sort()),
    noLongerSeenFingerprints: fingerprintBucket([...before].filter((value) => !after.has(value)).sort()),
  };
}
