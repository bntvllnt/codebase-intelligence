import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Target } from "../../tools/verify-cli-real-targets.mjs";
import type { TempRepo } from "../helpers/temp-repo.js";
import { createTempRepo } from "../helpers/temp-repo.js";

export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

const createdDirs: string[] = [];

/** Create an empty real directory (symlinks resolved) that `removeTempDirs` deletes. */
export function makeTempDir(prefix = "cbi-real-"): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  createdDirs.push(dir);
  return dir;
}

/** Delete every directory made by `makeTempDir` since the last call. */
export function removeTempDirs(): void {
  for (const dir of createdDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
}

/** Write `files` (relative path to content) under `dir`, creating parent directories. */
export function writeFiles(dir: string, files: Readonly<Record<string, string>>): void {
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
}

/** Run git in `dir` without hooks, signing or user config. */
export function git(dir: string, ...args: string[]): string {
  return execFileSync("git", ["-C", dir, "-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", ...args], {
    encoding: "utf-8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

/** Write `files` into `dir`, then `git init` and stage them (no commit). */
export function initTrackedRepo(dir: string, files: Readonly<Record<string, string>>): string {
  fs.mkdirSync(dir, { recursive: true });
  writeFiles(dir, files);
  git(dir, "init", "-q");
  git(dir, "add", "-A", "-f");
  return dir;
}

/** `count` tracked TypeScript files named `f0.ts`, `f1.ts`, ... */
export function tsFiles(count: number, prefix = ""): Record<string, string> {
  const files: Record<string, string> = {};
  for (let i = 0; i < count; i += 1) files[`${prefix}f${i}.ts`] = `export const v${i} = ${i};\n`;
  return files;
}

/** Two-file project whose `src/install/index.ts` exports `upsertManagedBlock`, the default self-target symbol. */
export const tinyProjectFiles: Readonly<Record<string, string>> = {
  ".gitignore": "dist\n.codebase-intelligence\n",
  "src/install/index.ts":
    'import { helper } from "../util.js";\nexport function upsertManagedBlock(input: string): string {\n  return helper(input) + "x";\n}\n',
  "src/util.ts": "export function helper(input: string): string {\n  return input.trim();\n}\n",
};

/**
 * The package version of a project (this repository by default), which the tool expects the built CLI to report.
 * @param root - Project root holding the `package.json`.
 */
export function packageVersion(root: string = repoRoot): string {
  const manifest: unknown = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf-8"));
  if (typeof manifest !== "object" || manifest === null || !("version" in manifest) || typeof manifest.version !== "string") {
    throw new Error("package.json has no version");
  }
  return manifest.version;
}

/**
 * A committed project the tool can run from as its working directory: it has a package.json with the
 * real version, the default self-target file and symbol, and a `dist` link to the built CLI.
 */
export function createToolRoot(): TempRepo {
  const root = createTempRepo({
    ...tinyProjectFiles,
    "package.json": JSON.stringify({ name: "tool-root", version: packageVersion() }),
  });
  fs.symlinkSync(path.join(repoRoot, "dist"), path.join(root.dir, "dist"));
  return root;
}

/** Target with a configured file and symbol, so no discovery call is needed. */
export function configuredTarget(dir: string, overrides: Partial<Target> = {}): Target {
  return { name: "t", path: dir, file: "src/install/index.ts", symbol: "upsertManagedBlock", ...overrides };
}
