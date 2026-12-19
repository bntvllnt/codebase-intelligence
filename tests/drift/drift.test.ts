import { describe, expect, it } from "vitest";
import { computeContentDrift } from "../../src/drift/index.js";
import type { ContentDriftFinding } from "../../src/drift/index.js";
import { getFixturePipeline } from "../helpers/pipeline.js";

const graph = getFixturePipeline().codebaseGraph;
const all = computeContentDrift(graph);

function haystack(finding: ContentDriftFinding): string {
  return [
    finding.file,
    finding.scope,
    finding.title,
    ...finding.declaredIntent.exports,
    ...finding.actualBehavior.calls,
    ...finding.actualBehavior.types,
  ].join(" ").toLowerCase();
}

describe("computeContentDrift", () => {
  it("is report-only and lists findings by score, then kind, then file", () => {
    expect(all).toMatchObject({
      mode: "report-only",
      baseline: { status: "not-configured", requiredForGate: true },
      minScore: 35,
      totalFindings: all.findings.length,
    });
    expect(all.totalFindings).toBeGreaterThan(0);
    expect(all.summary).toBe(
      `${all.totalFindings} content drift findings at or above score 35. Report-only until a baseline is configured.`,
    );

    const keys = all.findings.map((finding) => [finding.score, finding.kind, finding.file] as const);
    const sorted = [...keys].sort((left, right) => right[0] - left[0] || left[1].localeCompare(right[1]) || left[2].localeCompare(right[2]));
    expect(keys).toEqual(sorted);
  });

  it("explains each finding with evidence that exists in the result", () => {
    const known = new Set(all.evidence.map((item) => item.id));
    for (const finding of all.findings) {
      expect(finding.evidenceIds.length).toBeGreaterThan(0);
      expect(finding.evidenceIds.every((id) => known.has(id))).toBe(true);
      expect(finding.actions.length).toBeGreaterThan(0);
      expect(finding.score).toBeLessThanOrEqual(100);
    }
    expect(all.evidence.map((item) => item.id)).toEqual([...all.evidence.map((item) => item.id)].sort());
  });

  it("filters by focus text across file, scope, title, exports and calls, ignoring case", () => {
    const [first] = all.findings;
    const byFile = computeContentDrift(graph, { focus: first.file.toUpperCase() });
    expect(byFile.focus).toBe(first.file.toUpperCase());
    expect(byFile.totalFindings).toBeGreaterThan(0);
    expect(byFile.totalFindings).toBeLessThan(all.totalFindings);
    expect(byFile.findings.every((finding) => haystack(finding).includes(first.file.toLowerCase()))).toBe(true);

    const byExport = computeContentDrift(graph, { focus: "UserService" });
    expect(byExport.findings.some((finding) => finding.declaredIntent.exports.includes("UserService"))).toBe(true);

    const byCall = computeContentDrift(graph, { focus: "createUser" });
    expect(byCall.findings.some((finding) => finding.actualBehavior.calls.includes("createUser"))).toBe(true);

    const byTitle = computeContentDrift(graph, { focus: "mixes multiple responsibilities" });
    expect(byTitle.findings.length).toBeGreaterThan(0);
    expect(byTitle.findings.every((finding) => finding.title.includes("mixes multiple responsibilities"))).toBe(true);
  });

  it("reports nothing for a focus that matches no finding", () => {
    const none = computeContentDrift(graph, { focus: "no-such-thing-zzz" });
    expect(none.totalFindings).toBe(0);
    expect(none.findings).toEqual([]);
    expect(none.evidence).toEqual([]);
    expect(none.summary).toBe("No content drift findings at or above score 35.");
  });

  it("filters by scope folder however the folder is spelled", () => {
    const scoped = computeContentDrift(graph, { scope: "api" });
    expect(scoped.scope).toBe("api");
    expect(scoped.totalFindings).toBeGreaterThan(0);
    expect(scoped.totalFindings).toBeLessThan(all.totalFindings);
    expect(scoped.findings.every((finding) => finding.file.startsWith("api/"))).toBe(true);

    for (const spelling of ["api/", "api//", "api\\", "./api", "/api"]) {
      expect(computeContentDrift(graph, { scope: spelling }).findings, spelling).toEqual(scoped.findings);
    }
  });

  it("matches a scope only from the project root, not inside a nested folder", () => {
    expect(computeContentDrift(graph, { scope: "src\\api" }).totalFindings).toBe(0);
  });

  it("treats a scope made only of slashes as no scope", () => {
    expect(computeContentDrift(graph, { scope: "///" }).totalFindings).toBe(all.totalFindings);
  });

  it("combines focus and scope", () => {
    const both = computeContentDrift(graph, { scope: "api", focus: "middleware" });
    expect(both.findings.length).toBeGreaterThan(0);
    expect(both.findings.every((finding) => finding.file.startsWith("api/") && haystack(finding).includes("middleware"))).toBe(true);
  });

  it("applies the minimum score", () => {
    expect(computeContentDrift(graph, { minScore: 0 }).totalFindings).toBeGreaterThanOrEqual(all.totalFindings);
    const none = computeContentDrift(graph, { minScore: 101 });
    expect(none.totalFindings).toBe(0);
    expect(none.summary).toBe("No content drift findings at or above score 101.");
    const strict = computeContentDrift(graph, { minScore: 80 });
    expect(strict.findings.every((finding) => finding.score >= 80)).toBe(true);
    expect(strict.totalFindings).toBeLessThan(all.totalFindings);
  });
});
