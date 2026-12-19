import type { CodebaseGraph, DuplicationMode } from "../types/index.js";
import { collectCandidates, exactGroups, isCrossFileGroup, weakGroups } from "./candidates.js";
import { buildFamily, compareFamily, traceFamily } from "./families.js";
import type { DuplicationOptions, DuplicationResult } from "./types.js";

export type {
  DuplicationFamily,
  DuplicationMember,
  DuplicationOptions,
  DuplicationResult,
  DuplicationSimilarity,
  DuplicationTrace,
  DuplicationTraceMember,
  DuplicationTracePair,
} from "./types.js";

export const DUPLICATION_MODES = ["strict", "mild", "weak"] as const;
export const DEFAULT_DUPLICATION_MODE: DuplicationMode = "mild";
export const DEFAULT_DUPLICATION_MIN_TOKENS = 30;

const DUPLICATION_THRESHOLDS: Record<DuplicationMode, number> = {
  strict: 1,
  mild: 1,
  weak: 0.72,
};

/**
 * Find families of near-identical function-like symbols, optionally tracing one family's tokens.
 */
export function computeDuplication(graph: CodebaseGraph, options: DuplicationOptions = {}): DuplicationResult {
  const mode = options.mode ?? DEFAULT_DUPLICATION_MODE;
  const minTokens = options.minTokens ?? DEFAULT_DUPLICATION_MIN_TOKENS;
  const skipLocal = options.skipLocal ?? false;
  const threshold = DUPLICATION_THRESHOLDS[mode];
  const candidates = collectCandidates(graph, mode, minTokens);
  const groups = mode === "weak" ? weakGroups(candidates, threshold) : exactGroups(candidates);
  const families = groups
    .filter((group) => !skipLocal || isCrossFileGroup(group))
    .map((group) => buildFamily(mode, threshold, group))
    .sort(compareFamily);
  const candidatesByKey = new Map(candidates.map((candidate) => [candidate.key, candidate]));
  const tracedFamily = options.trace ? families.find((family) => family.id === options.trace) : undefined;

  return {
    mode,
    minTokens,
    skipLocal,
    threshold,
    totalCandidates: candidates.length,
    totalFamilies: families.length,
    families: options.trace ? families.filter((family) => family.id === options.trace) : families,
    trace: options.trace ? traceFamily(options.trace, mode, threshold, tracedFamily, candidatesByKey) : undefined,
  };
}
