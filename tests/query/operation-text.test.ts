import { afterEach, describe, expect, it } from "vitest";
import { HOTSPOT_METRICS } from "../../src/core/hotspots.js";
import { operations } from "../../src/operations/index.js";
import { parseOperationInput, runOperation } from "../../src/operations/run.js";
import type { Operation } from "../../src/operations/types.js";
import { getFixturePipeline } from "../helpers/pipeline.js";
import { createTempDir, removeTempDirs } from "./git-repo.js";

afterEach(removeTempDirs);

/**
 * Run an operation through the real registry against the fixture graph and
 * return its human-readable text, using whatever payload the run produced.
 */
function render<TInput extends object, TResult>(
  operation: Operation<TInput, TResult>,
  rawInput: unknown,
): string {
  const { codebaseGraph, fixtureSrcPath } = getFixturePipeline();
  const parsed = parseOperationInput(operation, rawInput);
  if (!parsed.ok) throw new Error(parsed.error);

  const result = runOperation(operation, codebaseGraph, parsed.data, { rootDir: fixtureSrcPath });
  if (result.data === undefined) throw new Error(`operation produced no data: ${result.ok ? "" : result.error}`);
  return operation.formatText(result.data, parsed.data);
}

describe("file operations text", () => {
  it("renders the overview", () => {
    const text = render(operations.overview, {});
    expect(text).toContain("Codebase Overview");
    expect(text).toContain("Files:");
    expect(text).toContain("Dependencies:");
  });

  it("renders file context with exports and dependency sections", () => {
    const text = render(operations.fileContext, { filePath: "auth/auth-service.ts" });
    expect(text).toContain("File: auth/auth-service.ts");
    expect(text).toContain("Exports (");
    expect(text).toContain("AuthService");
  });

  it("reports a missing file instead of throwing", () => {
    expect(render(operations.fileContext, { filePath: "nope/missing.ts" })).toBe("File not found in graph: nope/missing.ts");
  });

  it("renders dependents and honours the depth limit", () => {
    const deep = render(operations.dependents, { filePath: "utils/logger.ts" });
    const shallow = render(operations.dependents, { filePath: "utils/logger.ts", depth: 1 });
    expect(deep).toContain("Dependents: utils/logger.ts");
    expect(deep).toContain("Direct dependents (");
    expect(shallow).toContain("Dependents: utils/logger.ts");
    expect(shallow.split("\n").length).toBeLessThan(deep.split("\n").length);
  });

  it("reports dependents of a missing file", () => {
    expect(render(operations.dependents, { filePath: "zzz.ts" })).toBe("File not found in graph: zzz.ts");
  });

  it("renders search results and the empty result", () => {
    expect(render(operations.search, { query: "auth", limit: 5 })).toContain('Search: "auth"');
    expect(render(operations.search, { query: "zzzqqq" })).toBe('No results for "zzzqqq"');
  });
});

describe("symbol operations text", () => {
  it("renders symbol context and the not-found message", () => {
    expect(render(operations.symbolContext, { name: "getUserById" })).toContain("Symbol: getUserById");
    expect(render(operations.symbolContext, { name: "AuthService" })).toContain("Type:       class");
    expect(render(operations.symbolContext, { name: "NoSuchSymbol" })).toBe("Symbol not found: NoSuchSymbol");
  });

  it("renders impact levels and the empty result", () => {
    const text = render(operations.impact, { symbol: "getUserById" });
    expect(text).toContain("Impact Analysis: getUserById");
    expect(text).toContain("Depth 1 — WILL BREAK");
    expect(render(operations.impact, { symbol: "NoSuchSymbol" })).toContain("Total affected: 0");
  });

  it("renders a dry-run rename with references and the no-reference case", () => {
    const dry = render(operations.rename, { oldName: "getUserById", newName: "findUserById" });
    expect(dry).toContain("Rename: getUserById → findUserById (dry run)");
    expect(dry).toContain("References (");

    const applied = render(operations.rename, { oldName: "NoSuch", newName: "Other", dryRun: false });
    expect(applied).toContain("Rename: NoSuch → Other");
    expect(applied).toContain('No references found for "NoSuch"');
    expect(applied).not.toContain("dry run");
  });

  it("renders processes with and without an entry point", () => {
    expect(render(operations.processes, { entryPoint: "main" })).toContain("No processes found.");
    const listed = render(operations.processes, { limit: 3 });
    expect(listed).toContain("Processes (3 of");
    expect(listed).toContain("depth:");
  });
});

