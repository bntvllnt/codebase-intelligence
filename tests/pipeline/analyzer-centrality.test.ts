import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { computeBetweenness, computePageRank, scoreOf } from "../../src/analyzer/centrality.js";
import { buildGraph, type BuiltGraph } from "../../src/graph/index.js";
import { parseCodebase } from "../../src/parser/index.js";
import { removeProject, writeProject } from "../helpers/temp-project.js";

describe("centrality scores on a dependency chain", () => {
  let root: string;
  let built: BuiltGraph;

  beforeAll(() => {
    root = writeProject({
      "a.ts": "import { b } from \"./b\";\nexport const a = b;\n",
      "b.ts": "import { c } from \"./c\";\nexport const b = c;\n",
      "c.ts": "export const c = 1;\n",
    });
    built = buildGraph(parseCodebase(root));
  });
  afterAll(() => {
    removeProject(root);
  });

  it("ranks the file everything depends on highest and spreads a full unit of rank across the graph", () => {
    const ranks = computePageRank(built.graph);
    expect([...ranks.keys()].sort()).toEqual(["a.ts", "b.ts", "c.ts"]);
    expect(scoreOf(ranks, "c.ts")).toBeGreaterThan(scoreOf(ranks, "b.ts"));
    expect(scoreOf(ranks, "b.ts")).toBeGreaterThan(scoreOf(ranks, "a.ts"));
    expect([...ranks.values()].reduce((sum, rank) => sum + rank, 0)).toBeCloseTo(1, 5);
  });

  it("gives only the file in the middle of the chain a betweenness score", () => {
    const betweenness = computeBetweenness(built.graph);
    expect(scoreOf(betweenness, "a.ts")).toBe(0);
    expect(scoreOf(betweenness, "c.ts")).toBe(0);
    expect(scoreOf(betweenness, "b.ts")).toBeGreaterThan(0);
  });

  it("falls back to an even rank when an edge weight makes PageRank diverge", () => {
    const zeroWeighted = buildGraph(parseCodebase(root));
    zeroWeighted.graph.setEdgeAttribute("a.ts", "b.ts", "weight", 0);
    const ranks = computePageRank(zeroWeighted.graph);
    expect([...ranks.entries()].sort(([left], [right]) => left.localeCompare(right))).toEqual([
      ["a.ts", 1 / 3],
      ["b.ts", 1 / 3],
      ["c.ts", 1 / 3],
    ]);
  });

  it("scores a node the algorithm did not score as 0", () => {
    expect(scoreOf(new Map([["a.ts", 0.4]]), "a.ts")).toBe(0.4);
    expect(scoreOf(new Map([["a.ts", 0.4]]), "unknown.ts")).toBe(0);
  });
});

describe("centrality scores on an empty graph", () => {
  it("returns no scores because there is nothing to rank", () => {
    const empty = buildGraph([]);
    expect(computePageRank(empty.graph).size).toBe(0);
    expect(computeBetweenness(empty.graph).size).toBe(0);
    expect(computeBetweenness(empty.callGraph).size).toBe(0);
  });
});
