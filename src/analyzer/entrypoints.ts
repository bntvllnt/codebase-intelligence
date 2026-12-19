import fs from "fs";
import path from "path";
import type { ParsedFile } from "../types/index.js";

interface PackageJsonShape {
  main?: unknown;
  module?: unknown;
  types?: unknown;
  typings?: unknown;
  bin?: unknown;
  exports?: unknown;
}

function inferRootDir(file: ParsedFile): string {
  const absolutePath = path.resolve(file.path);
  const relativePath = file.relativePath.split("/").join(path.sep);
  if (absolutePath.endsWith(relativePath)) {
    return absolutePath.slice(0, absolutePath.length - relativePath.length).replace(/[\\/]+$/, "");
  }
  return path.dirname(absolutePath);
}

function findPackageDirs(rootDir: string, parsedFiles: ParsedFile[]): Set<string> {
  const packageDirs = new Set<string>();
  const root = path.resolve(rootDir);

  for (const file of parsedFiles) {
    let current = path.dirname(path.resolve(file.path));
    while (current.startsWith(root)) {
      if (fs.existsSync(path.join(current, "package.json"))) packageDirs.add(current);
      if (current === root) break;
      current = path.dirname(current);
    }
  }

  return packageDirs;
}

function isPackageJsonShape(value: unknown): value is PackageJsonShape {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function readPackageJson(packageJsonPath: string): PackageJsonShape | null {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(packageJsonPath, "utf-8"));
    return isPackageJsonShape(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function collectEntryValue(value: unknown, entries: Set<string>): void {
  if (typeof value === "string") {
    if (value.length > 0 && !value.startsWith("#")) entries.add(value);
    return;
  }

  if (Array.isArray(value)) {
    for (const item of value) collectEntryValue(item, entries);
    return;
  }

  if (value && typeof value === "object") {
    for (const item of Object.values(value)) collectEntryValue(item, entries);
  }
}

function collectPackageEntryPaths(packageJson: PackageJsonShape): string[] {
  const entries = new Set<string>();
  collectEntryValue(packageJson.main, entries);
  collectEntryValue(packageJson.module, entries);
  collectEntryValue(packageJson.types, entries);
  collectEntryValue(packageJson.typings, entries);
  collectEntryValue(packageJson.bin, entries);
  collectEntryValue(packageJson.exports, entries);
  return [...entries];
}

function normalizePath(filePath: string): string {
  return filePath.replace(/\\/g, "/");
}

function stripKnownExtension(filePath: string): string {
  return filePath.replace(/\.(?:d\.)?(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/, "");
}

function isInsideDir(parent: string, child: string): boolean {
  const relative = path.relative(path.resolve(parent), path.resolve(child));
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

function entrypointCandidates(entry: string): string[] {
  const normalized = normalizePath(entry)
    .replace(/^[.]\//, "")
    .replace(/[?#].*$/, "");
  if (!normalized || normalized === ".") return ["index.ts", "index.tsx", "src/index.ts", "src/index.tsx"];

  const withoutExtension = stripKnownExtension(normalized);
  const candidates = new Set<string>([
    normalized,
    `${withoutExtension}.ts`,
    `${withoutExtension}.tsx`,
    path.posix.join(withoutExtension, "index.ts"),
    path.posix.join(withoutExtension, "index.tsx"),
  ]);

  for (const prefix of ["dist/", "build/", "lib/"]) {
    if (!withoutExtension.startsWith(prefix)) continue;
    const withoutPrefix = withoutExtension.slice(prefix.length);
    candidates.add(`${withoutPrefix}.ts`);
    candidates.add(`${withoutPrefix}.tsx`);
    candidates.add(path.posix.join(withoutPrefix, "index.ts"));
    candidates.add(path.posix.join(withoutPrefix, "index.tsx"));
    candidates.add(`src/${withoutPrefix}.ts`);
    candidates.add(`src/${withoutPrefix}.tsx`);
    candidates.add(path.posix.join("src", withoutPrefix, "index.ts"));
    candidates.add(path.posix.join("src", withoutPrefix, "index.tsx"));
  }

  return [...candidates];
}

function resolveEntrypointPath(
  rootDir: string,
  packageDir: string,
  entry: string,
  parsedPaths: Set<string>,
): string | null {
  for (const candidate of entrypointCandidates(entry)) {
    const absoluteCandidate = path.resolve(packageDir, candidate);
    if (!isInsideDir(rootDir, absoluteCandidate)) continue;

    const relativeCandidate = normalizePath(path.relative(rootDir, absoluteCandidate));
    if (parsedPaths.has(relativeCandidate)) return relativeCandidate;
  }

  return null;
}

function registerPackageEntrypoints(
  entrypoints: Map<string, string>,
  rootDir: string,
  packageDir: string,
  parsedPaths: Set<string>,
): void {
  const packageJsonPath = path.join(packageDir, "package.json");
  const packageJson = readPackageJson(packageJsonPath);
  if (!packageJson) return;

  for (const entry of collectPackageEntryPaths(packageJson)) {
    const matchedPath = resolveEntrypointPath(rootDir, packageDir, entry, parsedPaths);
    if (!matchedPath || entrypoints.has(matchedPath)) continue;
    const packageRelative = normalizePath(path.relative(rootDir, packageJsonPath));
    entrypoints.set(matchedPath, `${packageRelative}:${entry}`);
  }
}

/**
 * Maps each parsed file that a `package.json` points at (main, module, types, bin, exports) to the manifest and field that names it.
 * @param parsedFiles - Parsed files; the project root is inferred from the first one.
 * @returns Relative file path to `<package.json path>:<entry>`; the first manifest to claim a file wins.
 */
export function detectPackageEntrypoints(parsedFiles?: ParsedFile[]): Map<string, string> {
  const entrypoints = new Map<string, string>();
  if (!parsedFiles || parsedFiles.length === 0) return entrypoints;

  const rootDir = inferRootDir(parsedFiles[0]);
  if (!rootDir) return entrypoints;

  const parsedPaths = new Set(parsedFiles.map((file) => file.relativePath));
  for (const packageDir of findPackageDirs(rootDir, parsedFiles)) {
    registerPackageEntrypoints(entrypoints, rootDir, packageDir, parsedPaths);
  }

  return entrypoints;
}
