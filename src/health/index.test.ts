import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { analyzeProject } from "../../tests/helpers/analyze-project.js";
import { createTempRepo, removeTempRepos, type TempRepo } from "../../tests/helpers/temp-repo.js";
import type { CodebaseGraph } from "../types/index.js";
import { computeHealth, type HealthFileResult } from "./index.js";
import { computeCrapScore } from "./scoring.js";

function branchy(): string {
  const branches = Array.from({ length: 10 }, (_, index) => `  if (n === ${String(index)}) { return ${String(index)}; }`);
  return `export function pick(n: number): number {\n${branches.join("\n")}\n  return -1;\n}\n`;
}

function project(): { repo: TempRepo; graph: CodebaseGraph } {
  const repo = createTempRepo(
    {
      "src/core.ts": branchy(),
      "src/util.ts": "export function double(n: number): number { return n * 2; }\n",
      "src/util.test.ts": 'import { double } from "./util.js";\nexport const check = double(2);\n',
    },
    { git: false },
  );
  return { repo, graph: analyzeProject(repo.dir) };
}

function writeCoverage(repo: TempRepo, report: unknown): void {
  const file = path.join(repo.dir, "coverage", "coverage-final.json");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof report === "string" ? report : JSON.stringify(report));
}

function fileResult(files: HealthFileResult[], name: string): HealthFileResult {
  const found = files.find((item) => item.file === name);
  if (!found) throw new Error(`missing health file ${name}`);
  return found;
}

afterEach(() => {
  removeTempRepos();
});

describe("computeHealth with static test matching", () => {
  it("scores source files only and derives coverage from sibling tests", () => {
    const { repo, graph } = project();

    const result = computeHealth(graph, {}, { rootDir: repo.dir });

    expect(result.files.map((item) => item.file).sort()).toEqual(["src/core.ts", "src/util.ts"]);
    expect(result.coverage).toEqual({ source: "static-tests", coveredFiles: 1, totalFiles: 2, warning: undefined });
    const core = fileResult(result.files, "src/core.ts");
    const util = fileResult(result.files, "src/util.ts");
    expect(core).toMatchObject({ coverage: 0, coverageSource: "static-tests" });
    expect(core.evidence).toContain("hasTests=false");
    expect(util).toMatchObject({ coverage: 100, coverageSource: "static-tests" });
    expect(util.evidence).not.toContain("hasTests=false");
    expect(core.crapScore).toBe(computeCrapScore(core.metrics.complexity, 0));
    expect(util.crapScore).toBe(util.metrics.complexity);
  });

  it("ranks the complex, untested file as the top risk and suggests commands for it", () => {
    const { repo, graph } = project();

    const result = computeHealth(graph, {}, { rootDir: repo.dir });

    expect(result.files[0].file).toBe("src/core.ts");
    expect(result.hotspots.map((item) => item.file)).toEqual(["src/core.ts", "src/util.ts"]);
    expect(result.actions[0].command).toBe("codebase-intelligence file . src/core.ts");
    expect(result.actions[0].reason).toMatch(/^risk=\d+\.\d{2}, maintainability=\d+\.\d{2}, crap=\d+\.\d{2}$/);
    expect(result.summary).toBe(
      `Health ${result.score.toFixed(2)}/70 ${result.verdict}; top risk src/core.ts (${result.files[0].riskScore.toFixed(2)}).`,
    );
  });

  it("passes or fails against the requested minimum score", () => {
    const { repo, graph } = project();

    const lenient = computeHealth(graph, { minScore: 0 }, { rootDir: repo.dir });
    const strict = computeHealth(graph, { minScore: 100 }, { rootDir: repo.dir });

    expect(lenient).toMatchObject({ minScore: 0, verdict: "pass" });
    expect(strict).toMatchObject({ minScore: 100, verdict: "fail", score: lenient.score });
    expect(strict.summary).toContain("/100 fail;");
  });

  it("works without a root directory and reports an empty project as healthy", () => {
    const repo = createTempRepo({ "src/only.test.ts": "export const check = 1;\n" }, { git: false });

    const result = computeHealth(analyzeProject(repo.dir));

    expect(result.files).toEqual([]);
    expect(result.score).toBe(100);
    expect(result.verdict).toBe("pass");
    expect(result.summary).toBe("Health 100.00/70 pass; no source files found.");
    expect(result.actions).toEqual([]);
  });
});

describe("computeHealth with an Istanbul report", () => {
  it("uses per-file statement coverage and improves the score over static matching", () => {
    const { repo, graph } = project();
    const baseline = computeHealth(graph, {}, { rootDir: repo.dir });
    writeCoverage(repo, {
      [path.join(repo.dir, "src", "core.ts")]: { s: { "0": 1, "1": 0, "2": 0, "3": 0 } },
      "src/util.ts": { s: { "0": 1 } },
    });

    const result = computeHealth(graph, {}, { rootDir: repo.dir });

    const core = fileResult(result.files, "src/core.ts");
    expect(core).toMatchObject({ coverage: 25, coverageSource: "istanbul" });
    expect(core.crapScore).toBe(computeCrapScore(core.metrics.complexity, 0.25));
    expect(fileResult(result.files, "src/util.ts")).toMatchObject({ coverage: 100, coverageSource: "istanbul" });
    expect(result.coverage).toEqual({ source: "istanbul", coveredFiles: 2, totalFiles: 2, warning: undefined });
    expect(result.components.coverage).toBe(62.5);
    expect(result.score).toBeGreaterThan(baseline.score);
  });

  it("falls back to static matching for files missing from the report", () => {
    const { repo, graph } = project();
    writeCoverage(repo, { "src/core.ts": { s: { "0": 1, "1": 1 } } });

    const result = computeHealth(graph, {}, { rootDir: repo.dir });

    expect(fileResult(result.files, "src/core.ts")).toMatchObject({ coverage: 100, coverageSource: "istanbul" });
    expect(fileResult(result.files, "src/util.ts")).toMatchObject({ coverage: 100, coverageSource: "static-tests" });
  });

  it("surfaces a malformed report as a warning and keeps scoring statically", () => {
    const { repo, graph } = project();
    writeCoverage(repo, "{ not json");

    const result = computeHealth(graph, {}, { rootDir: repo.dir });

    expect(result.coverage.source).toBe("static-tests");
    expect(result.coverage.warning).toMatch(/^coverage\/coverage-final\.json could not be read/);
    expect(fileResult(result.files, "src/core.ts").coverageSource).toBe("static-tests");
  });
});
