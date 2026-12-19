import type { CodebaseGraph, DuplicationMode, SymbolDuplicationFacts } from "../types/index.js";
import { sequenceSimilarity, tokenCountCanReachThreshold } from "./similarity.js";
import type { DuplicationCandidate } from "./types.js";

export function memberKey(member: { file: string; symbol: string }): string {
  return `${member.file}::${member.symbol}`;
}

export function compareCandidate(left: DuplicationCandidate, right: DuplicationCandidate): number {
  const byFile = left.file.localeCompare(right.file);
  if (byFile !== 0) return byFile;
  if (left.loc !== right.loc) return left.loc - right.loc;
  return left.symbol.localeCompare(right.symbol);
}

function symbolDuplication(
  duplication: SymbolDuplicationFacts | undefined,
  mode: DuplicationMode,
): { tokenCount: number; tokens: string[]; hash: string } | undefined {
  if (!duplication) return undefined;
  return {
    tokenCount: duplication.tokenCount,
    tokens: duplication.tokens[mode],
    hash: duplication.hashes[mode],
  };
}

/** Function symbols with at least `minTokens` normalized tokens, in a stable order. */
export function collectCandidates(graph: CodebaseGraph, mode: DuplicationMode, minTokens: number): DuplicationCandidate[] {
  return graph.symbolNodes
    .flatMap((symbol): DuplicationCandidate[] => {
      if (symbol.type !== "function") return [];
      const duplication = symbolDuplication(symbol.duplication, mode);
      if (!duplication || duplication.tokenCount < minTokens) return [];
      return [{
        key: memberKey({ file: symbol.file, symbol: symbol.name }),
        file: symbol.file,
        symbol: symbol.name,
        loc: symbol.loc,
        tokenCount: duplication.tokenCount,
        tokens: duplication.tokens,
        hash: duplication.hash,
      }];
    })
    .sort(compareCandidate);
}

/** Candidates that share an identical hash (strict and mild modes). */
export function exactGroups(candidates: DuplicationCandidate[]): DuplicationCandidate[][] {
  const byHash = new Map<string, DuplicationCandidate[]>();
  for (const candidate of candidates) {
    const existing = byHash.get(candidate.hash);
    if (existing) existing.push(candidate);
    else byHash.set(candidate.hash, [candidate]);
  }
  return [...byHash.values()].filter((group) => group.length > 1);
}

/** Candidates whose token sequences are all pairwise at least `threshold` similar (weak mode). */
export function weakGroups(candidates: DuplicationCandidate[], threshold: number): DuplicationCandidate[][] {
  const groups: DuplicationCandidate[][] = [];
  const assigned = new Set<string>();

  for (const candidate of candidates) {
    if (assigned.has(candidate.key)) continue;
    const group = [candidate];

    for (const other of candidates) {
      if (candidate.key === other.key || assigned.has(other.key)) continue;
      const similarToAll = group.every((member) =>
        tokenCountCanReachThreshold(member, other, threshold)
        && sequenceSimilarity(member.tokens, other.tokens) >= threshold,
      );
      if (similarToAll) group.push(other);
    }

    if (group.length > 1) {
      for (const member of group) assigned.add(member.key);
      groups.push(group);
    }
  }

  return groups;
}

export function isCrossFileGroup(group: DuplicationCandidate[]): boolean {
  return new Set(group.map((candidate) => candidate.file)).size > 1;
}
