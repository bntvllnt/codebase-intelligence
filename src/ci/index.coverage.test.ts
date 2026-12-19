import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildRepoGraph } from "../../tests/helpers/analyze-project.js";
import { createTempRepo, removeTempRepos, type TempRepo } from "../../tests/helpers/temp-repo.js";
import { ALL_RULES } from "../rules/registry.js";
import type { CodebaseGraph } from "../types/index.js";
import { runCi, type CiOptions } from "./index.js";

const ERROR_CONFIG = {
  rules: Object.fromEntries(ALL_RULES.map((rule) => [rule.id, rule.id === "no-comments" ? "error" : "off"])),
};

let repo: TempRepo;
let graph: CodebaseGraph;

beforeAll(() => {
  repo = createTempRepo(
    {
      "package.json": JSON.stringify({ name: "ci-errors" }),
      "src/a.ts": "export const a = 1;\n// note in a\n",
      "src/b.ts": "export const b = 1;\n// note in b\n",
    },
    { config: ERROR_CONFIG },
  );
  repo.write("src/c.ts", "export const c = 1;\n// note in c\n");
  repo.commit("add c");
  graph = buildRepoGraph(repo.dir);
});

afterAll(() => {
  removeTempRepos();
});

function allFindings(options: CiOptions = {}): ReturnType<typeof runCi> {
  return runCi(graph, repo.dir, { base: "HEAD~1", newOnly: false, ...options });
}

describe("runCi with a baseline that leaves error findings", () => {
  function baselineOfOne(name: string): string {
    const [first] = allFindings().check.findings;
    repo.write(name, JSON.stringify([first.fingerprint]));
    return name;
  }

  it("counts the remaining errors and fails when failing on errors", () => {
    const result = allFindings({ failOn: "error", baseline: baselineOfOne("baseline-error.json") });

    expect(result.baseline.ignoredFindings).toBe(1);
    expect(result.check.summary).toMatchObject({ error: 2, warn: 0, rules: { "no-comments": 2 } });
    expect(result.check.verdict).toBe("fail");
    expect(result.verdict).toBe("fail");
    expect(result.exitCode).toBe(1);
  });

  it("fails on the remaining findings when failing on warnings", () => {
    const result = allFindings({ failOn: "warn", baseline: baselineOfOne("baseline-warn.json") });

    expect(result.check.verdict).toBe("fail");
    expect(result.exitCode).toBe(1);
  });

  it("only warns about the remaining findings when never failing", () => {
    const result = allFindings({ failOn: "never", baseline: baselineOfOne("baseline-never.json") });

    expect(result.check.summary.error).toBe(2);
    expect(result.check.verdict).toBe("warn");
    expect(result.gates[0]).toMatchObject({ name: "check", verdict: "warn" });
    expect(result.verdict).toBe("pass");
    expect(result.exitCode).toBe(0);
  });
});

describe("runCi with a baseline of an unexpected shape", () => {
  it("ignores a findings entry that is not a list", () => {
    repo.write("baseline-findings-text.json", JSON.stringify({ findings: "none" }));

    const result = allFindings({ baseline: "baseline-findings-text.json" });

    expect(result.baseline).toEqual({ path: "baseline-findings-text.json", ignoredFindings: 0 });
    expect(result.check.findings).toHaveLength(3);
  });

  it("ignores a fingerprints entry that is not a list", () => {
    repo.write("baseline-fingerprints-text.json", JSON.stringify({ fingerprints: "none" }));

    const result = allFindings({ baseline: "baseline-fingerprints-text.json" });

    expect(result.baseline).toEqual({ path: "baseline-fingerprints-text.json", ignoredFindings: 0 });
    expect(result.check.findings).toHaveLength(3);
  });
});
