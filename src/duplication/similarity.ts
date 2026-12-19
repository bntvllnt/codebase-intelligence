import type { DuplicationCandidate, DuplicationTracePair } from "./types.js";

export function roundSimilarity(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/** Longest-common-subsequence ratio of two token lists, 0 to 1. */
export function sequenceSimilarity(left: string[], right: string[]): number {
  if (left.length === 0 || right.length === 0) return 0;
  if (left.length === right.length && left.every((token, index) => token === right[index])) return 1;

  const previous = new Array<number>(right.length + 1).fill(0);
  const current = new Array<number>(right.length + 1).fill(0);

  for (let leftIndex = 1; leftIndex <= left.length; leftIndex += 1) {
    for (let rightIndex = 1; rightIndex <= right.length; rightIndex += 1) {
      current[rightIndex] = left[leftIndex - 1] === right[rightIndex - 1]
        ? previous[rightIndex - 1] + 1
        : Math.max(previous[rightIndex], current[rightIndex - 1]);
    }
    for (let rightIndex = 0; rightIndex <= right.length; rightIndex += 1) {
      previous[rightIndex] = current[rightIndex];
      current[rightIndex] = 0;
    }
  }

  return previous[right.length] / Math.max(left.length, right.length);
}

/** Cheap pre-check: lists of very different length can never reach the similarity threshold. */
export function tokenCountCanReachThreshold(
  left: DuplicationCandidate,
  right: DuplicationCandidate,
  threshold: number,
): boolean {
  return Math.min(left.tokens.length, right.tokens.length) / Math.max(left.tokens.length, right.tokens.length) >= threshold;
}

export function pairwiseSimilarities(group: DuplicationCandidate[]): DuplicationTracePair[] {
  const pairs: DuplicationTracePair[] = [];
  for (let leftIndex = 0; leftIndex < group.length; leftIndex += 1) {
    for (let rightIndex = leftIndex + 1; rightIndex < group.length; rightIndex += 1) {
      const left = group[leftIndex];
      const right = group[rightIndex];
      pairs.push({
        left: left.key,
        right: right.key,
        similarity: roundSimilarity(sequenceSimilarity(left.tokens, right.tokens)),
      });
    }
  }
  return pairs;
}
