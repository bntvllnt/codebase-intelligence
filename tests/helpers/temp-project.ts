import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { analyzeGraph } from "../../src/analyzer/index.js";
import { buildGraph } from "../../src/graph/index.js";
import { parseCodebase } from "../../src/parser/index.js";
import type { RuleContext } from "../../src/rules/engine.js";
import type { CheckResult, CodebaseGraph, CodebaseIntelligenceConfig } from "../../src/types/index.js";

/** One finding of a `runCheck` result. */
export type CheckFinding = CheckResult["findings"][number];

const created: string[] = [];

/** Remove every directory made by `makeTempDir`/`createProject`. Call from `afterEach`. */
export function cleanupTempDirs(): void {
  for (const dir of created.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
}

export function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `${prefix}-`));
  created.push(dir);
  return dir;
}

export function writeFiles(dir: string, files: Record<string, string>): void {
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
}

/** A real project on disk: the given files plus an optional codebase-intelligence.json. */
export function createProject(files: Record<string, string>, config?: CodebaseIntelligenceConfig): string {
  const dir = makeTempDir("ci-project");
  writeFiles(dir, files);
  if (config) fs.writeFileSync(path.join(dir, "codebase-intelligence.json"), JSON.stringify(config));
  return dir;
}

/** Run the real parser, graph builder and analyzer over a directory. */
export function analyzeDir(dir: string): CodebaseGraph {
  const parsed = parseCodebase(dir);
  return analyzeGraph(buildGraph(parsed), parsed);
}

/** A rule context over a real project on disk, with sources read straight from the files. */
export function contextFor(files: Record<string, string>, config: CodebaseIntelligenceConfig = {}): RuleContext {
  const dir = createProject(files);
  const graph = analyzeDir(dir);
  return {
    graph,
    rootDir: dir,
    config,
    fileRelPaths: graph.nodes.filter((node) => node.type === "file").map((node) => node.id),
    sourceOf: (relPath) => {
      try {
        return fs.readFileSync(path.join(dir, relPath), "utf-8");
      } catch {
        return null;
      }
    },
  };
}

export function git(dir: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd: dir, encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

export function initGitRepo(dir: string, author = "Test Author"): void {
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.name", author);
  git(dir, "config", "user.email", "test-author@users.noreply.github.com");
  git(dir, "config", "commit.gpgsign", "false");
}

/** Stage everything and commit; returns the new commit sha. */
export function commitAll(dir: string, message: string): string {
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", message);
  return git(dir, "rev-parse", "HEAD");
}
