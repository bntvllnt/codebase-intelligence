import type { DuplicationMode } from "../types/index.js";

/** A function-like symbol that is long enough to compare, with the tokens for the active mode. */
export interface DuplicationCandidate {
  key: string;
  file: string;
  symbol: string;
  loc: number;
  tokenCount: number;
  tokens: string[];
  hash: string;
}

export interface DuplicationOptions {
  mode?: DuplicationMode;
  minTokens?: number;
  skipLocal?: boolean;
  trace?: string;
}

export interface DuplicationMember {
  file: string;
  symbol: string;
  loc: number;
  tokenCount: number;
  hash: string;
}

export interface DuplicationSimilarity {
  threshold: number;
  average: number;
  minimum: number;
}

export interface DuplicationFamily {
  id: string;
  mode: DuplicationMode;
  memberCount: number;
  tokenCount: number;
  similarity: DuplicationSimilarity;
  members: DuplicationMember[];
  evidence: string;
}

export interface DuplicationTraceMember {
  file: string;
  symbol: string;
  tokens: string[];
  truncated: boolean;
}

export interface DuplicationTracePair {
  left: string;
  right: string;
  similarity: number;
}

export interface DuplicationTrace {
  id: string;
  found: boolean;
  mode: DuplicationMode;
  threshold: number;
  members: DuplicationTraceMember[];
  pairwise: DuplicationTracePair[];
  reason?: string;
}

export interface DuplicationResult {
  mode: DuplicationMode;
  minTokens: number;
  skipLocal: boolean;
  threshold: number;
  totalCandidates: number;
  totalFamilies: number;
  families: DuplicationFamily[];
  trace?: DuplicationTrace;
}
