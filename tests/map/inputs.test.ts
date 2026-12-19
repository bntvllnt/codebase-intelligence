import { afterEach, describe, expect, it } from "vitest";
import { computeCodebaseMap } from "../../src/map/index.js";
import type { CodebaseMapNode, CodebaseMapResult } from "../../src/map/index.js";
import { FOCUS_FILE_BONUS, FOCUS_SYMBOL_BONUS } from "../../src/map/state.js";
import type { CallConfidence, CallEdge } from "../../src/types/index.js";
import { getFixturePipeline } from "../helpers/pipeline.js";
import { analyzeProject } from "../helpers/analyze-project.js";
import { cleanupTempDirs, createProject } from "../helpers/check-project.js";

afterEach(cleanupTempDirs);

function ids(result: CodebaseMapResult, kind: CodebaseMapNode["kind"]): string[] {
  return result.nodes.filter((node) => node.kind === kind).map((node) => node.id);
}

function withConfidence(edge: CallEdge, confidence: CallConfidence): CallEdge {
  return { ...edge, confidence };
}

function nodeOf(result: CodebaseMapResult, id: string): CodebaseMapNode {
  const node = result.nodes.find((candidate) => candidate.id === id);
  if (!node) throw new Error(`no node ${id}`);
  return node;
}

describe("computeCodebaseMap scopes", () => {
  it("treats a scope of only slashes as the whole project", () => {
    const graph = getFixturePipeline().codebaseGraph;

    const result = computeCodebaseMap(graph, { scope: "///" });

    expect(result.focus?.kind).toBe("scope");
    expect(ids(result, "file").length + ids(result, "test").length).toBe(graph.fileMetrics.size);
  });
});

describe("computeCodebaseMap import edges", () => {
  it("labels a side-effect import with no named symbols as a plain import", () => {
    const dir = createProject({
      "src/only.ts": 'import "./side.js";\nexport const x = 1;\n',
      "src/side.ts": "export const registry: string[] = [];\n",
    });

    const result = computeCodebaseMap(analyzeProject(dir), { focus: "src/only.ts" });

    expect(result.edges.filter((edge) => edge.kind === "imports").map((edge) => [edge.from, edge.to, edge.label])).toEqual([
      ["file:src/only.ts", "file:src/side.ts", "imports"],
    ]);
  });
});

describe("computeCodebaseMap on a project without implementation files", () => {
  function testOnlyGraph(): ReturnType<typeof analyzeProject> {
    return analyzeProject(createProject({ "src/only.test.ts": "export const a = 1;\n" }));
  }

  it("has nothing to show as an overview", () => {
    const result = computeCodebaseMap(testOnlyGraph());

    expect(result.focus).toBeUndefined();
    expect(result.summary).toBe("Map for overview: 0 nodes, 0 edges, 0/1200 context tokens.");
  });

  it("packs a test that covers nothing under a generic reason when it is the focus", () => {
    const result = computeCodebaseMap(testOnlyGraph(), { focus: "src/only.test.ts" });

    expect(result.focus?.kind).toBe("test");
    expect(result.contextPack.tests).toEqual([
      expect.objectContaining({ path: "src/only.test.ts", covers: "", reason: "test file near focus", rank: 1 }),
    ]);
  });
});

describe("computeCodebaseMap ordering", () => {
  it("orders same-named symbols of equal rank by their id", () => {
    const dir = createProject({
      "helper.ts": "export function helper(): number { return 1; }\n",
      "dir/helper.ts": "export function helper(): number { return 1; }\n",
    });

    const result = computeCodebaseMap(analyzeProject(dir));

    expect(ids(result, "symbol")).toEqual(["symbol:dir/helper.ts::helper", "symbol:helper.ts::helper"]);
  });
});

describe("computeCodebaseMap on a graph that lost data", () => {
  const dir = createProject({
    "src/callee.ts": "export function callee(): number { return 1; }\n",
    "src/caller.ts": 'import { callee } from "./callee.js";\nexport function caller(): number { return callee(); }\n',
  });
  const graph = analyzeProject(dir);

  it("skips a call edge whose target symbol is no longer in the graph", () => {
    const stale = { ...graph, symbolNodes: graph.symbolNodes.filter((symbol) => symbol.name !== "callee") };

    const result = computeCodebaseMap(stale, { focus: "caller" });

    expect(ids(result, "symbol")).toEqual(["symbol:src/caller.ts::caller"]);
    expect(result.edges.filter((edge) => edge.kind === "calls")).toEqual([]);
    expect(computeCodebaseMap(graph, { focus: "caller" }).edges.some((edge) => edge.kind === "calls")).toBe(true);
  });

  it("keeps both call edges when one call was seen at two confidence levels, ordered by label", () => {
    const [seen] = graph.callEdges;
    const both = { ...graph, callEdges: [withConfidence(seen, "type-resolved"), withConfidence(seen, "text-inferred")] };

    const result = computeCodebaseMap(both, { focus: "caller" });

    expect(result.edges.filter((edge) => edge.kind === "calls").map((edge) => edge.label)).toEqual(["text-inferred", "type-resolved"]);
  });

  it("ranks a focused symbol and its file by size alone when no metrics were computed", () => {
    const stale = { ...graph, fileMetrics: new Map(), symbolMetrics: new Map() };
    const caller = graph.symbolNodes.find((symbol) => symbol.name === "caller");
    if (!caller) throw new Error("fixture symbol missing");

    const result = computeCodebaseMap(stale, { focus: "caller" });

    expect(nodeOf(result, "symbol:src/caller.ts::caller").score).toBe(FOCUS_SYMBOL_BONUS + caller.loc);
    expect(nodeOf(result, "file:src/caller.ts").score).toBe(FOCUS_FILE_BONUS);
  });

  it("estimates a file at twenty lines when the graph has no file node for it", () => {
    const stale = { ...graph, nodes: [] };

    const result = computeCodebaseMap(stale, { focus: "src/caller.ts" });

    expect(result.contextPack.rankedFiles[0]).toMatchObject({ path: "src/caller.ts", tokenEstimate: 90 });
  });
});
