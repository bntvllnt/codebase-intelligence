import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { exitCodeFor, runCheck } from "../../src/rules/check.js";
import {
  changedFilesSince,
  changedRangesFromDiffFile,
  isTestOrDevPath,
  parseUnifiedDiff,
} from "../../src/rules/check-filters.js";
import type { CheckResult, CodebaseIntelligenceConfig } from "../../src/types/index.js";
import { analyzeProject } from "../helpers/analyze-project.js";
import { cleanupTempDirs, commitAll, createProject, initGitRepo, writeFiles } from "../helpers/check-project.js";

const COMMENTS_ERROR: CodebaseIntelligenceConfig = { rules: { "no-comments": "error", "no-dead-exports": "off" } };

const BASE_FILES: Record<string, string> = {
  "src/a.ts": "export const a = 1; // base a\n",
  "src/b.ts": "export const b = 1;\nexport const b2 = 2; // base b\n",
};

const ADDED_FILE = [
  "export const c1 = 1; // new one",
  "export const c2 = 2;",
  "// ci-ignore-next-line no-comments",
  "export const c3 = 3; // hidden",
  "export const c4 = 4; // new two",
  "",
].join("\n");

const ALL_FILES = ["src/a.ts", "src/b.ts", "src/c.ts"];

let stderr: string[] = [];

