import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import config from "../../vitest.config.js";
import {
  METRICS,
  checkCoverage,
  expectedFiles,
  fileMetrics,
  formatReport,
  listFiles,
  loadScope,
  main,
  percent,
  writeMeta,
  type CheckResult,
  type CoverageMeta,
} from "../../tools/check-coverage.mjs";
import { createGitRepo, git, headOf, removeTempDirs, writeFile } from "../query/git-repo.js";

const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../tools/check-coverage.mjs");

interface EntrySpec {
  statements: number[];
  branches?: number[][];
  functions?: number[];
  lines?: number[];
}

const FULL: EntrySpec = { statements: [1, 1], branches: [[1, 1]], functions: [1] };
const TYPE_ONLY: EntrySpec = { statements: [] };
const IN_SCOPE = ["src/a.ts", "src/b.ts", "src/types/index.ts", "tests/helpers/h.ts", "tools/t.mjs"] as const;

afterEach(removeTempDirs);

/** A real repository with in-scope sources and every kind of file the report lists as not measured. */
function createRepo(): string {
  const repo = createGitRepo("cbi-covcheck-", {
    ".gitignore": "coverage/\ndist/\n",
    "src/a.ts": "export const a = 1;\n",
    "src/b.ts": "export const b = 2;\n",
    "src/a.test.ts": "export {};\n",
    "src/types/index.ts": "export interface Shape { size: number }\n",
    "tests/helpers/h.ts": "export const h = 1;\n",
    "tests/fixture-codebase/f.ts": "export const f = 1;\n",
    "tests/loc-fixtures/l.ts": "export const l = 1;\n",
    "tools/t.mjs": "export const t = 1;\n",
    "scripts/foo.sh": "echo foo\n",
    "scripts/test-foo.sh": "echo test\n",
    "scripts/bar.sh": "echo bar\n",
    ".githooks/pre-push": "#!/bin/sh\n",
    ".githooks/post-merge": "#!/bin/sh\n",
    "scripts/test-install-git-hooks.sh": "echo hooks\n",
    "eslint.config.js": "export default [];\n",
    "vitest.config.ts": "export default {};\n",
  });
  writeFile(repo, "dist/cli.js", "built\n");
  return repo;
}

function defaultSpecs(): Record<string, EntrySpec> {
  return Object.fromEntries(IN_SCOPE.map((file) => [file, file === "src/types/index.ts" ? TYPE_ONLY : FULL]));
}

function ratio(hits: number[]): { covered: number; total: number } {
  return { covered: hits.filter((hit) => hit > 0).length, total: hits.length };
}

function lineHits(spec: EntrySpec): number[] {
  const byLine = new Map<number, number>();
  spec.statements.forEach((hits, index) => {
    const line = spec.lines?.[index] ?? index + 1;
    byLine.set(line, Math.max(byLine.get(line) ?? 0, hits));
  });
  return [...byLine.values()];
}

function istanbulEntry(spec: EntrySpec): Record<string, unknown> {
  const lines = spec.statements.map((_, index) => spec.lines?.[index] ?? index + 1);
  return {
    statementMap: Object.fromEntries(lines.map((line, index) => [String(index), { start: { line, column: 0 }, end: { line, column: 1 } }])),
    s: Object.fromEntries(spec.statements.map((hits, index) => [String(index), hits])),
    fnMap: {},
    f: Object.fromEntries((spec.functions ?? []).map((hits, index) => [String(index), hits])),
    branchMap: {},
    b: Object.fromEntries((spec.branches ?? []).map((hits, index) => [String(index), hits])),
  };
}

function summaryOf(specs: Record<string, EntrySpec>): Record<string, unknown> {
  const all = Object.values(specs);
  const sum = (hits: number[][]): { covered: number; total: number } => {
    const parts = hits.map(ratio);
    return { covered: parts.reduce((n, p) => n + p.covered, 0), total: parts.reduce((n, p) => n + p.total, 0) };
  };
  return {
    total: {
      statements: sum(all.map((spec) => spec.statements)),
      branches: sum(all.map((spec) => (spec.branches ?? []).flat())),
      functions: sum(all.map((spec) => spec.functions ?? [])),
      lines: sum(all.map(lineHits)),
    },
  };
}

interface EvidenceOptions {
  finalText?: string;
  summary?: Record<string, unknown> | null;
  meta?: Partial<CoverageMeta> | null;
}

