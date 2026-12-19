import { createHash } from "crypto";
import fs from "fs";
import path from "path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getCacheKey } from "../../src/persistence/cache-key.js";
import {
  cleanIndexDirectories,
  getCacheFacts,
  getCacheFactsForTarget,
  getIndexDirs,
  prepareIndexDirectory,
} from "../../src/persistence/index-dir.js";
import { exportGraph, importGraph } from "../../src/persistence/index.js";
import type { CodebaseGraph } from "../../src/types/index.js";
import { analyzeProject } from "../helpers/analyze-project.js";
import { git, removeProject, writeProject } from "../helpers/temp-project.js";

const OPTIONS = { headHash: "head", cliVersion: "9.9.9" };

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function expectedKey(worktreeFingerprint: string, fullProgramFileLimit = 1500): string {
  return sha256(
    JSON.stringify({
      cacheSchemaVersion: 3,
      cliVersion: OPTIONS.cliVersion,
      fullProgramFileLimit,
      headHash: OPTIONS.headHash,
      worktreeFingerprint,
    }),
  );
}

const CLEAN_FINGERPRINT = sha256(JSON.stringify({ status: [], contentFingerprints: [] }));

function createRepo(files: Record<string, string>): string {
  const root = writeProject(files);
  git(root, "init", "-q", "-b", "main");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "init");
  return root;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readJsonObject(file: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(fs.readFileSync(file, "utf-8"));
  if (!isRecord(parsed)) throw new Error(`${file} is not a JSON object`);
  return parsed;
}

