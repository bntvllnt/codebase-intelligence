import { afterEach, describe, expect, it, vi } from "vitest";
import { computeSymbolContext } from "../../src/core/call-graph.js";
import { computeDependents } from "../../src/core/dependents.js";
import { computeFileContext } from "../../src/core/file-context.js";
import { computeHotspots } from "../../src/core/hotspots.js";
import { computeOpportunities } from "../../src/core/opportunities.js";
import { computeOverview } from "../../src/core/overview.js";
import { computeModuleStructure } from "../../src/core/structure.js";
import { impactAnalysis, renameSymbol } from "../../src/impact/index.js";
import { createSearchIndex, getSuggestions, search } from "../../src/search/index.js";
import { removeTempRepos } from "../helpers/temp-repo.js";
import {
  bridgeProject,
  cycleProject,
  extractionProject,
  fanInProject,
  halfCohesiveProject,
  legacyIndexGraph,
  lookalikeProject,
  packageProject,
  projectGraph,
  renameProject,
  silentProject,
  singleModuleSeamGraph,
  tinyProject,
  wideLibraryProject,
} from "./coverage-projects.js";

afterEach(removeTempRepos);

describe("overview", () => {
  it("rates a module with no internal links as high coupling", () => {
    const { graph } = projectGraph(bridgeProject());

    const overview = computeOverview(graph);

    const rows = new Map(overview.modules.map((module) => [module.path, module.avgCoupling]));
    expect(rows.get("ent/")).toBe("HIGH");
    expect(rows.get("engine/")).toBe("LOW");
  });

  it("rates a module whose imports are half internal as medium coupling", () => {
    const { graph } = projectGraph(halfCohesiveProject());

    const rows = new Map(computeOverview(graph).modules.map((module) => [module.path, [module.avgCoupling, module.cohesion]]));

    expect(rows.get("mixed/")).toEqual(["MEDIUM", 0.5]);
  });
});

describe("module structure", () => {
  it("grades a long import cycle HIGH and a short one LOW", () => {
    const long = computeModuleStructure(projectGraph(cycleProject(4)).graph);
    const short = computeModuleStructure(projectGraph(cycleProject(2)).graph);

    expect(long.circularDeps.map((cycle) => cycle.severity)).toEqual(["HIGH"]);
    expect(short.circularDeps.map((cycle) => cycle.severity)).toEqual(["LOW"]);
  });
});

describe("dependents", () => {
  it("rates a file that more than twenty files import as HIGH risk", () => {
    const { graph } = projectGraph(fanInProject(21));

    const result = computeDependents(graph, "hub.ts");

    if ("error" in result) throw new Error(result.error);
    expect(result.riskLevel).toBe("HIGH");
    expect(result.totalAffected).toBe(21);
    expect(result.directDependents).toHaveLength(21);
    expect(result.transitiveDependents).toEqual([]);
  });

  it("rates a file with six importers MEDIUM and one with two LOW", () => {
    const medium = computeDependents(projectGraph(fanInProject(6)).graph, "hub.ts");
    const low = computeDependents(projectGraph(fanInProject(2)).graph, "hub.ts");

    if ("error" in medium || "error" in low) throw new Error("expected both files to be found");
    expect([medium.riskLevel, low.riskLevel]).toEqual(["MEDIUM", "LOW"]);
  });

  it("reports the path each transitive dependent is reached through", () => {
    const { graph } = projectGraph(cycleProject(4));

    const result = computeDependents(graph, "ring/f0.ts", 3);

    if ("error" in result) throw new Error(result.error);
    expect(result.transitiveDependents.map((entry) => [entry.path, entry.depth, entry.throughPath])).toEqual([
      ["ring/f2.ts", 2, ["ring/f0.ts", "ring/f3.ts"]],
      ["ring/f1.ts", 3, ["ring/f0.ts", "ring/f3.ts", "ring/f2.ts"]],
    ]);
  });
});