/** Write real coverage-final.json, coverage-summary.json and coverage-meta.json into the repository. */
function writeEvidence(repo: string, specs: Record<string, EntrySpec> = defaultSpecs(), options: EvidenceOptions = {}): void {
  const final = Object.fromEntries(Object.entries(specs).map(([file, spec]) => [path.join(repo, file), istanbulEntry(spec)]));
  writeFile(repo, "coverage/coverage-final.json", options.finalText ?? JSON.stringify(final));
  if (options.summary !== null) {
    writeFile(repo, "coverage/coverage-summary.json", JSON.stringify(options.summary ?? summaryOf(specs)));
  }
  if (options.meta !== null) {
    const meta = { sha: headOf(repo), generatedAt: "2026-01-01T00:00:00.000Z", vitestShards: 4, ...options.meta };
    writeFile(repo, "coverage/coverage-meta.json", JSON.stringify(meta));
  }
}

function check(repo: string, floor = 98): CheckResult {
  return checkCoverage({ root: repo, floor });
}

function capture(): { io: { stdout: { write(text: string): number }; stderr: { write(text: string): number } }; out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  return { io: { stdout: { write: (text) => out.push(text) }, stderr: { write: (text) => err.push(text) } }, out, err };
}

function report(repo: string, floor = 98): string {
  return formatReport({ root: repo, scope: loadScope(), result: check(repo, floor) });
}

describe("scope", () => {
  it("keeps the floor at 98 or higher and feeds vitest from the same file", () => {
    const scope = loadScope();
    expect(scope.floor).toBeGreaterThanOrEqual(98);
    expect(config.test?.coverage?.include).toEqual(scope.include);
    expect(config.test?.coverage?.exclude).toEqual(scope.exclude.map((entry) => entry.pattern));
    expect(config.test?.coverage?.thresholds).toEqual({
      statements: scope.floor,
      branches: scope.floor,
      functions: scope.floor,
      lines: scope.floor,
    });
  });

  it("counts every executable source, helper and tool and nothing else", () => {
    const repo = createRepo();
    writeFile(repo, "src/new.ts", "export const n = 1;\n");
    writeFile(repo, "coverage/extra.ts", "ignored\n");
    fs.rmSync(path.join(repo, "src/b.ts"));
    expect(expectedFiles(repo, loadScope())).toEqual([
      "src/a.ts",
      "src/new.ts",
      "src/types/index.ts",
      "tests/helpers/h.ts",
      "tools/t.mjs",
    ]);
  });

  it("lists files by glob and drops excluded patterns", () => {
    const repo = createRepo();
    expect(listFiles(repo, ["scripts/*.sh"])).toEqual([
      "scripts/bar.sh",
      "scripts/foo.sh",
      "scripts/test-foo.sh",
      "scripts/test-install-git-hooks.sh",
    ]);
    expect(listFiles(repo, ["scripts/*.sh"], ["scripts/test-*.sh"])).toEqual(["scripts/bar.sh", "scripts/foo.sh"]);
  });
});

describe("fileMetrics", () => {
  it("counts statements, branches, functions and lines like istanbul", () => {
    const metrics = fileMetrics(
      istanbulEntry({ statements: [3, 0, 0, 2], lines: [1, 2, 2, 4], branches: [[1, 0], [0, 0, 5]], functions: [1, 0] }),
    );
    expect(metrics.statements).toEqual({ covered: 2, total: 4 });
    expect(metrics.branches).toEqual({ covered: 2, total: 5 });
    expect(metrics.functions).toEqual({ covered: 1, total: 2 });
    expect(metrics.lines).toEqual({ covered: 2, total: 3 });
    expect(metrics.uncoveredLines).toEqual([2]);
  });

  it("treats a file with nothing to cover as fully covered", () => {
    const metrics = fileMetrics(istanbulEntry(TYPE_ONLY));
    expect(METRICS.map((metric) => percent(metrics[metric]))).toEqual([100, 100, 100, 100]);
  });

  it("ignores statements without a start line", () => {
    const entry = { ...istanbulEntry({ statements: [1] }), statementMap: {} };
    expect(fileMetrics(entry).lines).toEqual({ covered: 0, total: 0 });
  });
});

