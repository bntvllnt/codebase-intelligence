import { afterEach, describe, expect, it } from "vitest";
import { buildRepoGraph } from "../../tests/helpers/analyze-project.js";
import { createTempRepo, removeTempRepos } from "../../tests/helpers/temp-repo.js";
import { asOlderCache, fileMetricsOf, withoutFileNode } from "../../tests/support/cache-shapes.js";
import { computeHealth, type HealthFileResult } from "./index.js";

function branchy(): string {
  const branches = Array.from({ length: 10 }, (_, index) => `  if (n === ${String(index)}) { return ${String(index)}; }`);
  return `export function pick(n: number): number {\n${branches.join("\n")}\n  return -1;\n}\n`;
}

function project(): { dir: string; graph: ReturnType<typeof buildRepoGraph> } {
  const repo = createTempRepo(
    {
      "src/core.ts": branchy(),
      "src/util.ts": "export function double(n: number): number { return n * 2; }\n",
    },
    { git: false },
  );
  return { dir: repo.dir, graph: buildRepoGraph(repo.dir) };
}

function fileResult(files: HealthFileResult[], name: string): HealthFileResult {
  const found = files.find((item) => item.file === name);
  if (!found) throw new Error(`missing health file ${name}`);
  return found;
}

afterEach(() => {
  removeTempRepos();
});

describe("computeHealth with a cache from an older version", () => {
  it("reports the cyclomatic complexity as the cognitive complexity when the cache has none", () => {
    const { dir, graph } = project();
    const complexity = fileMetricsOf(graph, "src/core.ts").cyclomaticComplexity;

    const result = computeHealth(asOlderCache(graph), {}, { rootDir: dir });

    const core = fileResult(result.files, "src/core.ts");
    expect(core.metrics.cognitiveComplexity).toBe(complexity);
    expect(core.metrics.complexity).toBe(complexity);
    expect(core.evidence).toContain(`cognitiveComplexity=${complexity.toFixed(1)}`);
  });
});

describe("computeHealth with a damaged cache", () => {
  it("scores a file whose node is missing as zero lines of code instead of failing", () => {
    const { dir, graph } = project();

    const result = computeHealth(withoutFileNode(graph, "src/core.ts"), {}, { rootDir: dir });

    const core = fileResult(result.files, "src/core.ts");
    expect(core.loc).toBe(0);
    expect(core.evidence).toContain("loc=0");
    expect(fileResult(result.files, "src/util.ts").loc).toBeGreaterThan(0);
  });
});