describe("cache key", () => {
  const roots: string[] = [];

  function track(root: string): string {
    roots.push(root);
    return root;
  }

  beforeEach(() => {
    vi.stubEnv("CBI_FULL_PROGRAM_FILE_LIMIT", "");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });
  afterAll(() => {
    roots.forEach(removeProject);
  });

  it("pins the key format for a directory outside any git repository", () => {
    const plain = track(writeProject({ "a.ts": "export const a = 1;\n" }));
    expect(getCacheKey(plain, OPTIONS)).toBe(expectedKey("no-git"));
  });

  it("pins the key format for a clean repository", () => {
    const repo = track(createRepo({ "a.ts": "export const a = 1;\n" }));
    expect(getCacheKey(repo, OPTIONS)).toBe(expectedKey(CLEAN_FINGERPRINT));
  });

  it("includes the configured full-program file limit", () => {
    const repo = track(createRepo({ "a.ts": "export const a = 1;\n" }));
    vi.stubEnv("CBI_FULL_PROGRAM_FILE_LIMIT", "7");
    expect(getCacheKey(repo, OPTIONS)).toBe(expectedKey(CLEAN_FINGERPRINT, 7));
  });

  it("changes when a tracked file is renamed in the index", () => {
    const repo = track(createRepo({ "a.ts": "export const a = 1;\n" }));
    const clean = getCacheKey(repo, OPTIONS);
    git(repo, "mv", "a.ts", "renamed.ts");
    const renamed = getCacheKey(repo, OPTIONS);
    expect(renamed).not.toBe(clean);
    expect(getCacheKey(repo, OPTIONS)).toBe(renamed);
  });

  it("scopes the fingerprint to the target subdirectory", () => {
    const repo = track(createRepo({ "pkg-a/x.ts": "export const x = 1;\n", "pkg-b/y.ts": "export const y = 1;\n" }));
    const target = path.join(repo, "pkg-a");
    const before = getCacheKey(target, OPTIONS);

    fs.writeFileSync(path.join(repo, "pkg-b/y.ts"), "export const y = 2;\n");
    expect(getCacheKey(target, OPTIONS)).toBe(before);

    fs.writeFileSync(path.join(repo, "pkg-a/x.ts"), "export const x = 2;\n");
    expect(getCacheKey(target, OPTIONS)).not.toBe(before);
  });

  it("ignores generated and dependency directories", () => {
    const repo = track(createRepo({ "a.ts": "export const a = 1;\n" }));
    const clean = getCacheKey(repo, OPTIONS);
    fs.mkdirSync(path.join(repo, "node_modules"));
    fs.writeFileSync(path.join(repo, "node_modules/dep.js"), "module.exports = 1;\n");
    fs.mkdirSync(path.join(repo, "dist"));
    fs.writeFileSync(path.join(repo, "dist/out.js"), "exports.out = 1;\n");
    expect(getCacheKey(repo, OPTIONS)).toBe(clean);
  });

  it("treats a rename inside a generated directory as no change", () => {
    const repo = track(createRepo({ "a.ts": "export const a = 1;\n", "dist/out.js": "exports.out = 1;\n" }));
    const clean = getCacheKey(repo, OPTIONS);
    git(repo, "mv", "dist/out.js", "dist/renamed.js");
    expect(getCacheKey(repo, OPTIONS)).toBe(clean);
  });

  it("fingerprints a tracked file that was deleted from the working tree", () => {
    const repo = track(createRepo({ "a.ts": "export const a = 1;\n" }));
    const clean = getCacheKey(repo, OPTIONS);
    fs.rmSync(path.join(repo, "a.ts"));
    const deleted = getCacheKey(repo, OPTIONS);
    expect(deleted).not.toBe(clean);
    expect(getCacheKey(repo, OPTIONS)).toBe(deleted);
  });

  it("fingerprints a tracked file that was replaced by a directory", () => {
    const repo = track(createRepo({ "a.ts": "export const a = 1;\n" }));
    const clean = getCacheKey(repo, OPTIONS);
    fs.rmSync(path.join(repo, "a.ts"));
    fs.mkdirSync(path.join(repo, "a.ts"));
    fs.writeFileSync(path.join(repo, "a.ts/inner.ts"), "export const inner = 1;\n");
    const replaced = getCacheKey(repo, OPTIONS);
    expect(replaced).not.toBe(clean);
    expect(getCacheKey(repo, OPTIONS)).toBe(replaced);
  });

  it("falls back to an unknown-worktree marker when git cannot read its index", () => {
    const repo = track(createRepo({ "a.ts": "export const a = 1;\n" }));
    fs.writeFileSync(path.join(repo, ".git/index"), "not an index");
    expect(getCacheKey(repo, OPTIONS)).toBe(expectedKey("unknown-worktree"));
  });

  it("still produces a key when an untracked file cannot be read", () => {
    const repo = track(createRepo({ "a.ts": "export const a = 1;\n" }));
    const locked = path.join(repo, "locked.ts");
    fs.writeFileSync(locked, "export const locked = 1;\n");
    fs.chmodSync(locked, 0o000);
    expect(getCacheKey(repo, OPTIONS)).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("index directory facts", () => {
  const roots: string[] = [];

  function newRoot(): string {
    const root = writeProject({ "keep.ts": "export const keep = 1;\n" });
    roots.push(root);
    return root;
  }

  afterAll(() => {
    roots.forEach(removeProject);
  });

  it("leaves a legacy path that is a plain file untouched and warns about it", () => {
    const root = newRoot();
    const { canonicalDir, legacyDir } = getIndexDirs(root);
    fs.writeFileSync(legacyDir, "not a directory");

    const resolution = prepareIndexDirectory(root);
    expect(resolution.migration).toBe("none");
    expect(fs.statSync(legacyDir).isFile()).toBe(true);
    expect(fs.existsSync(canonicalDir)).toBe(false);
    expect(getCacheFacts(resolution).warnings).toEqual([
      `Legacy cache path exists but is not a directory and was left unchanged: ${legacyDir}`,
    ]);
  });

  it("migrates a legacy-only cache directory to the canonical name and keeps its contents", () => {
    const root = newRoot();
    const { canonicalDir, legacyDir } = getIndexDirs(root);
    fs.mkdirSync(legacyDir);
    fs.writeFileSync(path.join(legacyDir, "graph.json"), "{}");

    const resolution = prepareIndexDirectory(root);
    expect(resolution).toEqual({ activeDir: canonicalDir, canonicalDir, legacyDir, migration: "migrated-legacy" });
    expect(fs.existsSync(legacyDir)).toBe(false);
    expect(fs.readFileSync(path.join(canonicalDir, "graph.json"), "utf-8")).toBe("{}");
    expect(getCacheFacts(resolution)).toMatchObject({ migrated: true, warnings: [] });
  });

  it("keeps the canonical directory active and warns when a legacy one also exists", () => {
    const root = newRoot();
    const { canonicalDir, legacyDir } = getIndexDirs(root);
    fs.mkdirSync(canonicalDir);
    fs.mkdirSync(legacyDir);

    const resolution = prepareIndexDirectory(root);
    expect(resolution.migration).toBe("ignored-legacy");
    expect(fs.existsSync(legacyDir)).toBe(true);
    expect(getCacheFacts(resolution).warnings).toEqual([
      `Legacy cache directory exists but ${canonicalDir} is active: ${legacyDir}`,
    ]);
  });

  it("reports facts for a target without resolving or migrating anything", () => {
    const root = newRoot();
    const { canonicalDir, legacyDir } = getIndexDirs(root);

    expect(getCacheFactsForTarget(root)).toEqual({
      cacheDir: canonicalDir,
      legacyCacheDir: legacyDir,
      migrated: false,
      gitignoreUpdated: false,
      warnings: [],
    });
    expect(getCacheFactsForTarget(root, true).gitignoreUpdated).toBe(true);

    fs.mkdirSync(legacyDir);
    expect(getCacheFactsForTarget(root).warnings).toEqual([]);
    expect(fs.existsSync(canonicalDir)).toBe(false);

    fs.mkdirSync(canonicalDir);
    expect(getCacheFactsForTarget(root).warnings).toEqual([
      `Legacy cache directory exists but ${canonicalDir} is active: ${legacyDir}`,
    ]);
  });

  it("warns about a plain-file legacy path when reporting target facts", () => {
    const root = newRoot();
    const { legacyDir } = getIndexDirs(root);
    fs.writeFileSync(legacyDir, "not a directory");
    expect(getCacheFactsForTarget(root).warnings).toEqual([
      `Legacy cache path exists but is not a directory and was left unchanged: ${legacyDir}`,
    ]);
  });

  it("removes both cache directories and reports what it removed", () => {
    const root = newRoot();
    const { canonicalDir, legacyDir } = getIndexDirs(root);
    fs.mkdirSync(canonicalDir);
    fs.mkdirSync(legacyDir);

    expect(cleanIndexDirectories(root)).toEqual([canonicalDir, legacyDir]);
    expect(fs.existsSync(canonicalDir)).toBe(false);
    expect(fs.existsSync(legacyDir)).toBe(false);
    expect(cleanIndexDirectories(root)).toEqual([]);
  });
});

describe("graph persistence", () => {
  let project: string;
  let cacheDirs: string[];
  let graph: CodebaseGraph;

  beforeAll(() => {
    project = writeProject({
      "src/a.ts": "import { b } from \"./b\";\nexport function a(): number { return b(); }\n",
      "src/b.ts": "export function b(): number { return 1; }\n",
    });
    graph = analyzeProject(project);
    cacheDirs = [];
  });
  afterAll(() => {
    removeProject(project);
    cacheDirs.forEach(removeProject);
  });

  function newCacheDir(): string {
    const dir = writeProject({});
    cacheDirs.push(dir);
    return dir;
  }

  it("round-trips an analyzed graph with its head hash and cache key", () => {
    const dir = newCacheDir();
    exportGraph(graph, dir, "abc123", "key-1");
    const imported = importGraph(dir);
    expect(imported?.headHash).toBe("abc123");
    expect(imported?.cacheKey).toBe("key-1");
    expect(imported?.graph).toEqual(graph);
  });

  it("omits the cache key when none is given", () => {
    const dir = newCacheDir();
    exportGraph(graph, dir, "abc123");
    expect(importGraph(dir)?.cacheKey).toBeUndefined();
  });

  it("returns null when the cache is missing or incomplete", () => {
    const empty = newCacheDir();
    expect(importGraph(empty)).toBeNull();

    const partial = newCacheDir();
    exportGraph(graph, partial, "abc123");
    fs.rmSync(path.join(partial, "meta.json"));
    expect(importGraph(partial)).toBeNull();
  });

  it("fills in analysis facts that caches written by older versions lack", () => {
    const dir = newCacheDir();
    exportGraph(graph, dir, "abc123");
    const graphPath = path.join(dir, "graph.json");
    const persisted = readJsonObject(graphPath);
    const { stats } = persisted;
    if (!isRecord(stats)) throw new Error("graph.json has no stats object");
    const addedLater = new Set(["analysisMode", "callGraphPrecision", "fullProgramFileLimit"]);
    const olderStats = Object.fromEntries(Object.entries(stats).filter(([key]) => !addedLater.has(key)));
    fs.writeFileSync(graphPath, JSON.stringify({ ...persisted, stats: olderStats }));

    expect(importGraph(dir)?.graph.stats).toMatchObject({
      analysisMode: "full-program",
      callGraphPrecision: "type-resolved",
      fullProgramFileLimit: 1500,
    });
  });
});