describe("checkCoverage", () => {
  it("accepts complete, fresh evidence at the floor", () => {
    const repo = createRepo();
    writeEvidence(repo);
    const result = check(repo);
    expect(result.problems).toEqual([]);
    expect(result.expected).toEqual([...IN_SCOPE].sort());
    expect(result.totals?.statements).toEqual({ covered: 8, total: 8 });
    expect(result.meta?.vitestShards).toBe(4);
  });

  it("fails below the floor for each of the four metrics and passes with a lower floor", () => {
    const repo = createRepo();
    const specs = defaultSpecs();
    specs["src/a.ts"] = { statements: [1, 0], branches: [[1, 0]], functions: [0] };
    writeEvidence(repo, specs);
    const problems = check(repo).problems.join("\n");
    for (const metric of METRICS) expect(problems).toContain(`${metric} coverage`);
    expect(problems).toContain("below the 98% floor");
    expect(check(repo, 50).problems).toEqual([]);
  });

  it("fails when coverage-final.json is missing, empty, unparseable, not an object or has no files", () => {
    const repo = createRepo();
    writeEvidence(repo, defaultSpecs(), { finalText: "" });
    expect(check(repo).problems.join("\n")).toContain("coverage-final.json is empty");

    writeEvidence(repo, defaultSpecs(), { finalText: "{ truncated" });
    expect(check(repo).problems.join("\n")).toContain("coverage-final.json is not valid JSON");

    writeEvidence(repo, defaultSpecs(), { finalText: "[1, 2]" });
    expect(check(repo).problems.join("\n")).toContain("coverage-final.json is not a JSON object");

    writeEvidence(repo, defaultSpecs(), { finalText: "{}" });
    expect(check(repo).problems.join("\n")).toContain("coverage-final.json has no files");

    fs.rmSync(path.join(repo, "coverage/coverage-final.json"));
    const missing = check(repo);
    expect(missing.problems.join("\n")).toContain("coverage-final.json is missing or unreadable");
    expect(missing.totals).toBeUndefined();
  });

  it("fails when an expected file is absent from the coverage data", () => {
    const repo = createRepo();
    const specs = defaultSpecs();
    delete specs["src/b.ts"];
    delete specs["tools/t.mjs"];
    writeEvidence(repo, specs);
    const problems = check(repo).problems.join("\n");
    expect(problems).toContain("2 expected file(s) are absent from the coverage data");
    expect(problems).toContain("src/b.ts, tools/t.mjs");
  });

  it("fails on covered paths that are gone, outside the repository or outside the scope", () => {
    const repo = createRepo();
    const specs = {
      ...defaultSpecs(),
      "src/gone.ts": FULL,
      "src/a.test.ts": FULL,
      "tests/fixture-codebase/f.ts": FULL,
      "../elsewhere/x.ts": FULL,
    };
    writeEvidence(repo, specs);
    const problems = check(repo).problems.join("\n");
    expect(problems).toContain("4 covered path(s) are stale");
    expect(problems).toContain("src/gone.ts (no longer exists)");
    expect(problems).toContain("src/a.test.ts (not executable source in scope)");
    expect(problems).toContain("tests/fixture-codebase/f.ts (not executable source in scope)");
    expect(problems).toContain("elsewhere/x.ts (outside the repository)");
  });

  it("resolves relative coverage keys against the root", () => {
    const repo = createRepo();
    const final = Object.fromEntries(Object.entries(defaultSpecs()).map(([file, spec]) => [file, istanbulEntry(spec)]));
    writeEvidence(repo, defaultSpecs(), { finalText: JSON.stringify(final) });
    expect(check(repo).problems).toEqual([]);
  });

  it("fails on malformed entries without also calling them missing", () => {
    const repo = createRepo();
    const final = Object.fromEntries(Object.entries(defaultSpecs()).map(([file, spec]) => [path.join(repo, file), istanbulEntry(spec)]));
    final[path.join(repo, "src/a.ts")] = { s: {} };
    writeEvidence(repo, defaultSpecs(), { finalText: JSON.stringify(final) });
    const problems = check(repo).problems.join("\n");
    expect(problems).toContain("1 coverage entr(ies) are malformed: src/a.ts");
    expect(problems).not.toContain("absent from the coverage data");
  });

  it("fails when the repository has no executable files", () => {
    const repo = createGitRepo("cbi-covcheck-empty-", { "README.md": "docs\n" });
    writeEvidence(repo, { "src/x.ts": FULL });
    expect(check(repo).problems.join("\n")).toContain("no executable source files found by git");
  });

  it("fails when the evidence belongs to another commit", () => {
    const repo = createRepo();
    writeEvidence(repo);
    writeFile(repo, "src/a.ts", "export const a = 2;\n");
    git(repo, ["commit", "-am", "move on", "--no-gpg-sign"]);
    expect(check(repo).problems.join("\n")).toMatch(/coverage is stale: it was generated for [0-9a-f]{12} but HEAD is [0-9a-f]{12}/);
  });

  it("fails on missing or invalid coverage-meta.json", () => {
    const repo = createRepo();
    writeEvidence(repo, defaultSpecs(), { meta: null });
    expect(check(repo).problems.join("\n")).toContain("coverage-meta.json is missing or unreadable");

    writeEvidence(repo, defaultSpecs(), { meta: { sha: "", vitestShards: 0, generatedAt: "yesterday-ish" } });
    const problems = check(repo).problems.join("\n");
    expect(problems).toContain("coverage-meta.json has no sha");
    expect(problems).toContain("coverage-meta.json has no positive integer vitestShards");
    expect(problems).toContain("coverage-meta.json has no valid generatedAt");
  });

  it("fails when coverage-summary.json is missing or disagrees with coverage-final.json", () => {
    const repo = createRepo();
    writeEvidence(repo, defaultSpecs(), { summary: null });
    expect(check(repo).problems.join("\n")).toContain("coverage-summary.json is missing or unreadable");

    const other = defaultSpecs();
    other["src/a.ts"] = { statements: [1, 1, 1], branches: [[1, 1]], functions: [1] };
    writeEvidence(repo, defaultSpecs(), { summary: summaryOf(other) });
    expect(check(repo).problems.join("\n")).toContain("coverage-summary.json disagrees with coverage-final.json on statements (9/9 vs 8/8)");

    writeEvidence(repo, defaultSpecs(), { summary: {} });
    expect(check(repo).problems.join("\n")).toContain("on statements (undefined/undefined vs 8/8)");
  });
});

