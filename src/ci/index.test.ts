import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildRepoGraph } from "../../tests/helpers/analyze-project.js";
import { createTempRepo, removeTempRepos, type TempRepo } from "../../tests/helpers/temp-repo.js";
import type { ChangesResult } from "../core/changes.js";
import { formatCompact, formatMarkdown, formatResult, formatSummaryLine } from "../rules/format.js";
import { ALL_RULES } from "../rules/registry.js";
import type { CodebaseGraph } from "../types/index.js";
import { formatCiResult, runCi, type CiResult } from "./index.js";

const COMMENT_CONFIG = {
  rules: Object.fromEntries(ALL_RULES.map((rule) => [rule.id, rule.id === "no-comments" ? "warn" : "off"])),
};

const FILES = {
  "package.json": JSON.stringify({ name: "ci-fixture" }),
  "tsconfig.json": JSON.stringify({ compilerOptions: { target: "ES2022", module: "ES2022" } }),
  "src/clean.ts": "export function clean(): number { return 1; }\n",
  "src/old.ts": "export const old = 1;\n// legacy note\n",
  "src/legacy.test.ts": "export const legacy = 1;\n// test note\n",
};

let repo: TempRepo;
let graph: CodebaseGraph;

function filesOf(result: CiResult): string[] {
  return result.check.findings.map((finding) => finding.file).sort();
}

function parseJson(text: string): unknown {
  return JSON.parse(text);
}

function changesOf(result: CiResult): ChangesResult {
  if ("error" in result.changes) throw new Error(result.changes.error);
  return result.changes;
}

beforeAll(() => {
  repo = createTempRepo(FILES, { config: COMMENT_CONFIG });
  repo.write("src/new.ts", "export const added = 2;\n// fresh note\n");
  repo.commit("add new file with a comment");
  repo.write("src/clean.ts", "export function clean(): number { return 2; }\n");
  graph = buildRepoGraph(repo.dir);
});

afterAll(() => {
  removeTempRepos();
});

describe("runCi gating", () => {
  it("defaults to a new-only gate against origin/main and passes when only warnings exist", () => {
    const result = runCi(graph, repo.dir, { base: "HEAD~1" });

    expect(result.base).toBe("HEAD~1");
    expect(result.newOnly).toBe(true);
    expect(filesOf(result)).toEqual(["src/new.ts"]);
    expect(result.check.summary).toMatchObject({ error: 0, warn: 1, rules: { "no-comments": 1 } });
    expect(result.verdict).toBe("pass");
    expect(result.exitCode).toBe(0);
    expect(result.gates.map((gate) => gate.name)).toEqual(["check", "health"]);
    expect(result.gates[0]).toEqual({ name: "check", verdict: "warn", summary: formatSummaryLine(result.check) });
    expect(result.summary).toBe(`CI PASS: ${formatSummaryLine(result.check)}; health ${result.health.score.toFixed(2)}/0.`);
    expect(result.workspaces).toBeUndefined();
    expect(result.baseline).toEqual({ path: undefined, ignoredFindings: 0 });
  });

  it("reports uncommitted working-tree changes through the changes gate input", () => {
    const changes = changesOf(runCi(graph, repo.dir, { base: "HEAD~1" }));

    expect(changes.scope).toBe("all");
    expect(changes.changedFiles).toEqual(["src/clean.ts"]);
    expect(changes.changedSymbols).toEqual([{ file: "src/clean.ts", symbols: ["clean"] }]);
  });

  it("checks every file when new-only is disabled, including files untouched by the diff", () => {
    const result = runCi(graph, repo.dir, { base: "HEAD~1", newOnly: false });

    expect(result.newOnly).toBe(false);
    expect(filesOf(result)).toEqual(["src/legacy.test.ts", "src/new.ts", "src/old.ts"]);
  });

  it("drops test files from the findings in production mode", () => {
    const result = runCi(graph, repo.dir, { base: "HEAD~1", newOnly: false, production: true });

    expect(filesOf(result)).toEqual(["src/new.ts", "src/old.ts"]);
  });

  it("fails on warnings with failOn=warn and never fails with failOn=never", () => {
    const strict = runCi(graph, repo.dir, { base: "HEAD~1", failOn: "warn" });
    expect(strict.verdict).toBe("fail");
    expect(strict.exitCode).toBe(1);
    expect(strict.gates[0].verdict).toBe("fail");
    expect(strict.summary).toMatch(/^CI FAIL: /);

    const lenient = runCi(graph, repo.dir, { base: "HEAD~1", failOn: "never" });
    expect(lenient.verdict).toBe("pass");
    expect(lenient.check.verdict).toBe("warn");
  });

  it("adds a max-new gate and fails when new findings exceed the allowance", () => {
    const tooMany = runCi(graph, repo.dir, { base: "HEAD~1", maxNew: 0 });
    expect(tooMany.verdict).toBe("fail");
    expect(tooMany.exitCode).toBe(1);
    expect(tooMany.gates.at(-1)).toEqual({ name: "max-new", verdict: "fail", summary: "1 finding(s) <= 0 allowed" });

    const allowed = runCi(graph, repo.dir, { base: "HEAD~1", maxNew: 1 });
    expect(allowed.verdict).toBe("pass");
    expect(allowed.gates.at(-1)).toEqual({ name: "max-new", verdict: "pass", summary: "1 finding(s) <= 1 allowed" });
  });

  it("fails when the health score is below the requested minimum", () => {
    const result = runCi(graph, repo.dir, { base: "HEAD~1", minScore: 101 });

    expect(result.health.verdict).toBe("fail");
    expect(result.gates[1]).toMatchObject({ name: "health", verdict: "fail" });
    expect(result.verdict).toBe("fail");
    expect(result.exitCode).toBe(1);
    expect(result.summary).toContain("/101.");
  });

  it("includes only the changed workspaces of a monorepo when requested", () => {
    const mono = createTempRepo({
      "package.json": JSON.stringify({ name: "mono" }),
      "packages/app/package.json": JSON.stringify({ name: "@mono/app" }),
      "packages/app/src/x.ts": "export const x = 1;\n",
      "packages/lib/package.json": JSON.stringify({ name: "@mono/lib" }),
      "packages/lib/src/y.ts": "export const y = 1;\n",
    });
    mono.write("packages/app/src/x.ts", "export const x = 2;\n");
    mono.commit("change app");

    const result = runCi(buildRepoGraph(mono.dir), mono.dir, { base: "HEAD~1", changedWorkspaces: true });

    expect(result.workspaces?.workspaces).toMatchObject([{ name: "@mono/app", path: "packages/app", changed: true, files: 1 }]);
    expect(result.summary).toContain(result.workspaces?.summary ?? "missing workspaces");
    expect(result.summary).toContain("1 workspace(s); 1 changed since HEAD~1");
    expect(runCi(graph, repo.dir, { base: "HEAD~1" }).workspaces).toBeUndefined();
  });

  it("narrows findings to changed line ranges from a diff file and from changedSince", () => {
    const diff = repo.git("diff", "--unified=0", "HEAD~1", "HEAD");
    repo.write("changes.diff", diff);

    const fromFile = runCi(graph, repo.dir, { newOnly: false, diffFile: "changes.diff" });
    expect(filesOf(fromFile)).toEqual(["src/new.ts"]);

    const fromGit = runCi(graph, repo.dir, { newOnly: false, changedSince: "HEAD~1" });
    expect(filesOf(fromGit)).toEqual(["src/new.ts"]);
  });
});

