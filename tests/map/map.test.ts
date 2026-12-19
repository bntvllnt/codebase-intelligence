import { describe, expect, it } from "vitest";
import { findFocus } from "../../src/map/focus.js";
import { computeCodebaseMap } from "../../src/map/index.js";
import type { CodebaseMapNode, CodebaseMapResult } from "../../src/map/index.js";
import { getFixturePipeline } from "../helpers/pipeline.js";

const graph = getFixturePipeline().codebaseGraph;

function ids(result: CodebaseMapResult, kind?: CodebaseMapNode["kind"]): string[] {
  return result.nodes.filter((node) => !kind || node.kind === kind).map((node) => node.id);
}

function edgeKinds(result: CodebaseMapResult): string[] {
  return [...new Set(result.edges.map((edge) => edge.kind))].sort();
}

describe("computeCodebaseMap: overview", () => {
  it("falls back to the top-ranked non-test files when nothing is focused", () => {
    const result = computeCodebaseMap(graph);

    expect(result.overview).toMatchObject({ depth: 1, contextBudget: 1200 });
    expect(result.overview.focus).toBeUndefined();
    expect(result.overview.scope).toBeUndefined();
    expect(result.focus?.kind).toBe("file");
    expect(result.summary).toMatch(/^Map for file /);
    expect(ids(result, "file")).toHaveLength(8);
    expect(result.nodes.some((node) => node.kind === "symbol")).toBe(true);
    expect(edgeKinds(result)).toEqual(["calls", "contains", "imports", "tests"]);
  });

  it("treats blank focus and scope as absent", () => {
    expect(computeCodebaseMap(graph, { focus: "", scope: "  " })).toEqual(computeCodebaseMap(graph));
  });

  it("treats an unknown focus without a scope as an overview", () => {
    const result = computeCodebaseMap(graph, { focus: "does-not-exist" });
    expect(result.overview.focus).toBe("does-not-exist");
    expect(ids(result)).toEqual(ids(computeCodebaseMap(graph)));
  });

  it("is deterministic", () => {
    expect(computeCodebaseMap(graph, { focus: "handleGetUser", depth: 2 })).toEqual(
      computeCodebaseMap(graph, { focus: "handleGetUser", depth: 2 }),
    );
  });
});

describe("computeCodebaseMap: symbol focus", () => {
  it("focuses a symbol by name and pulls in its callers and callees", () => {
    const result = computeCodebaseMap(graph, { focus: "handleGetUser" });

    expect(result.focus).toMatchObject({
      id: "symbol:api/routes.ts::handleGetUser",
      kind: "symbol",
      label: "handleGetUser",
      file: "api/routes.ts",
      type: "function",
    });
    expect(result.nodes[0].id).toBe("file:api/routes.ts");
    expect(ids(result)).toContain("symbol:utils/logger.ts::log");
    expect(result.summary).toMatch(/^Map for symbol handleGetUser: \d+ nodes, \d+ edges, \d+\/1200 context tokens\.$/);
  });

  it("stops at the focus symbol with depth 0", () => {
    const result = computeCodebaseMap(graph, { focus: "handleGetUser", depth: 0 });

    expect(ids(result)).toEqual(["file:api/routes.ts", "symbol:api/routes.ts::handleGetUser"]);
    expect(edgeKinds(result)).toEqual(["contains"]);
    expect(result.overview.depth).toBe(0);
  });

  it("grows the neighbourhood with depth", () => {
    const sizes = [0, 1, 2].map((depth) => computeCodebaseMap(graph, { focus: "handleGetUser", depth }).nodes.length);
    expect(sizes[0]).toBeLessThan(sizes[1]);
    expect(sizes[1]).toBeLessThan(sizes[2]);
  });

  it("resolves a symbol by file::name even with a src/ prefix, and ranks the focus first", () => {
    const byId = computeCodebaseMap(graph, { focus: "src/api/routes.ts::handleGetUser" });
    expect(byId.focus?.id).toBe("symbol:api/routes.ts::handleGetUser");
    expect(byId.nodes.find((node) => node.id === byId.focus?.id)?.score).toBeGreaterThan(9000);
  });

  it("includes the test file that covers an included implementation file", () => {
    const result = computeCodebaseMap(graph, { focus: "handleGetUser" });
    const testEdge = result.edges.find((edge) => edge.kind === "tests");

    expect(testEdge).toBeDefined();
    expect(ids(result, "test")).toHaveLength(1);
    expect(result.evidence.some((entry) => entry.kind === "test")).toBe(true);
  });
});