describe("formatReport", () => {
  it("lists files below 100% worst first with their uncovered line ranges", () => {
    const repo = createRepo();
    const specs = defaultSpecs();
    specs["src/a.ts"] = { statements: [1, 0, 0, 1], branches: [[1, 1]], functions: [1], lines: [1, 2, 3, 9] };
    specs["src/b.ts"] = { statements: [0, 0, 0, 0], branches: [[0, 0]], functions: [0, 0] };
    specs["tools/t.mjs"] = { statements: [1, 1, 1, 0], branches: [[1, 1]], functions: [1] };
    writeEvidence(repo, specs);
    const text = report(repo);
    expect(text).toContain("Files below 100% (3 of 5), worst first:");
    expect(text.indexOf("src/b.ts")).toBeLessThan(text.indexOf("src/a.ts"));
    expect(text.indexOf("src/a.ts")).toBeLessThan(text.indexOf("tools/t.mjs"));
    expect(text).toContain("src/a.ts  lines 2-3");
    expect(text).toContain("src/b.ts  lines 1-4");
    expect(text).toContain("RESULT: FAIL");
  });

  it("breaks ties by most gaps first, then by path, and omits lines when only branches are missing", () => {
    const repo = createRepo();
    const specs = defaultSpecs();
    specs["src/a.ts"] = { statements: [1, 0], branches: [[1, 1]], functions: [1] };
    specs["src/b.ts"] = { statements: [1, 0], branches: [[1, 1]], functions: [1] };
    specs["tools/t.mjs"] = { statements: [1, 1, 0, 0], branches: [[1, 1]], functions: [1] };
    specs["tests/helpers/h.ts"] = { statements: [1, 1], branches: [[1, 0]], functions: [1] };
    writeEvidence(repo, specs);
    const text = report(repo);
    const order = ["tools/t.mjs", "src/a.ts", "src/b.ts", "tests/helpers/h.ts"].map((file) => text.indexOf(file));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(text).toMatch(/50\.00\s+100\.00\s+100\.00\s+50\.00\s+tools\/t\.mjs\s+lines 3-4/);
    expect(text).toMatch(/tests\/helpers\/h\.ts\n/);
  });

  it("collapses long lists of uncovered lines", () => {
    const repo = createRepo();
    const specs = defaultSpecs();
    const lines = [1, 2, 3, 5, 7, 9, 11, 13, 15, 17, 19, 21, 23];
    specs["src/a.ts"] = { statements: lines.map(() => 0), lines };
    writeEvidence(repo, specs);
    expect(report(repo)).toContain("lines 1-3, 5, 7, 9, 11, 13, 15, 17, 19, 21, +1 more");
  });

  it("shows truncated percentages so a failing figure never reads as the floor", () => {
    const repo = createRepo();
    const specs = defaultSpecs();
    specs["src/a.ts"] = { statements: Array.from({ length: 100000 }, (_, index) => (index === 0 ? 0 : 1)), branches: [[1, 1]], functions: [1] };
    writeEvidence(repo, specs);
    const text = report(repo, 100);
    expect(text).toMatch(/statements\s+100005 \/ 100006\s+99\.99%/);
    expect(text).not.toMatch(/statements\s+100005 \/ 100006\s+100\.00%/);
    expect(text).toContain("statements coverage 99.99% (100005/100006) is below the 100% floor");
  });

  it("reports a clean pass with every non-measured category listed separately", () => {
    const repo = createRepo();
    writeEvidence(repo);
    const text = report(repo);
    expect(text).toContain("RESULT: coverage evidence is valid and meets the floor");
    expect(text).toContain("Files below 100% (0 of 5), worst first:");
    expect(text).toContain("commit " + headOf(repo).slice(0, 12) + ", 4 shard(s), generated 2026-01-01T00:00:00.000Z");
    expect(text).toContain("type-only (1):");
    expect(text).toContain("    src/types/index.ts");
    expect(text).toContain("tests: **/*.test.ts (1 files)");
    expect(text).toContain("fixtures: tests/fixture-codebase/** (1 files)");
    expect(text).toContain("fixtures: tests/loc-fixtures/** (1 files)");
    expect(text).toContain("generated: dist/**, coverage/**");
    expect(text).toContain("shell (6): scripts/*.sh, .githooks/*");
    expect(text).toContain("scripts/foo.sh  -> scripts/test-foo.sh");
    expect(text).toContain("scripts/bar.sh  -> no behavior suite");
    expect(text).toContain("scripts/test-foo.sh  [behavior suite]");
    expect(text).toContain("config (2): eslint.config.js, vitest.config.ts");
    expect(text).toContain(".githooks/pre-push  -> scripts/test-install-git-hooks.sh");
    expect(text).toContain(".githooks/post-merge  -> no behavior suite");
    expect(text).not.toContain("manual-tooling");
  });

  it("flags evidence generated from a dirty working tree", () => {
    const repo = createRepo();
    writeEvidence(repo, defaultSpecs(), { meta: { dirty: true } });
    expect(report(repo)).toContain("(working tree had uncommitted changes)");
  });

  it("reports problems alone when there is no coverage data to total", () => {
    const repo = createRepo();
    const text = report(repo);
    expect(text).toContain("RESULT: FAIL");
    expect(text).not.toContain("Totals");
  });
});

