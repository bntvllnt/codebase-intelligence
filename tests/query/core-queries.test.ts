import { describe, expect, it } from "vitest";
import { computeFileContext } from "../../src/core/file-context.js";
import { computeHotspots, HOTSPOT_METRICS } from "../../src/core/hotspots.js";
import { getFixturePipeline } from "../helpers/pipeline.js";

describe("computeHotspots", () => {
  it("ranks every supported metric in descending score order within the limit", () => {
    const { codebaseGraph } = getFixturePipeline();

    for (const metric of HOTSPOT_METRICS) {
      const result = computeHotspots(codebaseGraph, metric, 4);
      const scores = result.hotspots.map((entry) => entry.score);

      expect(result.metric).toBe(metric);
      expect(result.hotspots.length).toBeGreaterThan(0);
      expect(result.hotspots.length).toBeLessThanOrEqual(4);
      expect(scores).toEqual([...scores].sort((a, b) => b - a));
      expect(result.summary).toContain(`Top ${metric} hotspot`);
    }
  });

  it("ranks modules rather than files for escape_velocity", () => {
    const { codebaseGraph } = getFixturePipeline();
    const modulePaths = new Set([...codebaseGraph.moduleMetrics.values()].map((mod) => mod.path));

    const result = computeHotspots(codebaseGraph, "escape_velocity");

    expect(result.hotspots.length).toBeGreaterThan(0);
    expect(result.hotspots.every((entry) => modulePaths.has(entry.path))).toBe(true);
  });

  it("scores every file zero for an unknown metric", () => {
    const { codebaseGraph } = getFixturePipeline();

    const result = computeHotspots(codebaseGraph, "not-a-metric", 3);

    expect(result.hotspots).toHaveLength(3);
    expect(result.hotspots.every((entry) => entry.score === 0 && entry.reason === "")).toBe(true);
  });

  it("reports that nothing was found when the limit is zero", () => {
    const { codebaseGraph } = getFixturePipeline();

    expect(computeHotspots(codebaseGraph, "coupling", 0)).toEqual({
      metric: "coupling",
      hotspots: [],
      summary: "No significant coupling hotspots found.",
    });
  });

  it("skips test files for the coupling, coverage and risk metrics", () => {
    const { codebaseGraph } = getFixturePipeline();
    const testFiles = new Set(
      [...codebaseGraph.fileMetrics.entries()].filter(([, metrics]) => metrics.isTestFile).map(([file]) => file),
    );
    expect(testFiles.size).toBeGreaterThan(0);

    for (const metric of ["coupling", "coverage", "risk"]) {
      const paths = computeHotspots(codebaseGraph, metric, 1000).hotspots.map((entry) => entry.path);
      expect(paths.some((file) => testFiles.has(file))).toBe(false);
    }
    const complexityPaths = computeHotspots(codebaseGraph, "complexity", 1000).hotspots.map((entry) => entry.path);
    expect(complexityPaths.some((file) => testFiles.has(file))).toBe(true);
  });
});

describe("computeFileContext suggestions", () => {
  it("suggests the closest paths for a near miss", () => {
    const { codebaseGraph } = getFixturePipeline();

    const result = computeFileContext(codebaseGraph, "auth/auth-servic.ts");

    expect("error" in result).toBe(true);
    if ("error" in result) {
      expect(result.error).toBe("File not found in graph: auth/auth-servic.ts");
      expect(result.suggestions[0]).toBe("auth/auth-service.ts");
      expect(result.suggestions.length).toBeLessThanOrEqual(3);
    }
  });

  it("falls back to the first known files when nothing resembles the query", () => {
    const { codebaseGraph } = getFixturePipeline();

    const result = computeFileContext(codebaseGraph, "@@@");

    expect("error" in result).toBe(true);
    if ("error" in result) {
      expect(result.suggestions).toHaveLength(3);
      expect(result.suggestions.every((file) => codebaseGraph.fileMetrics.has(file))).toBe(true);
    }
  });
});