describe("runCi baselines", () => {
  const fingerprintOf = (): string => runCi(graph, repo.dir, { base: "HEAD~1" }).check.findings[0].fingerprint;

  it("ignores findings listed in a { findings } baseline and flips the verdict", () => {
    repo.write("baseline-findings.json", JSON.stringify({ findings: [{ fingerprint: fingerprintOf() }, { nope: true }] }));

    const result = runCi(graph, repo.dir, { base: "HEAD~1", failOn: "warn", baseline: "baseline-findings.json" });

    expect(result.baseline).toEqual({ path: "baseline-findings.json", ignoredFindings: 1 });
    expect(result.check.findings).toEqual([]);
    expect(result.check.summary).toMatchObject({ error: 0, warn: 0, rules: {} });
    expect(result.check.verdict).toBe("pass");
    expect(result.verdict).toBe("pass");
  });

  it("accepts a bare fingerprint array and a { fingerprints } baseline", () => {
    repo.write("baseline-array.json", JSON.stringify([fingerprintOf(), 7]));
    repo.write("baseline-object.json", JSON.stringify({ fingerprints: [fingerprintOf()] }));

    expect(runCi(graph, repo.dir, { base: "HEAD~1", baseline: "baseline-array.json" }).baseline.ignoredFindings).toBe(1);
    expect(runCi(graph, repo.dir, { base: "HEAD~1", baseline: "baseline-object.json" }).baseline.ignoredFindings).toBe(1);
  });

  it("keeps every finding for a missing baseline file or an unrecognised baseline shape", () => {
    repo.write("baseline-other.json", JSON.stringify({ unrelated: true }));

    const missing = runCi(graph, repo.dir, { base: "HEAD~1", failOn: "warn", baseline: "does-not-exist.json" });
    expect(missing.baseline.ignoredFindings).toBe(0);
    expect(missing.check.findings).toHaveLength(1);

    const other = runCi(graph, repo.dir, { base: "HEAD~1", baseline: "baseline-other.json" });
    expect(other.baseline.ignoredFindings).toBe(0);
    expect(other.check.findings).toHaveLength(1);
  });

  it("only removes baselined fingerprints and keeps the rest", () => {
    repo.write("baseline-nomatch.json", JSON.stringify(["not-a-real-fingerprint"]));

    const result = runCi(graph, repo.dir, { base: "HEAD~1", newOnly: false, baseline: "baseline-nomatch.json" });

    expect(result.baseline.ignoredFindings).toBe(0);
    expect(result.check.findings).toHaveLength(3);
  });

  it("recomputes the summary after a partial baseline", () => {
    repo.write("baseline-partial.json", JSON.stringify([fingerprintOf()]));

    const result = runCi(graph, repo.dir, { base: "HEAD~1", newOnly: false, baseline: "baseline-partial.json" });

    expect(result.baseline.ignoredFindings).toBe(1);
    expect(filesOf(result)).toEqual(["src/legacy.test.ts", "src/old.ts"]);
    expect(result.check.summary).toMatchObject({ error: 0, warn: 2, rules: { "no-comments": 2 } });
    expect(result.check.verdict).toBe("warn");
  });
});

