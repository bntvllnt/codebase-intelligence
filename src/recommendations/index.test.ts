import { describe, expect, it } from "vitest";
import { getFixturePipeline } from "../../tests/helpers/pipeline.js";
import { computeArchitectureRecommendations, formatArchitectureRecommendationsText } from "./index.js";

describe("computeArchitectureRecommendations", () => {
  const { codebaseGraph } = getFixturePipeline();
  const result = computeArchitectureRecommendations(codebaseGraph);

  it("derives one recommendation per force finding, highest score first", () => {
    const { forceAnalysis } = codebaseGraph;
    const expected =
      forceAnalysis.extractionCandidates.length
      + Math.min(forceAnalysis.tensionFiles.length, 20)
      + Math.min(forceAnalysis.seamCandidates.length, 20)
      + Math.min(forceAnalysis.localityRisks.length, 20);

    expect(result.recommendations).toHaveLength(expected);
    expect(expected).toBeGreaterThan(0);
    const scores = result.recommendations.map((item) => item.score);
    expect(scores).toEqual([...scores].sort((left, right) => right - left));
  });

  it("gives every recommendation a stable id, an effort matching its score and a runnable context pack", () => {
    for (const item of result.recommendations) {
      expect(item.id).toMatch(new RegExp(`^arch:${item.kind}:[a-z0-9-]+$`));
      const expectedEffort = item.score >= 70 ? "large" : item.score >= 35 ? "medium" : "small";
      expect(item.effort).toBe(expectedEffort);
      expect(item.evidence.length).toBeGreaterThan(0);
      expect(item.contextPack.commands.every((command) => command.startsWith("codebase-intelligence "))).toBe(true);
      expect(item.contextPack.files.length).toBeLessThanOrEqual(8);
      expect(item.contextPack.symbols.length).toBeLessThanOrEqual(12);
    }
    expect(new Set(result.recommendations.map((item) => item.id)).size).toBe(result.recommendations.length);
  });

  it("points tension and locality recommendations at the exact file", () => {
    const tension = result.recommendations.find((item) => item.kind === "reduce-tension");
    expect(tension?.affectedFiles).toHaveLength(1);
    expect(tension?.title).toBe(`Reduce mixed ownership in ${tension?.affectedFiles[0] ?? ""}`);
    expect(tension?.contextPack.files).toEqual(tension?.affectedFiles);

    const locality = result.recommendations.find((item) => item.kind === "improve-locality");
    if (locality) {
      expect(locality.title).toBe(`Improve locality around ${locality.affectedFiles[0]}`);
    }
  });

  it("is deterministic and summarises the top recommendation", () => {
    expect(computeArchitectureRecommendations(codebaseGraph)).toEqual(result);
    expect(result.summary).toBe(
      `${String(result.recommendations.length)} architecture recommendation(s); top ${result.recommendations[0].id}.`,
    );
  });
});

describe("formatArchitectureRecommendationsText", () => {
  it("lists at most ten recommendations with effort, score, title and files", () => {
    const result = computeArchitectureRecommendations(getFixturePipeline().codebaseGraph);
    const lines = formatArchitectureRecommendationsText(result).split("\n");

    expect(lines.slice(0, 3)).toEqual(["Architecture Recommendations", result.summary, ""]);
    const shown = Math.min(10, result.recommendations.length);
    expect(lines).toHaveLength(3 + shown * 2);
    const first = result.recommendations[0];
    expect(lines[3]).toBe(`${first.id} ${first.effort} score=${first.score.toFixed(2)} — ${first.title}`);
    expect(lines[4]).toBe(`  files: ${first.affectedFiles.slice(0, 5).join(", ")}`);
  });

  it("reports an empty result", () => {
    const text = formatArchitectureRecommendationsText({ recommendations: [], summary: "0 architecture recommendation(s); top none." });

    expect(text).toBe("Architecture Recommendations\n0 architecture recommendation(s); top none.\n");
  });
});