describe("writeMeta", () => {
  it("records the commit, shard count and whether tracked files were modified", () => {
    const repo = createRepo();
    const clean = writeMeta({ root: repo, shards: 4, now: new Date("2026-02-03T04:05:06.000Z") });
    expect(clean).toEqual({ sha: headOf(repo), generatedAt: "2026-02-03T04:05:06.000Z", vitestShards: 4, dirty: false });
    expect(JSON.parse(fs.readFileSync(path.join(repo, "coverage/coverage-meta.json"), "utf8"))).toEqual(clean);

    writeFile(repo, "src/a.ts", "export const a = 3;\n");
    writeFile(repo, "untracked.txt", "not counted\n");
    expect(writeMeta({ root: repo, shards: 1 }).dirty).toBe(true);
  });

  it("ignores untracked files when deciding whether the tree is dirty", () => {
    const repo = createRepo();
    writeFile(repo, ".vitest-reports/blob-1-4.json", "{}");
    expect(writeMeta({ root: repo, shards: 4 }).dirty).toBe(false);
  });

  it("writes into a custom coverage directory it creates", () => {
    const repo = createRepo();
    const dir = path.join(repo, "out", "cov");
    writeMeta({ root: repo, coverageDir: dir, shards: 2 });
    expect(fs.existsSync(path.join(dir, "coverage-meta.json"))).toBe(true);
  });
});

