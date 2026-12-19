import fs from "fs";
import path from "path";
import { isGitignored, loadGitignorePatterns } from "./gitignore.js";

interface WalkState {
  rootDir: string;
  ignorePatterns: string[];
  visited: Set<string>;
  results: string[];
  accepts: (fileName: string) => boolean;
  followSymlinks: boolean;
}

function isTypeScriptSource(fileName: string): boolean {
  return fileName.endsWith(".ts") || fileName.endsWith(".tsx");
}

function followSymlink(state: WalkState, fullPath: string, fileName: string): void {
  try {
    const realTarget = fs.realpathSync(fullPath);
    const stat = fs.statSync(realTarget);
    if (stat.isDirectory()) {
      if (!state.visited.has(realTarget)) walkDir(state, fullPath);
    } else if (stat.isFile() && state.accepts(fileName)) {
      state.results.push(fullPath);
    }
  } catch {
    return;
  }
}

function walkDir(state: WalkState, dir: string): void {
  const realDir = fs.realpathSync(dir);
  if (state.visited.has(realDir)) return;
  state.visited.add(realDir);

  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (isGitignored(path.relative(state.rootDir, fullPath), state.ignorePatterns)) continue;

    if (entry.isSymbolicLink()) {
      if (state.followSymlinks) followSymlink(state, fullPath, entry.name);
    } else if (entry.isDirectory()) {
      walkDir(state, fullPath);
    } else if (entry.isFile() && state.accepts(entry.name)) {
      state.results.push(fullPath);
    }
  }
}

function walkFiles(rootDir: string, accepts: (fileName: string) => boolean, followSymlinks: boolean): string[] {
  const state: WalkState = {
    rootDir,
    ignorePatterns: loadGitignorePatterns(rootDir),
    visited: new Set<string>(),
    results: [],
    accepts,
    followSymlinks,
  };
  walkDir(state, rootDir);
  return state.results;
}

/** Absolute paths of `.ts`/`.tsx` sources under a directory (declaration files excluded), honouring gitignore and following symlinks once. */
export function findTypeScriptFiles(rootDir: string): string[] {
  return walkFiles(rootDir, isTypeScriptSource, true).filter((file) => !file.endsWith(".d.ts"));
}

/** Absolute paths of every `package.json` under a directory, honouring gitignore and not following symlinks. */
export function findPackageJsonFiles(rootDir: string): string[] {
  return walkFiles(rootDir, (fileName) => fileName === "package.json", false);
}
