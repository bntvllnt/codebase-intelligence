import type { CiOptions, CiResult } from "../ci/index.js";
import type {
  CheckObservation,
  CodebaseGraph,
  FindingHistoryEntry,
  FindingHistoryEntryV2,
  FindingHistoryResult,
  GitBasis,
} from "../types/index.js";
import { compareEntries } from "./compare.js";
import { parseHistoryEntry } from "./schema.js";
import { buildHistoryEntry } from "./snapshot.js";
import { appendHistoryItem, historyFilePath, readHistoryFile, type HistoryRead } from "./store.js";

interface HistoryRecordInput {
  rootDir: string;
  toolVersion: string;
  graph: CodebaseGraph;
  ci: CiResult;
  options: CiOptions;
  /** The git state the graph's churn was measured against (from the index, not re-read now); null when the index does not carry it. */
  gitBasis: GitBasis | null;
}

interface HistoryRecording {
  /** Pass to `runCi` as `options.observe` so the recorder sees the scope the check actually applied. */
  observe: (observation: CheckObservation) => void;
  /** Append a schema 2 entry for the finished run, then return the updated history. */
  record: (input: HistoryRecordInput) => FindingHistoryResult;
}

/** Opt-in recorder for `ci --history`. `record` needs `observe` to have run first (`runCi` does that). */
export function createHistoryRecording(): HistoryRecording {
  let observed: CheckObservation | undefined;
  return {
    observe: (observation) => {
      observed = observation;
    },
    record: (input) => {
      const observation = observed;
      if (!observation) throw new Error("history recording needs runCi to be called with this recorder's observe");
      const { gitBasis } = input;
      if (gitBasis === null) throw new Error("history recording needs the git state the index was measured against; run with --force");
      const { entry, warnings } = buildHistoryEntry({ ...input, observation, gitBasis });
      const { movedAside } = appendHistoryItem(historyFilePath(input.rootDir), entry);
      const result = readFindingHistory(input.rootDir);
      result.warnings.push(...warnings);
      if (movedAside) result.warnings.push(`existing history was unreadable and was moved to ${movedAside}; a new history was started`);
      return result;
    },
  };
}

function usableEntries(items: readonly unknown[]): Array<FindingHistoryEntry | FindingHistoryEntryV2> {
  return items.flatMap((item) => {
    const entry = parseHistoryEntry(item);
    return entry ? [entry] : [];
  });
}

/** Read `.codebase-intelligence/history.json` and compare the latest entry with the one before it. */
export function readFindingHistory(rootDir: string): FindingHistoryResult {
  const file = historyFilePath(rootDir);
  const warnings: string[] = [];
  let stored: HistoryRead = { items: [], problem: null };
  try {
    stored = readHistoryFile(file);
  } catch (error) {
    warnings.push(error instanceof Error ? error.message : String(error));
  }
  const { items, problem } = stored;
  const entries = usableEntries(items);
  const skipped = items.length - entries.length;
  if (problem !== null) warnings.push(`history file is ${problem}; it was left untouched and the next \`ci --history\` run will move it aside`);
  if (skipped > 0) warnings.push(`${String(skipped)} stored item(s) were not readable and were ignored (left untouched in the file)`);
  const previousEntry = entries.at(-2);
  const latestEntry = entries.at(-1);
  const previous = previousEntry?.fingerprints.length;
  const current = latestEntry?.fingerprints.length;
  const delta = previous !== undefined && current !== undefined ? current - previous : undefined;
  return {
    path: file,
    entries,
    trend: { previous, current, delta },
    summary: entries.length === 0 ? "No local finding history yet." : `${String(entries.length)} run(s), latest finding count ${String(current ?? 0)}.`,
    comparison: previousEntry && latestEntry ? compareEntries(previousEntry, latestEntry) : null,
    warnings,
  };
}