describe("formatCiResult", () => {
  const ci = (): CiResult => runCi(graph, repo.dir, { base: "HEAD~1", changedWorkspaces: true });

  it("serialises the full result as JSON", () => {
    const result = ci();

    expect(parseJson(formatCiResult(result, "json"))).toMatchObject({
      verdict: "pass",
      exitCode: 0,
      base: "HEAD~1",
      newOnly: true,
      gates: [{ name: "check" }, { name: "health" }],
      check: { summary: { warn: 1 } },
    });
  });

  it("delegates machine formats to the rules formatter for the check result", () => {
    const result = ci();

    expect(parseJson(formatCiResult(result, "sarif"))).toMatchObject({
      version: "2.1.0",
      runs: [{ results: [{ ruleId: "no-comments" }] }],
    });
    expect(formatCiResult(result, "sarif")).toBe(formatResult(result.check, "sarif"));
    expect(formatCiResult(result, "annotations")).toBe(formatResult(result.check, "annotations"));
    expect(formatCiResult(result, "annotations")).toContain("src/new.ts");
    expect(formatCiResult(result, "badge")).toBe(formatResult(result.check, "badge"));
    expect(formatCiResult(result, "codeclimate")).toBe(formatResult(result.check, "codeclimate"));
    expect(parseJson(formatCiResult(result, "codeclimate"))).toMatchObject([{ location: { path: "src/new.ts" } }]);
  });

  it("renders a markdown gate table, mode, base and changed workspaces", () => {
    const result = ci();
    const markdown = formatCiResult(result, "markdown");

    expect(markdown.split("\n").slice(0, 5)).toEqual([
      "## Codebase Intelligence CI",
      "**Verdict:** PASS",
      "**Base:** `HEAD~1`",
      "**Mode:** new-only",
      `**Changed workspaces:** ${result.workspaces?.summary ?? "missing"}`,
    ]);
    expect(markdown).toContain("| Gate | Verdict | Summary |");
    expect(markdown).toContain(`| check | warn | ${formatSummaryLine(result.check)} |`);
    expect(markdown).toContain(formatMarkdown(result.check));
    expect(markdown).not.toContain("codebase-intelligence:ci-pr-comment");
  });

  it("appends the provider marker for pr-comment formats", () => {
    const result = ci();

    expect(formatCiResult(result, "pr-comment-github").endsWith("<!-- codebase-intelligence:ci-pr-comment-github -->")).toBe(true);
    expect(formatCiResult(result, "pr-comment-github")).not.toContain("pr-comment-gitlab");
    expect(formatCiResult(result, "pr-comment-gitlab").endsWith("<!-- codebase-intelligence:ci-pr-comment-gitlab -->")).toBe(true);
  });

  it("escapes pipes in gate summaries and omits the workspace line when none were computed", () => {
    const result = runCi(graph, repo.dir, { base: "HEAD~1" });
    const piped: CiResult = {
      ...result,
      gates: [{ name: "custom", verdict: "warn", summary: "a|b" }],
    };

    const markdown = formatCiResult(piped, "markdown");

    expect(markdown).toContain("| custom | warn | a\\|b |");
    expect(markdown).not.toContain("**Changed workspaces:**");
    expect(formatCiResult({ ...result, newOnly: false }, "markdown")).toContain("**Mode:** all findings");
  });

  it("renders compact, text and summary-only output", () => {
    const result = runCi(graph, repo.dir, { base: "HEAD~1" });

    expect(formatCiResult(result)).toBe(`${result.summary}\n${formatCompact(result.check)}`);
    expect(formatCiResult(result, "compact")).toBe(formatCiResult(result));
    expect(formatCiResult(result, "text")).toBe(formatResult(result.check, "text"));
    expect(formatCiResult(result, "text")).toContain("src/new.ts");
    expect(formatCiResult(result, "compact", true)).toBe(result.summary);
    expect(formatCiResult(result, "text", true)).toBe(result.summary);
  });
});