describe("hotspots", () => {
  it("explains why a bridge file ranks on betweenness", () => {
    const { graph } = projectGraph(bridgeProject());

    const result = computeHotspots(graph, "betweenness", 50);

    const reasons = new Map(result.hotspots.map((entry) => [entry.path, entry.reason]));
    expect(reasons.get("mid/hub.ts")).toBe("bridge between clusters");
    expect(reasons.get("engine/core.ts")).toBe("on many shortest paths");
  });
});

describe("an index written before cognitive complexity was recorded", () => {
  it("scores cognitive complexity from cyclomatic complexity", () => {
    const fresh = projectGraph(packageProject()).graph;
    const legacy = legacyIndexGraph(packageProject());

    const freshScores = computeHotspots(fresh, "cognitive_complexity", 50).hotspots;
    const legacyScores = computeHotspots(legacy, "cognitive_complexity", 50).hotspots;
    const cyclomatic = computeHotspots(legacy, "complexity", 50).hotspots;

    expect(freshScores.length).toBeGreaterThan(0);
    expect(legacyScores.map((entry) => [entry.path, entry.score])).toEqual(
      cyclomatic.map((entry) => [entry.path, entry.score]),
    );
    expect([...legacy.fileMetrics.values()].every((metrics) => metrics.cognitiveComplexity === undefined)).toBe(true);
  });

  it("reports cognitive complexity in file context as the cyclomatic value", () => {
    const legacy = legacyIndexGraph(packageProject());

    const context = computeFileContext(legacy, "hub/shared.ts");

    if ("error" in context) throw new Error(context.error);
    expect(context.metrics.cognitiveComplexity).toBe(context.metrics.cyclomaticComplexity);
  });
});

describe("file context suggestions", () => {
  const { graph } = projectGraph(lookalikeProject());

  it("suggests files whose path contains the query", () => {
    const result = computeFileContext(graph, "models/user");

    expect(result).toEqual({ error: "File not found in graph: models/user", suggestions: expect.any(Array) });
    if (!("suggestions" in result)) throw new Error("expected suggestions");
    expect(result.suggestions[0]).toBe("src/models/user.ts");
  });

  it("suggests files that share the basename", () => {
    const result = computeFileContext(graph, "elsewhere/user.ts");

    if (!("suggestions" in result)) throw new Error("expected suggestions");
    expect([...result.suggestions].sort()).toEqual(["src/legacy/user.ts", "src/models/user.ts"]);
  });

  it("falls back to the first files when nothing resembles the query", () => {
    const result = computeFileContext(graph, "zzz/qqq.ts");

    if (!("suggestions" in result)) throw new Error("expected suggestions");
    expect(result.suggestions).toHaveLength(3);
  });
});

