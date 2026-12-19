import { afterEach, describe, expect, it } from "vitest";
import { CHANGE_SCOPES, computeChanges, type ChangesResult } from "../../src/core/changes.js";
import { operations } from "../../src/operations/index.js";
import { parseOperationInput, runOperation } from "../../src/operations/run.js";
import { getFixturePipeline } from "../helpers/pipeline.js";
import { createGitRepo, createTempDir, git, removeTempDirs, writeFile } from "./git-repo.js";

const EXACT_FILE = "auth/auth-service.ts";
const SUFFIX_FILE = "src/users/user-service.ts";
const SUFFIX_TARGET = "users/user-service.ts";
const UNKNOWN_FILE = "unmatched.ts";

afterEach(removeTempDirs);

/** A real repo with one commit holding a graph-matching file, a suffix-matching file and an unknown file. */
function createRepo(): string {
  return createGitRepo("cbi-changes-", {
    [EXACT_FILE]: "export const value = 1;\n",
    [SUFFIX_FILE]: "export const value = 1;\n",
    [UNKNOWN_FILE]: "export const value = 1;\n",
  });
}

function requireResult(result: ReturnType<typeof computeChanges>): ChangesResult {
  if ("error" in result) throw new Error(result.error);
  return result;
}

function modifyAll(repo: string): void {
  for (const file of [EXACT_FILE, SUFFIX_FILE, UNKNOWN_FILE]) {
    writeFile(repo, file, "export const value = 2;\n");
  }
}

describe("computeChanges", () => {
  it("lists the supported scopes", () => {
    expect(CHANGE_SCOPES).toEqual(["staged", "unstaged", "all"]);
  });

  it("separates staged and unstaged files by scope", () => {
    const { codebaseGraph } = getFixturePipeline();
    const repo = createRepo();
    modifyAll(repo);
    git(repo, ["add", SUFFIX_FILE]);

    const staged = requireResult(computeChanges(codebaseGraph, "staged", repo));
    const unstaged = requireResult(computeChanges(codebaseGraph, "unstaged", repo));
    const all = requireResult(computeChanges(codebaseGraph, "all", repo));

    expect(staged.scope).toBe("staged");
    expect(staged.changedFiles).toEqual([SUFFIX_FILE]);
    expect([...unstaged.changedFiles].sort()).toEqual([EXACT_FILE, UNKNOWN_FILE]);
    expect([...all.changedFiles].sort()).toEqual([EXACT_FILE, SUFFIX_FILE, UNKNOWN_FILE]);
  });

  it("defaults to the all scope and diffs against HEAD for an unknown scope", () => {
    const { codebaseGraph } = getFixturePipeline();
    const repo = createRepo();
    modifyAll(repo);

    const defaulted = requireResult(computeChanges(codebaseGraph, undefined, repo));
    const unknown = requireResult(computeChanges(codebaseGraph, "bogus", repo));

    expect(defaulted.scope).toBe("all");
    expect(unknown.scope).toBe("bogus");
    expect(unknown.changedFiles).toEqual(defaulted.changedFiles);
    expect(defaulted.changedFiles).toHaveLength(3);
  });

  it("attaches symbols, dependents and risk facts for files that match the graph", () => {
    const { codebaseGraph } = getFixturePipeline();
    const repo = createRepo();
    modifyAll(repo);

    const result = requireResult(computeChanges(codebaseGraph, "all", repo));

    const symbolsOf = (file: string): string[] =>
      [...codebaseGraph.symbolMetrics.values()].filter((metric) => metric.file === file).map((metric) => metric.name);
    const exactSymbols = symbolsOf(EXACT_FILE);
    const suffixSymbols = symbolsOf(SUFFIX_TARGET);
    expect(exactSymbols.length).toBeGreaterThan(0);
    expect(suffixSymbols.length).toBeGreaterThan(0);

    expect(result.changedSymbols.find((entry) => entry.file === EXACT_FILE)?.symbols).toEqual(exactSymbols);
    expect(result.changedSymbols.find((entry) => entry.file === SUFFIX_FILE)?.symbols).toEqual(suffixSymbols);
    expect(result.changedSymbols.some((entry) => entry.file === UNKNOWN_FILE)).toBe(false);

    const dependents = (target: string): string[] =>
      codebaseGraph.edges.filter((edge) => edge.target === target).map((edge) => edge.source);
    const expectedAffected = new Set([...dependents(EXACT_FILE), ...dependents(SUFFIX_TARGET)]);
    expect(expectedAffected.size).toBeGreaterThan(0);
    expect(new Set(result.affectedFiles)).toEqual(expectedAffected);
    expect(result.affectedFiles).toHaveLength(expectedAffected.size);

    const exactMetrics = codebaseGraph.fileMetrics.get(EXACT_FILE);
    const suffixMetrics = codebaseGraph.fileMetrics.get(SUFFIX_TARGET);
    expect(exactMetrics).toBeDefined();
    expect(suffixMetrics).toBeDefined();
    expect([...result.fileRiskMetrics].sort((a, b) => a.file.localeCompare(b.file))).toEqual([
      {
        file: EXACT_FILE,
        blastRadius: exactMetrics?.blastRadius,
        complexity: exactMetrics?.cyclomaticComplexity,
        churn: exactMetrics?.churn,
      },
      {
        file: SUFFIX_FILE,
        blastRadius: suffixMetrics?.blastRadius,
        complexity: suffixMetrics?.cyclomaticComplexity,
        churn: suffixMetrics?.churn,
      },
    ]);
  });

  it("returns an empty result for a clean repository", () => {
    const { codebaseGraph } = getFixturePipeline();
    const repo = createRepo();

    const result = requireResult(computeChanges(codebaseGraph, "all", repo));

    expect(result).toEqual({
      scope: "all",
      changedFiles: [],
      changedSymbols: [],
      affectedFiles: [],
      fileRiskMetrics: [],
    });
  });

  it("returns an error payload outside a git repository", () => {
    const { codebaseGraph } = getFixturePipeline();
    const notARepo = createTempDir("cbi-changes-nogit-");

    expect(computeChanges(codebaseGraph, "staged", notARepo)).toEqual({
      error: "Git not available or not in a git repository",
      scope: "staged",
    });
  });
});

describe("changes operation text", () => {
  function renderChanges(repo: string): string {
    const { codebaseGraph } = getFixturePipeline();
    const parsed = parseOperationInput(operations.changes, { scope: "all" });
    if (!parsed.ok) throw new Error(parsed.error);
    const result = runOperation(operations.changes, codebaseGraph, parsed.data, { rootDir: repo });
    if (!result.ok || result.data === undefined) throw new Error("changes operation failed");
    return operations.changes.formatText(result.data);
  }

  it("lists changed files, symbols, affected dependents and risk metrics", () => {
    const repo = createRepo();
    modifyAll(repo);

    const text = renderChanges(repo);

    expect(text).toContain("Changes (all)");
    expect(text).toContain("Changed files (3):");
    expect(text).toContain(`  ${EXACT_FILE}`);
    expect(text).toContain("Changed symbols:");
    expect(text).toContain("Affected files (");
    expect(text).toContain("Risk Metrics");
    expect(text).toMatch(new RegExp(`${EXACT_FILE}\\s+\\d+\\s+\\d+\\.\\d\\s+\\d+`));
  });

  it("states that a clean repository has no changes", () => {
    expect(renderChanges(createRepo())).toBe("Changes (all)\n────────────────────\nNo changes detected.");
  });
});
