import { createHash } from "node:crypto";
import type { DuplicationMode } from "../types/index.js";
import { compareCandidate, memberKey } from "./candidates.js";
import { pairwiseSimilarities, roundSimilarity } from "./similarity.js";
import type {
  DuplicationCandidate,
  DuplicationFamily,
  DuplicationSimilarity,
  DuplicationTrace,
  DuplicationTracePair,
} from "./types.js";

const TRACE_TOKEN_LIMIT = 120;

function hashString(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 10);
}

function summarizeSimilarity(threshold: number, pairs: DuplicationTracePair[]): DuplicationSimilarity {
  if (pairs.length === 0) return { threshold, average: 1, minimum: 1 };
  const scores = pairs.map((pair) => pair.similarity);
  const sum = scores.reduce((total, score) => total + score, 0);
  return {
    threshold,
    average: roundSimilarity(sum / scores.length),
    minimum: Math.min(...scores),
  };
}

/** Turn a group of duplicate candidates into a family with a stable id and similarity summary. */
export function buildFamily(mode: DuplicationMode, threshold: number, group: DuplicationCandidate[]): DuplicationFamily {
  const members = [...group]
    .sort(compareCandidate)
    .map((member) => ({
      file: member.file,
      symbol: member.symbol,
      loc: member.loc,
      tokenCount: member.tokenCount,
      hash: member.hash,
    }));
  const seed = `${mode}:${members.map(memberKey).join("|")}:${members.map((member) => member.hash).join("|")}`;
  const tokenCount = Math.min(...members.map((member) => member.tokenCount));

  return {
    id: `dup-${mode}-${hashString(seed)}`,
    mode,
    memberCount: members.length,
    tokenCount,
    similarity: summarizeSimilarity(threshold, pairwiseSimilarities(group)),
    members,
    evidence: `${members.length} function-like symbols share at least ${tokenCount} normalized tokens`,
  };
}

export function compareFamily(left: DuplicationFamily, right: DuplicationFamily): number {
  const leftFirst = left.members[0];
  const rightFirst = right.members[0];
  const byFile = leftFirst.file.localeCompare(rightFirst.file);
  if (byFile !== 0) return byFile;
  if (leftFirst.loc !== rightFirst.loc) return leftFirst.loc - rightFirst.loc;
  return left.id.localeCompare(right.id);
}

/** The token-level detail behind one family id, or a not-found record when no family matches. */
export function traceFamily(
  id: string,
  mode: DuplicationMode,
  threshold: number,
  family: DuplicationFamily | undefined,
  candidatesByKey: Map<string, DuplicationCandidate>,
): DuplicationTrace {
  if (!family) {
    return {
      id,
      found: false,
      mode,
      threshold,
      members: [],
      pairwise: [],
      reason: "No duplicate family matched the current mode, minTokens, and skipLocal filters.",
    };
  }

  const candidates = family.members
    .map((member) => candidatesByKey.get(memberKey(member)))
    .filter((candidate): candidate is DuplicationCandidate => candidate !== undefined);

  return {
    id,
    found: true,
    mode,
    threshold,
    members: candidates.map((candidate) => ({
      file: candidate.file,
      symbol: candidate.symbol,
      tokens: candidate.tokens.slice(0, TRACE_TOKEN_LIMIT),
      truncated: candidate.tokens.length > TRACE_TOKEN_LIMIT,
    })),
    pairwise: pairwiseSimilarities(candidates),
  };
}