describe("opportunities", () => {
  it("reports that nothing stands out in a project without findings", () => {
    const { graph } = projectGraph(silentProject());

    const result = computeOpportunities(graph);

    expect(result.totalOpportunities).toBe(0);
    expect(result.opportunities).toEqual([]);
    expect(result.summary).toBe("No high-signal opportunities found.");
  });

  it("lists every opportunity of a small project, best first", () => {
    const { graph } = projectGraph(tinyProject());

    const result = computeOpportunities(graph);

    expect(result.opportunities.map((entry) => [entry.kind, entry.target])).toEqual([["reduce-api-surface", "src/a.ts"]]);
    expect(result.summary).toContain("1 ranked opportunities.");
  });

  it("returns exactly the requested number of opportunities for every limit, best first", () => {
    const { graph } = projectGraph(packageProject());
    const everything = computeOpportunities(graph, 100);
    const total = everything.opportunities.length;

    expect(total).toBeGreaterThan(6);
    expect(everything.totalOpportunities).toBe(total);
    for (let limit = 1; limit <= total + 1; limit++) {
      const result = computeOpportunities(graph, limit);
      const scores = result.opportunities.map((entry) => entry.score);
      expect(result.opportunities).toHaveLength(Math.min(limit, total));
      expect(scores).toEqual([...scores].sort((left, right) => right - left));
    }
  });

  it("takes opportunities beyond two per target only after the other targets", () => {
    const { graph } = projectGraph(packageProject());

    const everything = computeOpportunities(graph, 100).opportunities;
    const perTarget = new Map<string, number>();
    for (const entry of everything) perTarget.set(entry.target, (perTarget.get(entry.target) ?? 0) + 1);

    expect(perTarget.get("hub/other.ts")).toBe(3);
    expect(perTarget.get("big/untested.ts")).toBe(3);
  });

  it("separates convention entry points from ordinary unused exports", () => {
    const { graph } = projectGraph(packageProject());

    const byKey = new Map(
      computeOpportunities(graph, 100).opportunities.map((entry) => [`${entry.kind}:${entry.target}`, entry]),
    );

    expect(byKey.get("reduce-api-surface:index.ts")).toMatchObject({
      title: "Audit public API surface",
      confidence: "low",
      why: "Exports look unused internally, but package consumers may rely on this public entrypoint.",
    });
    expect(byKey.get("reduce-api-surface:index.ts")?.evidence.some((line) => line.startsWith("packageEntrypointReason="))).toBe(true);
    expect(byKey.get("reduce-api-surface:index.ts")?.suggestedCommands[1]).toContain("Review package.json");
    expect(byKey.get("reduce-api-surface:app/page.tsx")).toMatchObject({
      title: "Audit public API surface",
      why: "Exports look unused by imports, but framework entrypoints may be consumed by convention.",
    });
    expect(byKey.get("reduce-api-surface:hub/other.ts")).toMatchObject({
      title: "Review unused exports",
      confidence: "medium",
      why: "Unused exports increase API surface and rename/refactor cost.",
    });
  });

  it("is more confident about files that have tests", () => {
    const { graph } = projectGraph(packageProject());

    const byKey = new Map(
      computeOpportunities(graph, 100).opportunities.map((entry) => [`${entry.kind}:${entry.target}`, entry]),
    );

    expect(byKey.get("split-file:big/engine.ts")?.confidence).toBe("high");
    expect(byKey.get("split-file:big/untested.ts")?.confidence).toBe("medium");
    expect(byKey.get("stabilize-hotspot:hub/shared.ts")?.confidence).toBe("high");
    expect(byKey.get("stabilize-hotspot:hub/other.ts")?.confidence).toBe("medium");
  });

  it("flags a bridge file as a stabilize-hotspot and a move-file candidate", () => {
    const { graph } = projectGraph(bridgeProject());

    const entries = computeOpportunities(graph, 100).opportunities;

    const stabilize = entries.find((entry) => entry.kind === "stabilize-hotspot" && entry.target === "mid/hub.ts");
    expect(stabilize?.evidence).toContain("isBridge=true");
    expect(entries.some((entry) => entry.kind === "move-file")).toBe(true);
    expect(entries.some((entry) => entry.kind === "extract-seam")).toBe(true);
  });

  it("keeps the seam of a module over its extraction when the seam scores higher", () => {
    const { graph } = projectGraph(wideLibraryProject());

    const seams = computeOpportunities(graph, 100).opportunities.filter(
      (entry) => entry.kind === "extract-seam" && entry.target === "lib/",
    );

    expect(seams.map((entry) => [entry.title, entry.score])).toEqual([["Extract module boundary seam", 72]]);
  });

  it("is only medium confident about a seam that a single module uses", () => {
    const seamsOf = (graph: Parameters<typeof computeOpportunities>[0]): string[] =>
      computeOpportunities(graph, 100).opportunities
        .filter((entry) => entry.title.endsWith("boundary seam"))
        .map((entry) => entry.confidence);

    const fresh = seamsOf(projectGraph(bridgeProject()).graph);
    const rewritten = seamsOf(singleModuleSeamGraph(bridgeProject()));

    expect(fresh.length).toBeGreaterThan(0);
    expect(fresh.every((confidence) => confidence === "high")).toBe(true);
    expect(rewritten).toHaveLength(fresh.length);
    expect(rewritten.every((confidence) => confidence === "medium")).toBe(true);
  });

  it("ranks self-contained modules for extraction by how widely they are used", () => {
    const { graph } = projectGraph(extractionProject());

    const extractions = computeOpportunities(graph, 100).opportunities.filter(
      (entry) => entry.title === "Extract high-escape-velocity module",
    );

    expect(extractions.map((entry) => [entry.target, entry.confidence])).toEqual([
      ["lib-a/", "high"],
      ["lib-b/", "medium"],
    ]);
  });
});

