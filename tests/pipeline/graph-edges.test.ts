import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildGraph, type BuiltGraph } from "../../src/graph/index.js";
import { parseCodebase } from "../../src/parser/index.js";
import type { GraphEdge } from "../../src/types/index.js";
import { removeProject, writeProject } from "../helpers/temp-project.js";

function edgeBetween(built: BuiltGraph, source: string, target: string): GraphEdge {
  const found = built.edges.find((edge) => edge.source === source && edge.target === target);
  if (!found) throw new Error(`no edge ${source} -> ${target}`);
  return found;
}

describe("several imports between the same two files", () => {
  let root: string;
  let built: BuiltGraph;

  beforeAll(() => {
    root = writeProject({
      "b.ts": "export type A = 1;\nexport type B = 2;\nexport const v = 3;\n",
      "types-only.ts": "import type { A } from \"./b\";\nimport type { B } from \"./b\";\nexport type Both = [A, B];\n",
      "mixed.ts": "import type { A } from \"./b\";\nimport { v } from \"./b\";\nexport const m: [A, number] = [1, v];\n",
      "effects.ts": "import \"./b\";\nimport \"./b\";\nexport const e = 1;\n",
    });
    built = buildGraph(parseCodebase(root));
  });
  afterAll(() => {
    removeProject(root);
  });

  it("merges them into one edge that stays type-only when every import is type-only", () => {
    expect(edgeBetween(built, "types-only.ts", "b.ts")).toEqual({
      source: "types-only.ts",
      target: "b.ts",
      symbols: ["A", "B"],
      isTypeOnly: true,
      weight: 2,
    });
  });

  it("stops being type-only once a value import joins a type import", () => {
    expect(edgeBetween(built, "mixed.ts", "b.ts")).toMatchObject({ symbols: ["A", "v"], isTypeOnly: false, weight: 2 });
  });

  it("weights side-effect-only imports as one and keeps the graph attributes in step with the edge list", () => {
    expect(edgeBetween(built, "effects.ts", "b.ts")).toMatchObject({ symbols: [], isTypeOnly: false, weight: 1 });
    expect(built.graph.getEdgeAttribute("effects.ts", "b.ts", "weight")).toBe(1);
    expect(built.graph.getEdgeAttribute("types-only.ts", "b.ts", "isTypeOnly")).toBe(true);
    expect(built.graph.getEdgeAttribute("mixed.ts", "b.ts", "symbols")).toEqual(["A", "v"]);
  });
});