describe("main", () => {
  it("exits 0 and prints the report for valid evidence", () => {
    const repo = createRepo();
    writeEvidence(repo);
    const { io, out, err } = capture();
    expect(main(["--root", repo], io)).toBe(0);
    expect(out.join("")).toContain("RESULT: coverage evidence is valid");
    expect(err).toEqual([]);
  });

  it("exits 1 for missing evidence and honors --floor and --coverage-dir", () => {
    const repo = createRepo();
    const { io, out } = capture();
    expect(main(["--root", repo], io)).toBe(1);
    expect(out.join("")).toContain("coverage-final.json is missing or unreadable");

    const specs = defaultSpecs();
    specs["src/a.ts"] = { statements: [1, 0], branches: [[1, 0]], functions: [0] };
    writeEvidence(repo, specs);
    expect(main(["--root", repo], capture().io)).toBe(1);
    expect(main(["--root", repo, "--floor", "40"], capture().io)).toBe(0);

    const moved = path.join(repo, "elsewhere");
    fs.renameSync(path.join(repo, "coverage"), moved);
    expect(main(["--root", repo, "--floor", "40", "--coverage-dir", moved], capture().io)).toBe(0);
  });

  it("defaults --root to the repository this tool lives in", () => {
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), "cbi-covcheck-none-"));
    const { io, out } = capture();
    try {
      expect(main(["--coverage-dir", empty], io)).toBe(1);
    } finally {
      fs.rmSync(empty, { recursive: true, force: true });
    }
    expect(out.join("")).toContain(`Coverage evidence for ${path.resolve(path.dirname(SCRIPT), "..")}`);
    expect(out.join("")).toContain("coverage-final.json is missing or unreadable");
  });

  it("writes metadata with --write-meta and rejects a missing or invalid --shards", () => {
    const repo = createRepo();
    const ok = capture();
    expect(main(["--write-meta", "--shards", "4", "--root", repo], ok.io)).toBe(0);
    expect(ok.out.join("")).toContain("coverage-meta.json for " + headOf(repo).slice(0, 12));

    for (const shards of [[], ["--shards", "0"], ["--shards", "x"]]) {
      const bad = capture();
      expect(main(["--write-meta", "--root", repo, ...shards], bad.io)).toBe(2);
      expect(bad.err.join("")).toContain("--write-meta needs --shards N");
    }
  });

  it("exits 2 with usage for unknown flags and invalid floors", () => {
    const repo = createRepo();
    const unknown = capture();
    expect(main(["--nope"], unknown.io)).toBe(2);
    expect(unknown.err.join("")).toContain("usage: check-coverage.mjs");

    for (const floor of ["abc", "0", "=-5", ""]) {
      const bad = capture();
      const args = floor.startsWith("=") ? [`--floor${floor}`] : ["--floor", floor];
      expect(main(["--root", repo, ...args], bad.io)).toBe(2);
      expect(bad.err.join("")).toContain("--floor must be a positive number");
    }
  });

  it("runs as the entry module and sets the exit code", async () => {
    const repo = createRepo();
    const savedArgv = process.argv;
    const savedExitCode = process.exitCode;
    process.argv = [process.execPath, SCRIPT, "--write-meta", "--shards", "3", "--root", repo];
    vi.resetModules();
    try {
      await import("../../tools/check-coverage.mjs");
      expect(process.exitCode).toBe(0);
      expect(fs.existsSync(path.join(repo, "coverage/coverage-meta.json"))).toBe(true);
    } finally {
      process.argv = savedArgv;
      process.exitCode = savedExitCode;
    }
  });
});

describe("check-coverage CLI process", () => {
  function run(args: string[]): { status: number | null; stdout: string; stderr: string } {
    const result = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8" });
    return { status: result.status, stdout: result.stdout, stderr: result.stderr };
  }

  it("passes valid evidence with exit 0", () => {
    const repo = createRepo();
    writeEvidence(repo);
    const result = run(["--root", repo]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("RESULT: coverage evidence is valid and meets the floor");
  });

  it("fails stale evidence with exit 1 and names the cause", () => {
    const repo = createRepo();
    writeEvidence(repo, defaultSpecs(), { meta: { sha: "0".repeat(40) } });
    const result = run(["--root", repo]);
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("coverage is stale");
  });

  it("records metadata and rejects bad arguments", () => {
    const repo = createRepo();
    expect(run(["--write-meta", "--shards", "4", "--root", repo]).status).toBe(0);
    expect(fs.existsSync(path.join(repo, "coverage/coverage-meta.json"))).toBe(true);
    const bad = run(["--floor", "none"]);
    expect(bad.status).toBe(2);
    expect(bad.stderr).toContain("usage:");
  });
});
