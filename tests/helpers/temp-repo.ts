import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadCodebaseGraph } from "../../src/graph-loader/index.js";
import type { CodebaseGraph } from "../../src/types/index.js";

export interface TempRepo {
  dir: string;
  write(rel: string, content: string): void;
  git(...args: string[]): string;
  commit(message: string): string;
}

export interface TempRepoOptions {
  /** Run `git init` and commit the initial files as `base`. Default: true. */
  git?: boolean;
  /** Written to codebase-intelligence.json before the first commit. */
  config?: unknown;
}

const created: string[] = [];

function runGit(dir: string, args: string[]): string {
  return execFileSync("git", ["-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", ...args], {
    cwd: dir,
    encoding: "utf-8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function writeFile(dir: string, rel: string, content: string): void {
  const full = path.join(dir, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
}

/**
 * Create a real project on disk (and, by default, a real git repository with one commit).
 * Tracked in a module list so `removeTempRepos()` in `afterEach` cleans everything up.
 */
export function createTempRepo(files: Record<string, string>, options: TempRepoOptions = {}): TempRepo {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "cbi-test-")));
  created.push(dir);
  for (const [rel, content] of Object.entries(files)) writeFile(dir, rel, content);
  if (options.config !== undefined) {
    writeFile(dir, "codebase-intelligence.json", JSON.stringify(options.config, null, 2));
  }

  const repo: TempRepo = {
    dir,
    write: (rel, content) => {
      writeFile(dir, rel, content);
    },
    git: (...args) => runGit(dir, args),
    commit: (message) => {
      runGit(dir, ["add", "-A"]);
      runGit(dir, ["commit", "-q", "-m", message]);
      return runGit(dir, ["rev-parse", "HEAD"]);
    },
  };

  if (options.git !== false) {
    runGit(dir, ["init", "-q"]);
    runGit(dir, ["config", "user.email", "test@example.com"]);
    runGit(dir, ["config", "user.name", "Test User"]);
    repo.commit("base");
  }
  return repo;
}

/** Delete every repo created since the last call. */
export function removeTempRepos(): void {
  for (const dir of created.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
}

/** Run the real parse → graph → analyze pipeline on a directory, without touching the cache. */
export function buildRepoGraph(dir: string): CodebaseGraph {
  return loadCodebaseGraph({ targetPath: dir, persist: false, cliVersion: "test" }).graph;
}
