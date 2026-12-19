import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { GraphLoadError, loadCodebaseGraph } from "./index.js";

const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@example.com",
};

const created: string[] = [];

function git(dir: string, args: string[]): string {
  return execFileSync("git", ["-c", "core.hooksPath=/dev/null", ...args], {
    cwd: dir,
    env: GIT_ENV,
    encoding: "utf-8",
  }).trim();
}

function createProject(options: { git: boolean }): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cbi-session-"));
  created.push(dir);
  fs.writeFileSync(path.join(dir, "index.ts"), "export const value = 1;\n", "utf-8");
  if (options.git) {
    git(dir, ["init"]);
    git(dir, ["add", "-A"]);
    git(dir, ["commit", "-m", "base", "--no-gpg-sign"]);
  }
  return dir;
}

afterEach(() => {
  for (const dir of created.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("loadCodebaseGraph project session", () => {
  it("binds the graph, resolved root, and indexed HEAD into one session", () => {
    const project = createProject({ git: true });
    const result = loadCodebaseGraph({ targetPath: project, cliVersion: "test", force: true });

    expect(result.session.graph).toBe(result.graph);
    expect(result.session.root).toBe(path.resolve(project));
    expect(result.session.indexedHead).toBe(git(project, ["rev-parse", "HEAD"]));
    expect(result.session.indexedHead).toBe(result.headHash);
  });

  it("resolves a relative target path to an absolute root", () => {
    const project = createProject({ git: true });
    const relative = path.relative(process.cwd(), project);
    const result = loadCodebaseGraph({ targetPath: relative, cliVersion: "test", force: true });

    expect(path.isAbsolute(result.session.root)).toBe(true);
    expect(result.session.root).toBe(project);
  });

  it("keeps the same session facts when the graph comes from the cache", () => {
    const project = createProject({ git: true });
    const fresh = loadCodebaseGraph({ targetPath: project, cliVersion: "test", persist: true });
    const cached = loadCodebaseGraph({ targetPath: project, cliVersion: "test" });

    expect(fresh.fromCache).toBe(false);
    expect(cached.fromCache).toBe(true);
    expect(cached.session.root).toBe(fresh.session.root);
    expect(cached.session.indexedHead).toBe(fresh.session.indexedHead);
    expect(cached.session.graph.stats.totalFiles).toBe(fresh.session.graph.stats.totalFiles);
  });

  it("reports an unknown HEAD outside a git repository", () => {
    const project = createProject({ git: false });
    const result = loadCodebaseGraph({ targetPath: project, cliVersion: "test", force: true });

    expect(result.session.indexedHead).toBe("unknown");
    expect(result.session.root).toBe(project);
  });

  it("does not share state between sessions loaded in the same process", () => {
    const first = createProject({ git: true });
    const second = createProject({ git: false });
    const firstSession = loadCodebaseGraph({ targetPath: first, cliVersion: "test", force: true }).session;
    const secondSession = loadCodebaseGraph({ targetPath: second, cliVersion: "test", force: true }).session;

    expect(firstSession.root).toBe(first);
    expect(secondSession.root).toBe(second);
    expect(firstSession.indexedHead).not.toBe(secondSession.indexedHead);
    expect(firstSession.graph).not.toBe(secondSession.graph);
  });

  it("fails with a GraphLoadError for a missing path and an empty project", () => {
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), "cbi-session-empty-"));
    created.push(empty);

    expect(() => loadCodebaseGraph({ targetPath: path.join(empty, "missing"), cliVersion: "test" }))
      .toThrow(GraphLoadError);
    expect(() => loadCodebaseGraph({ targetPath: empty, cliVersion: "test", force: true }))
      .toThrow("No TypeScript files found");
  });
});