describe("structure operations text", () => {
  it("renders module structure and respects depth", () => {
    expect(render(operations.moduleStructure, {})).toContain("Module Structure");
    expect(render(operations.moduleStructure, { depth: 1 })).toContain("Cohesion");
  });

  it("renders groups and clusters", () => {
    expect(render(operations.groups, {})).toContain("Importance");
    expect(render(operations.clusters, { minFiles: 2 })).toContain("cohesion:");
    expect(render(operations.clusters, {})).toContain("Clusters (");
  });

  it("renders forces with default and custom thresholds", () => {
    const text = render(operations.forces, {});
    expect(text).toContain("Force Analysis");
    expect(text).toContain("Module Cohesion:");
    expect(render(operations.forces, { cohesionThreshold: 0.2, tensionThreshold: 0.1, escapeThreshold: 0.1 })).toContain("Force Analysis");
  });

  it("renders boundaries for a preset and the default configuration", () => {
    const preset = render(operations.boundaries, { preset: "layered", list: true });
    expect(preset).toContain("Boundaries: PASS");
    expect(preset).toContain("Preset: layered");
    expect(render(operations.boundaries, {})).toContain("Preset: custom");
  });

  it("renders highways for one operation and for all", () => {
    expect(render(operations.highways, { operation: "create", minRoutes: 2 })).toContain("Operation: create");
    expect(render(operations.highways, { operation: "create", trace: "x" })).toContain("Highways (");
    expect(render(operations.highways, {})).toContain("Routes:");
  });

  it("renders architecture recommendations and the LSP snapshot", () => {
    expect(render(operations.architectureRecommendations, {})).toContain("Architecture Recommendations");
    expect(render(operations.lspSnapshot, {})).toContain("LSP diagnostics snapshot");
  });
});

describe("quality operations text", () => {
  it.each(HOTSPOT_METRICS)("renders hotspots for the %s metric", (metric) => {
    const text = render(operations.hotspots, { metric, limit: 2 });
    expect(text).toContain(`Hotspots: ${metric}`);
    expect(text).toContain("Path");
  });

  it("renders dead exports and the empty module result", () => {
    expect(render(operations.deadExports, { limit: 5 })).toContain("unused exports across");
    expect(render(operations.deadExports, { module: "nothing" })).toContain("No dead exports found.");
  });

  it("renders opportunities with ranked entries", () => {
    const text = render(operations.opportunities, { limit: 5 });
    expect(text).toContain("Opportunities (5 of");
    expect(text).toContain("#1 [");
  });

  it("renders duplicate families per mode and for a missing trace", () => {
    expect(render(operations.duplication, { mode: "mild", minTokens: 30 })).toContain("Duplicate Families: mild");
    expect(render(operations.duplication, { mode: "strict" })).toContain("Duplicate Families: strict");
    expect(render(operations.duplication, { trace: "missing" })).toContain("Duplicate Families:");
  });

  it("renders a duplicate family trace and the skipped local-only note", () => {
    const { codebaseGraph, fixtureSrcPath } = getFixturePipeline();
    const base = runOperation(operations.duplication, codebaseGraph, { mode: "mild", minTokens: 30, skipLocal: false }, { rootDir: fixtureSrcPath });
    const familyId = base.ok ? base.data.families[0]?.id : undefined;
    expect(familyId).toBeDefined();

    const traced = render(operations.duplication, { mode: "mild", minTokens: 30, trace: familyId });
    expect(traced).toContain(`Trace: ${familyId}`);
    expect(traced).toContain("::");

    expect(render(operations.duplication, { mode: "mild", minTokens: 30, skipLocal: true })).toContain("Local-only families: skipped");
  });

  it("renders the health score with and without the score-only form", () => {
    expect(render(operations.health, { minScore: 0, score: true })).toMatch(/^Health Score: [\d.]+ \(pass, min 0\)$/);
    const full = render(operations.health, {});
    expect(full).toContain("Min score: 70");
    expect(full).toContain("Coverage:");
  });

  it("renders content drift for the whole codebase and a scope", () => {
    expect(render(operations.contentDrift, { scope: "users", minScore: 35 })).toContain("Scope: users");
    expect(render(operations.contentDrift, {})).toContain("Mode: report-only");
  });
});

describe("project operations text", () => {
  it("renders the codebase map as text, dot and graphml", () => {
    const text = render(operations.codebaseMap, { focus: "getUserById", depth: 1, contextBudget: 420 });
    expect(text).toContain("Codebase Map");
    expect(text).toContain("Focus: getUserById");

    const dot = render(operations.codebaseMap, { format: "dot" });
    expect(dot.startsWith("digraph CodebaseMap {")).toBe(true);
    expect(dot).toContain("->");

    const graphml = render(operations.codebaseMap, { format: "graphml" });
    expect(graphml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
    expect(graphml).toContain("<edge ");
  });

  it("renders the codebase map for the json format and a scope", () => {
    expect(render(operations.codebaseMap, { format: "json" })).toContain("Codebase Map");
    expect(render(operations.codebaseMap, { scope: "users" })).toContain("Map for scope users/");
  });

  it("renders ownership grouped by each supported key", () => {
    expect(render(operations.ownership, { groupBy: "owner", effort: 1 })).toContain("Ownership grouped by owner");
    expect(render(operations.ownership, { groupBy: "package" })).toContain("Ownership grouped by package");
    expect(render(operations.ownership, { groupBy: "directory" })).toContain("Ownership grouped by directory");
  });

  it("renders workspaces for the default and changed-only views", () => {
    expect(render(operations.workspaces, { base: "HEAD", changedOnly: false })).toContain("0 changed since HEAD");
    expect(render(operations.workspaces, { changedOnly: true })).toContain("Workspaces");
  });

  it("reports changes for a directory that is not a git repository", () => {
    const { codebaseGraph } = getFixturePipeline();
    const parsed = parseOperationInput(operations.changes, { scope: "staged" });
    if (!parsed.ok) throw new Error(parsed.error);

    const notARepo = createTempDir("cbi-no-git-");
    const result = runOperation(operations.changes, codebaseGraph, parsed.data, { rootDir: notARepo });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toBe("Git not available or not in a git repository");
    }
  });
});
