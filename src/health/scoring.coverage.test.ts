import { afterEach, describe, expect, it } from "vitest";
import { fileMetricsOf, withoutCognitiveComplexity } from "../../tests/support/cache-shapes.js";
import { buildRepoGraph } from "../../tests/helpers/analyze-project.js";
import { createTempRepo, removeTempRepos } from "../../tests/helpers/temp-repo.js";
import type { FileMetrics } from "../types/index.js";
import { componentHealth, computeMaintainabilityIndex, computeRiskScore } from "./scoring.js";

function branchy(): string {
  const branches = Array.from({ length: 12 }, (_, index) => `  if (n === ${String(index)}) { return ${String(index)}; }`);
  return `export function pick(n: number): number {\n${branches.join("\n")}\n  return -1;\n}\n`;
}

function measuredMetrics(): FileMetrics {
  const repo = createTempRepo({ "src/pick.ts": branchy() }, { git: false });
  return fileMetricsOf(buildRepoGraph(repo.dir), "src/pick.ts");
}

afterEach(() => {
  removeTempRepos();
});

describe("componentHealth", () => {
  it("applies no penalty when the ceiling is not positive", () => {
    expect(componentHealth([40, 60], 0)).toBe(100);
    expect(componentHealth([40, 60], -5)).toBe(100);
  });

  it("scales the penalty by the ceiling when it is positive", () => {
    expect(componentHealth([40, 60], 100)).toBe(50);
  });
});

describe("scores for metrics from an older cache", () => {
  it("treat a missing cognitive complexity as the cyclomatic complexity", () => {
    const measured = measuredMetrics();
    const legacy = withoutCognitiveComplexity(measured);
    const equivalent: FileMetrics = { ...measured, cognitiveComplexity: measured.cyclomaticComplexity };
    const harder: FileMetrics = { ...measured, cognitiveComplexity: measured.cyclomaticComplexity + 20 };
    const inputFor = (metrics: FileMetrics): { loc: number; coverage: number; metrics: FileMetrics } => ({ loc: 60, coverage: 0.5, metrics });

    expect(legacy.cognitiveComplexity).toBeUndefined();
    expect(computeMaintainabilityIndex(inputFor(legacy))).toBe(computeMaintainabilityIndex(inputFor(equivalent)));
    expect(computeRiskScore(inputFor(legacy))).toBe(computeRiskScore(inputFor(equivalent)));
    expect(computeMaintainabilityIndex(inputFor(harder))).toBeLessThan(computeMaintainabilityIndex(inputFor(legacy)));
    expect(computeRiskScore(inputFor(harder))).toBeGreaterThan(computeRiskScore(inputFor(legacy)));
  });
});