beforeEach(() => {
  stderr = [];
  vi.spyOn(process.stderr, "write").mockImplementation((chunk: string | Uint8Array) => {
    stderr.push(String(chunk));
    return true;
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  cleanupTempDirs();
});

interface Repo {
  dir: string;
  baseSha: string;
}

/** A real git repo with two commits: the base files, then one added file with findings. */
function repoWithAddedFile(): Repo {
  const dir = createProject(BASE_FILES, COMMENTS_ERROR);
  initGitRepo(dir);
  const baseSha = commitAll(dir, "base");
  writeFiles(dir, { "src/c.ts": ADDED_FILE });
  commitAll(dir, "add c");
  return { dir, baseSha };
}

function filesOf(result: CheckResult): string[] {
  return [...new Set(result.findings.map((finding) => finding.file))].sort();
}

function locations(result: CheckResult): string[] {
  return result.findings.map((finding) => `${finding.file}:${String(finding.line)}`).sort();
}

function diffFor(file: string, hunk: string): string {
  return `diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n${hunk}\n`;
}

describe("full check without gating", () => {
  it("reports findings in every file and the active suppression", () => {
    const { dir } = repoWithAddedFile();
    const result = runCheck(analyzeProject(dir), dir);
    expect(locations(result)).toEqual(["src/a.ts:1", "src/b.ts:2", "src/c.ts:1", "src/c.ts:5"]);
    expect(result.suppressions).toMatchObject([{ file: "src/c.ts", status: "active", line: 3, targetLine: 4 }]);
    expect(stderr).toEqual([]);
  });
});

describe("new-only gate", () => {
  it("keeps only findings and suppressions in files changed since the base ref", () => {
    const { dir, baseSha } = repoWithAddedFile();
    const result = runCheck(analyzeProject(dir), dir, { gate: "new-only", base: baseSha });
    expect(locations(result)).toEqual(["src/c.ts:1", "src/c.ts:5"]);
    expect(result.suppressions.map((suppression) => suppression.file)).toEqual(["src/c.ts"]);
    expect(stderr).toEqual([]);
  });

  it("reads the gate and base from the config file", () => {
    const { dir } = repoWithAddedFile();
    fs.writeFileSync(
      path.join(dir, "codebase-intelligence.json"),
      JSON.stringify({ ...COMMENTS_ERROR, ci: { gate: "new-only", base: "HEAD~1" } }),
    );
    expect(filesOf(runCheck(analyzeProject(dir), dir))).toEqual(["src/c.ts"]);
  });

  it("warns and runs the full check when no base ref is given", () => {
    const { dir } = repoWithAddedFile();
    const result = runCheck(analyzeProject(dir), dir, { gate: "new-only" });
    expect(filesOf(result)).toEqual(ALL_FILES);
    expect(stderr.join("")).toBe("Warning: gate 'new-only' requires a base ref (--base); running full check.\n");
  });

  it("warns and runs the full check when git cannot diff against the base", () => {
    const { dir } = repoWithAddedFile();
    const result = runCheck(analyzeProject(dir), dir, { gate: "new-only", base: "no-such-ref" });
    expect(filesOf(result)).toEqual(ALL_FILES);
    expect(stderr.join("")).toBe("Warning: could not diff against 'no-such-ref'; running full check.\n");
  });

  it("lists the files changed since a ref, and null for an unknown ref", () => {
    const { dir, baseSha } = repoWithAddedFile();
    expect([...(changedFilesSince(dir, baseSha) ?? [])]).toEqual(["src/c.ts"]);
    expect(changedFilesSince(dir, "no-such-ref")).toBeNull();
  });
});

describe("changed-since gate", () => {
  it("keeps only findings on lines added since the ref", () => {
    const { dir, baseSha } = repoWithAddedFile();
    const result = runCheck(analyzeProject(dir), dir, { changedSince: baseSha });
    expect(locations(result)).toEqual(["src/c.ts:1", "src/c.ts:5"]);
    expect(result.suppressions).toHaveLength(1);
    expect(stderr).toEqual([]);
  });

  it("drops a finding on an unchanged line of a changed file", () => {
    const dir = createProject(BASE_FILES, COMMENTS_ERROR);
    initGitRepo(dir);
    const baseSha = commitAll(dir, "base");
    writeFiles(dir, { "src/b.ts": `${BASE_FILES["src/b.ts"]}export const b3 = 3; // new b\n` });
    commitAll(dir, "touch b");

    const graph = analyzeProject(dir);
    expect(locations(runCheck(graph, dir))).toEqual(["src/a.ts:1", "src/b.ts:2", "src/b.ts:3"]);
    expect(locations(runCheck(graph, dir, { changedSince: baseSha }))).toEqual(["src/b.ts:3"]);
  });

  it("warns and runs the full check when the ref does not exist", () => {
    const { dir } = repoWithAddedFile();
    const result = runCheck(analyzeProject(dir), dir, { changedSince: "no-such-ref" });
    expect(filesOf(result)).toEqual(ALL_FILES);
    expect(stderr.join("")).toBe("Warning: could not diff against 'no-such-ref'; running full check.\n");
  });
});

describe("diff-file gate", () => {
  it("keeps findings on the added lines and the suppressions that target them", () => {
    const { dir } = repoWithAddedFile();
    fs.writeFileSync(path.join(dir, "change.diff"), diffFor("src/c.ts", "@@ -0,0 +1,5 @@"));
    const result = runCheck(analyzeProject(dir), dir, { diffFile: "change.diff" });
    expect(locations(result)).toEqual(["src/c.ts:1", "src/c.ts:5"]);
    expect(result.suppressions).toHaveLength(1);
  });

  it("drops findings and the suppression that fall outside the added range", () => {
    const { dir } = repoWithAddedFile();
    fs.writeFileSync(path.join(dir, "change.diff"), diffFor("src/c.ts", "@@ -0,0 +1,2 @@"));
    const result = runCheck(analyzeProject(dir), dir, { diffFile: "change.diff" });
    expect(locations(result)).toEqual(["src/c.ts:1"]);
    expect(result.suppressions).toEqual([]);
  });

  it("drops everything when the range holds no finding", () => {
    const { dir } = repoWithAddedFile();
    fs.writeFileSync(path.join(dir, "change.diff"), diffFor("src/c.ts", "@@ -0,0 +2,1 @@"));
    const result = runCheck(analyzeProject(dir), dir, { diffFile: "change.diff" });
    expect(result.findings).toEqual([]);
    expect(result.suppressions).toEqual([]);
  });

  it("warns and runs the full check when the diff file cannot be read", () => {
    const { dir } = repoWithAddedFile();
    const result = runCheck(analyzeProject(dir), dir, { diffFile: "missing.diff" });
    expect(filesOf(result)).toEqual(ALL_FILES);
    expect(stderr.join("")).toBe("Warning: could not read diff file 'missing.diff'; running full check.\n");
    expect(changedRangesFromDiffFile(dir, "missing.diff")).toBeNull();
  });

  it("prefers the diff file over changed-since", () => {
    const { dir, baseSha } = repoWithAddedFile();
    fs.writeFileSync(path.join(dir, "change.diff"), diffFor("src/b.ts", "@@ -0,0 +2,1 @@"));
    const result = runCheck(analyzeProject(dir), dir, { diffFile: "change.diff", changedSince: baseSha });
    expect(locations(result)).toEqual(["src/b.ts:2"]);
  });

  it("treats a hunk with no count as a single line", () => {
    const ranges = parseUnifiedDiff(diffFor("src/c.ts", "@@ -3 +3 @@"));
    expect(ranges.get("src/c.ts")).toEqual([{ start: 3, end: 3 }]);
  });

  it("ignores pure deletions and files deleted in the diff", () => {
    const diff = [
      "--- a/src/gone.ts",
      "+++ /dev/null",
      "@@ -1,3 +0,0 @@",
      "--- a/src/b.ts",
      "+++ b/src/b.ts",
      "@@ -2,1 +1,0 @@",
      "",
    ].join("\n");
    expect(parseUnifiedDiff(diff).size).toBe(0);
  });

  it("accepts diff headers without the b/ prefix", () => {
    const ranges = parseUnifiedDiff("--- src/c.ts\n+++ src/c.ts\n@@ -0,0 +4,2 @@\n");
    expect(ranges.get("src/c.ts")).toEqual([{ start: 4, end: 5 }]);
  });
});

describe("production filter", () => {
  const FILES: Record<string, string> = {
    "src/app.ts": "export const app = 1; // note\n",
    "src/app.test.ts": "export const helper = 2; // note\n",
    "src/__tests__/util.ts": "export const util = 3; // note\n",
    "tests/setup.ts": "export const setup = 4; // note\n",
  };

  it("drops findings that live in tests and dev files", () => {
    const dir = createProject(FILES, COMMENTS_ERROR);
    const graph = analyzeProject(dir);
    expect(filesOf(runCheck(graph, dir))).toEqual([
      "src/__tests__/util.ts",
      "src/app.test.ts",
      "src/app.ts",
      "tests/setup.ts",
    ]);
    expect(filesOf(runCheck(graph, dir, { production: true }))).toEqual(["src/app.ts"]);
  });

  it("drops suppressions that live in tests and dev files", () => {
    const dir = createProject(
      {
        "src/app.ts": "// ci-ignore-next-line no-comments\nexport const app = 1; // note\n",
        "src/app.test.ts": "// ci-ignore-next-line no-comments\nexport const helper = 2; // note\n",
      },
      COMMENTS_ERROR,
    );
    const graph = analyzeProject(dir);
    expect(runCheck(graph, dir).suppressions).toHaveLength(2);
    expect(runCheck(graph, dir, { production: true }).suppressions.map((suppression) => suppression.file)).toEqual(["src/app.ts"]);
  });

  it("recognises test, spec, story, declaration and tests-directory paths", () => {
    const devPaths = ["src/a.test.ts", "src/a.spec.tsx", "src/a.stories.mjs", "src/a.d.ts", "src/__tests__/a.ts", "pkg/tests/a.ts", "tests/a.ts"];
    expect(devPaths.every(isTestOrDevPath)).toBe(true);
    expect(["src/a.ts", "src/testing/a.ts", "src/contest.ts"].some(isTestOrDevPath)).toBe(false);
  });
});

describe("fail-on and verdicts", () => {
  const DEAD_FILES: Record<string, string> = {
    "src/a.ts": 'import { used } from "./b.js";\nexport function a(): number {\n  return used();\n}\n',
    "src/b.ts": "export function used(): number {\n  return 1;\n}\nexport function deadOne(): number {\n  return 2;\n}\n",
  };
  const ERROR_CONFIG: CodebaseIntelligenceConfig = { rules: { "no-dead-exports": "error" } };
  const WARN_CONFIG: CodebaseIntelligenceConfig = { rules: { "no-dead-exports": "warn" } };

  it("passes a clean project", () => {
    const dir = createProject({ "src/a.ts": "export const a = 1;\n" }, { rules: { "no-dead-exports": "off" } });
    const result = runCheck(analyzeProject(dir), dir);
    expect(result.verdict).toBe("pass");
    expect(exitCodeFor(result)).toBe(0);
  });

  it("fails on errors by default and exits 1", () => {
    const dir = createProject(DEAD_FILES, ERROR_CONFIG);
    const result = runCheck(analyzeProject(dir), dir);
    expect(result.verdict).toBe("fail");
    expect(exitCodeFor(result)).toBe(1);
  });

  it("only warns on warnings by default", () => {
    const dir = createProject(DEAD_FILES, WARN_CONFIG);
    const result = runCheck(analyzeProject(dir), dir);
    expect(result.verdict).toBe("warn");
    expect(exitCodeFor(result)).toBe(0);
  });

  it("fails on warnings when fail-on is warn", () => {
    const dir = createProject(DEAD_FILES, WARN_CONFIG);
    const result = runCheck(analyzeProject(dir), dir, { failOn: "warn" });
    expect(result.verdict).toBe("fail");
    expect(exitCodeFor(result)).toBe(1);
  });

  it("never fails when fail-on is never, even with errors", () => {
    const dir = createProject(DEAD_FILES, ERROR_CONFIG);
    const result = runCheck(analyzeProject(dir), dir, { failOn: "never" });
    expect(result.summary.error).toBeGreaterThan(0);
    expect(result.verdict).toBe("warn");
    expect(exitCodeFor(result)).toBe(0);
  });

  it("fails once warnings exceed ci.maxWarnings", () => {
    const dir = createProject(DEAD_FILES, { ...WARN_CONFIG, ci: { maxWarnings: 0 } });
    expect(runCheck(analyzeProject(dir), dir).verdict).toBe("fail");
    fs.writeFileSync(path.join(dir, "codebase-intelligence.json"), JSON.stringify({ ...WARN_CONFIG, ci: { maxWarnings: 99 } }));
    expect(runCheck(analyzeProject(dir), dir).verdict).toBe("warn");
  });

  it("counts errors and warnings per rule in the summary", () => {
    const dir = createProject(DEAD_FILES, { rules: { "no-dead-exports": "warn", "no-comments": "error" } });
    writeFiles(dir, { "src/c.ts": "export const c = 1; // note\n" });
    const { summary } = runCheck(analyzeProject(dir), dir);
    expect(summary.error).toBe(1);
    expect(summary.warn).toBeGreaterThan(0);
    expect(summary.rules["no-comments"]).toBe(1);
  });

  it("gives findings without actions a default inspect-file action and keeps rule-provided actions", () => {
    const dir = createProject(
      { ...DEAD_FILES, "src/secret.ts": `export const settings = { apiKey: "${"k".repeat(16)}" };\n` },
      { rules: { "no-dead-exports": "error", "no-secrets": "error" } },
    );
    const { findings } = runCheck(analyzeProject(dir), dir);
    const dead = findings.find((finding) => finding.ruleId === "no-dead-exports");
    const secret = findings.find((finding) => finding.ruleId === "no-secrets");
    expect(dead?.actions?.[0]).toMatchObject({ kind: "inspect-file", auto_fixable: false });
    expect(secret?.actions?.[0].kind).toBe("review-finding");
  });
});
