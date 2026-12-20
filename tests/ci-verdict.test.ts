import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { analyzeGraph } from "../src/analyzer/index.js";
import { runCi, type CiOptions } from "../src/ci/index.js";
import { buildGraph } from "../src/graph/index.js";
import { parseCodebase } from "../src/parser/index.js";
import type { CodebaseGraph } from "../src/types/index.js";

const FILES: Record<string, string> = {
  "tsconfig.json": JSON.stringify({ compilerOptions: { target: "ES2022", module: "Node16", moduleResolution: "Node16" } }),
  "src/a.ts": 'import { b } from "./b.js";\n// one\nexport function a(flag: boolean): number {\n  // two\n  if (flag) { return b(); }\n  return 1;\n}\n',
  "src/b.ts": "export function b(): number {\n  // three\n  return 2;\n}\n// four\n",
  "src/c.ts": "export const c = 3;\n// five\n",
};

const CONFIG = {
  rules: {
    "no-circular-deps": "off",
    "no-dead-exports": "off",
    "no-dead-files": "off",
    "no-unused-deps": "off",
    "no-duplication": "off",
    "no-boundary-violations": "off",
    "max-cyclomatic-complexity": "off",
    "no-divergent-paths": "off",
    "no-secrets": "off",
    "no-comments": "warn",
  },
};

function git(dir: string, args: string[]): void {
  execFileSync("git", ["-c", "core.hooksPath=/dev/null", ...args], { cwd: dir, stdio: "ignore" });
}

describe("ci overall verdict is derived from its gates", () => {
  let dir = "";
  let graph: CodebaseGraph;
  let findingCount = 0;

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "ci-verdict-"));
    for (const [rel, content] of Object.entries(FILES)) {
      const full = path.join(dir, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, content);
    }
    fs.writeFileSync(path.join(dir, "codebase-intelligence.json"), JSON.stringify(CONFIG));
    git(dir, ["init"]);
    git(dir, ["config", "user.email", "test@example.com"]);
    git(dir, ["config", "user.name", "Test User"]);
    git(dir, ["add", "."]);
    git(dir, ["commit", "-m", "base"]);
    const parsed = parseCodebase(dir);
    graph = analyzeGraph(buildGraph(parsed), parsed);
    findingCount = runCi(graph, dir, { newOnly: false }).check.summary.warn;
  });

  afterAll(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("has enough findings for the threshold matrix to mean something", () => {
    expect(findingCount).toBeGreaterThanOrEqual(4);
  });

  it("is PASS exactly when no gate is FAIL, for every option combination including non-finite numbers", () => {
    const failOns: CiOptions["failOn"][] = [undefined, "error", "warn", "never"];
    const maxNews = [undefined, 0, 1, findingCount - 1, findingCount, 1000, Number.NaN, -1];
    const minScores = [undefined, 0, 50, 100, Number.NaN];
    let combinations = 0;
    let failing = 0;
    for (const failOn of failOns) {
      for (const maxNew of maxNews) {
        for (const minScore of minScores) {
          const result = runCi(graph, dir, { newOnly: false, failOn, maxNew, minScore });
          const anyGateFailed = result.gates.some((gate) => gate.verdict === "fail");
          const label = JSON.stringify({ failOn, maxNew: String(maxNew), minScore: String(minScore) });
          expect(result.verdict, label).toBe(anyGateFailed ? "fail" : "pass");
          expect(result.exitCode, label).toBe(anyGateFailed ? 1 : 0);
          combinations += 1;
          if (anyGateFailed) failing += 1;
        }
      }
    }
    expect(combinations).toBe(failOns.length * maxNews.length * minScores.length);
    expect(failing).toBeGreaterThan(0);
    expect(failing).toBeLessThan(combinations);
  });

  it("fails the max-new gate, and therefore the verdict, when the limit is not a number", () => {
    const result = runCi(graph, dir, { newOnly: false, maxNew: Number.NaN });
    expect(result.gates.find((gate) => gate.name === "max-new")?.verdict).toBe("fail");
    expect(result.verdict).toBe("fail");
    expect(result.exitCode).toBe(1);
  });

  it("applies max-new as an inclusive limit", () => {
    expect(runCi(graph, dir, { newOnly: false, maxNew: findingCount - 1 }).verdict).toBe("fail");
    expect(runCi(graph, dir, { newOnly: false, maxNew: findingCount }).verdict).toBe("pass");
  });
});