describe("computeCodebaseMap: file focus", () => {
  it("focuses an exact file and includes its importers and imports", () => {
    const result = computeCodebaseMap(graph, { focus: "users/user-service.ts" });

    expect(result.focus).toMatchObject({ id: "file:users/user-service.ts", kind: "file" });
    expect(result.nodes[0].id).toBe("file:users/user-service.ts");
    expect(ids(result, "file")).toEqual(expect.arrayContaining(["file:users/user-types.ts", "file:users/user-repository.ts"]));
    expect(edgeKinds(result)).toEqual(["calls", "contains", "imports", "tests"]);
    expect(ids(result, "test")).toEqual(["file:users/user-service.spec.ts"]);
  });

  it.each(["src/users/user-service.ts", "user-service.ts", "users\\user-service.ts"])(
    "resolves %s to the same file",
    (focus) => {
      expect(computeCodebaseMap(graph, { focus }).focus?.id).toBe("file:users/user-service.ts");
    },
  );

  it("follows imports further with a larger depth", () => {
    const shallow = computeCodebaseMap(graph, { focus: "users/user-service.ts", depth: 1 });
    const deep = computeCodebaseMap(graph, { focus: "users/user-service.ts", depth: 2 });
    expect(deep.nodes.length).toBeGreaterThan(shallow.nodes.length);
  });

  it("includes only the focus file when depth is 0", () => {
    const result = computeCodebaseMap(graph, { focus: "users/user-service.ts", depth: 0 });
    expect(ids(result, "file")).toEqual(["file:users/user-service.ts"]);
  });

  it("maps a test file as a test node", () => {
    const result = computeCodebaseMap(graph, { focus: "users/user-service.spec.ts" });
    expect(result.focus).toMatchObject({ id: "file:users/user-service.spec.ts", kind: "test" });
  });
});

describe("computeCodebaseMap: scope", () => {
  it("includes every file under the scope and nothing outside it", () => {
    const result = computeCodebaseMap(graph, { scope: "users" });

    expect(result.focus).toMatchObject({ id: "scope:users/", kind: "scope", score: 8000 });
    expect(result.overview.scope).toBe("users");
    expect(ids(result, "file")).toEqual(
      expect.arrayContaining([
        "file:users/index.ts",
        "file:users/user-repository.ts",
        "file:users/user-service.ts",
        "file:users/user-types.ts",
      ]),
    );
    expect(ids(result, "file").every((id) => id.startsWith("file:users/"))).toBe(true);
    expect(result.summary).toMatch(/^Map for scope users\//);
  });

  it("normalizes trailing slashes and a src/ prefix", () => {
    const expected = computeCodebaseMap(graph, { scope: "users" }).nodes;
    expect(computeCodebaseMap(graph, { scope: "users//" }).nodes).toEqual(expected);
    expect(computeCodebaseMap(graph, { scope: "src/users" }).nodes).toEqual(expected);
  });

  it("returns only the scope node when nothing matches", () => {
    const result = computeCodebaseMap(graph, { scope: "nonexistent" });

    expect(ids(result)).toEqual(["scope:nonexistent/"]);
    expect(result.edges).toEqual([]);
    expect(result.contextPack.tokenEstimate).toBe(0);
  });

  it("uses the scope when the focus matches nothing, but a matching focus wins over the scope", () => {
    expect(computeCodebaseMap(graph, { focus: "does-not-exist", scope: "users" }).focus?.id).toBe("scope:users/");
    expect(computeCodebaseMap(graph, { focus: "handleGetUser", scope: "users" }).focus?.id).toBe(
      "symbol:api/routes.ts::handleGetUser",
    );
  });
});

describe("computeCodebaseMap: context pack", () => {
  it("keeps the estimate within the budget and reports the budget it was given", () => {
    const small = computeCodebaseMap(graph, { focus: "handleGetUser", contextBudget: 100 });
    const large = computeCodebaseMap(graph, { focus: "handleGetUser", contextBudget: 100_000 });

    expect(small.contextPack.tokenBudget).toBe(100);
    expect(small.contextPack.tokenEstimate).toBeLessThanOrEqual(100);
    expect(large.contextPack.tokenBudget).toBe(100_000);
    expect(large.contextPack.tokenEstimate).toBeGreaterThan(small.contextPack.tokenEstimate);
    expect(large.contextPack.tokenEstimate).toBeLessThan(100_000);
  });

  it("only cites evidence that exists in the result", () => {
    const result = computeCodebaseMap(graph, { focus: "users/user-service.ts" });
    const known = new Set(result.evidence.map((entry) => entry.id));

    expect(result.contextPack.evidenceIds.length).toBeGreaterThan(0);
    expect(result.contextPack.evidenceIds.every((id) => known.has(id))).toBe(true);
    expect(result.nodes.every((node) => node.evidenceIds.every((id) => known.has(id)))).toBe(true);
    expect(result.edges.every((edge) => edge.evidenceIds.every((id) => known.has(id)))).toBe(true);
  });

  it("reports totals that match the arrays", () => {
    const result = computeCodebaseMap(graph, { focus: "handleGetUser", depth: 2 });
    expect(result.overview).toMatchObject({
      totalNodes: result.nodes.length,
      totalEdges: result.edges.length,
      totalEvidence: result.evidence.length,
    });
  });
});

describe("findFocus", () => {
  it("prefers a symbol over a file and a file over the scope", () => {
    expect(findFocus(graph, "handleGetUser", "users")?.kind).toBe("symbol");
    expect(findFocus(graph, "users/user-service.ts", "users")?.kind).toBe("file");
    expect(findFocus(graph, "nope", "users")).toEqual({ kind: "scope", scope: "users/" });
    expect(findFocus(graph, "nope", undefined)).toBeUndefined();
    expect(findFocus(graph, undefined, undefined)).toBeUndefined();
    expect(findFocus(graph, "", "")).toBeUndefined();
  });

  it("normalizes a scope that is only slashes to the whole project", () => {
    expect(findFocus(graph, undefined, "/")).toEqual({ kind: "scope", scope: "" });
  });
});
