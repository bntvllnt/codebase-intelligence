import { describe, expect, it } from "vitest";
import { collectCandidates } from "../../src/duplication/candidates.js";
import { buildFamily } from "../../src/duplication/families.js";
import { sequenceSimilarity } from "../../src/duplication/similarity.js";
import { getFixturePipeline } from "../helpers/pipeline.js";

const graph = getFixturePipeline().codebaseGraph;

describe("sequenceSimilarity", () => {
  it("is zero when either side has no tokens", () => {
    expect(sequenceSimilarity([], ["a"])).toBe(0);
    expect(sequenceSimilarity(["a"], [])).toBe(0);
    expect(sequenceSimilarity([], [])).toBe(0);
  });

  it("is one for identical lists and the common-subsequence share otherwise", () => {
    expect(sequenceSimilarity(["a", "b", "c"], ["a", "b", "c"])).toBe(1);
    expect(sequenceSimilarity(["a", "b", "c", "d"], ["a", "x", "c", "d"])).toBe(0.75);
    expect(sequenceSimilarity(["a", "b"], ["x", "y"])).toBe(0);
  });
});

describe("buildFamily", () => {
  it("treats a lone candidate as perfectly similar to itself", () => {
    const [candidate] = collectCandidates(graph, "mild", 1);

    const family = buildFamily("mild", 1, [candidate]);

    expect(family.memberCount).toBe(1);
    expect(family.similarity).toEqual({ threshold: 1, average: 1, minimum: 1 });
    expect(family.members).toEqual([
      { file: candidate.file, symbol: candidate.symbol, loc: candidate.loc, tokenCount: candidate.tokenCount, hash: candidate.hash },
    ]);
  });

  it("gives the same id however the group is ordered", () => {
    const [first, second] = collectCandidates(graph, "mild", 1);

    expect(buildFamily("mild", 1, [second, first]).id).toBe(buildFamily("mild", 1, [first, second]).id);
  });
});