describe("symbol context", () => {
  it("finds a symbol by name with its callers and callees", () => {
    const { graph } = projectGraph(renameProject());

    const target = computeSymbolContext(graph, "target");
    const helper = computeSymbolContext(graph, "helper");

    if ("error" in target || "error" in helper) throw new Error("expected the symbols to be found");
    expect(target.file).toBe("src/lib.ts");
    expect(target.callers.map((caller) => caller.symbol).sort()).toEqual(["go", "go2", "helper"]);
    expect(helper.callees.map((callee) => callee.symbol)).toEqual(["target"]);
  });

  it("reports a symbol that does not exist", () => {
    const { graph } = projectGraph(renameProject());

    expect(computeSymbolContext(graph, "ghost")).toEqual({ error: "Symbol not found: ghost" });
  });
});

describe("rename", () => {
  it("lists the definition, each calling file once, and a file that only imports the symbol", () => {
    const { graph } = projectGraph(renameProject());

    const result = renameSymbol(graph, "target", "goal", true);

    expect(result.totalReferences).toBe(3);
    expect(result.references).toEqual([
      { file: "src/lib.ts", symbol: "target", confidence: "type-resolved" },
      { file: "src/caller.ts", symbol: "target", confidence: expect.any(String) },
      { file: "src/user.ts", symbol: "target", confidence: "text-inferred" },
    ]);
  });
});

describe("impact", () => {
  it("names the file each affected caller lives in", () => {
    const { graph } = projectGraph(renameProject());

    const result = impactAnalysis(graph, "target");

    expect(result.levels).toHaveLength(1);
    expect(result.levels[0].risk).toBe("WILL BREAK");
    expect(result.levels[0].affected.map((entry) => [entry.file, entry.symbol]).sort()).toEqual([
      ["src/caller.ts", "go"],
      ["src/caller.ts", "go2"],
      ["src/lib.ts", "helper"],
    ]);
  });
});

describe("search", () => {
  const { graph } = projectGraph(renameProject());
  const index = createSearchIndex(graph);

  it("returns nothing for a query that has no searchable words", () => {
    expect(search(index, "  ../__--  ")).toEqual([]);
    expect(getSuggestions(index, "...")).toEqual([]);
  });

  it("finds symbols that have no declared return type", () => {
    const results = search(index, "shape");

    expect(results.map((entry) => entry.file)).toContain("src/lib.ts");
  });

  it("indexes a function without a return type when the project is parsed without a type checker", () => {
    vi.stubEnv("CBI_FULL_PROGRAM_FILE_LIMIT", "1");
    try {
      const { graph: untyped } = projectGraph({
        "src/blank.ts": "export function blank(a) { return a; }\n",
        "src/plain.ts": "export const plain = 1;\n",
      });
      const blank = untyped.symbolNodes.find((node) => node.name === "blank");

      expect(blank?.typeFacts?.returnType).toBeUndefined();
      expect(search(createSearchIndex(untyped), "blank").map((entry) => entry.file)).toEqual(["src/blank.ts"]);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
