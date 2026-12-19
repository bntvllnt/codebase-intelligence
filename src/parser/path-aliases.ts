import ts from "typescript";
import path from "path";
import fs from "fs";
import { findPackageJsonFiles } from "./file-discovery.js";

export interface PathAlias {
  pattern: string;
  prefix: string;
  baseDir: string;
  exact: boolean;
}

interface TsconfigShape {
  compilerOptions?: { paths?: Record<string, string[]>; baseUrl?: string };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function sortAliasesBySpecificity(aliases: PathAlias[]): PathAlias[] {
  return aliases.sort((left, right) => {
    if (left.exact !== right.exact) return left.exact ? -1 : 1;
    return right.prefix.length - left.prefix.length;
  });
}

function tsconfigAlias(rootDir: string, baseUrl: string, pattern: string, firstTarget: string): PathAlias {
  const exact = !pattern.includes("*");
  const prefix = exact ? pattern : pattern.replace(/\*$/, "");
  const target = exact ? firstTarget : firstTarget.replace(/\*$/, "");
  return { pattern, prefix, baseDir: path.resolve(rootDir, baseUrl, target), exact };
}

/** Aliases from `compilerOptions.paths`; a missing or malformed tsconfig yields none. */
function loadTsconfigPaths(rootDir: string): PathAlias[] {
  const tsconfigPath = path.join(rootDir, "tsconfig.json");
  if (!fs.existsSync(tsconfigPath)) return [];

  const aliases: PathAlias[] = [];
  try {
    const result = ts.readConfigFile(tsconfigPath, (file) => fs.readFileSync(file, "utf-8"));
    if (result.error) return aliases;

    const config = result.config as TsconfigShape;
    const paths = config.compilerOptions?.paths;
    if (!paths) return aliases;

    const baseUrl = config.compilerOptions?.baseUrl ?? ".";
    for (const [pattern, targets] of Object.entries(paths)) {
      if (targets.length > 0) aliases.push(tsconfigAlias(rootDir, baseUrl, pattern, targets[0]));
    }
  } catch {
    return aliases;
  }
  return aliases;
}

function resolveExistingModulePath(basePath: string): string | null {
  const candidates = [
    basePath,
    `${basePath}.ts`,
    `${basePath}.tsx`,
    basePath.endsWith(".js") ? basePath.slice(0, -3) + ".ts" : "",
    basePath.endsWith(".js") ? basePath.slice(0, -3) + ".tsx" : "",
    path.join(basePath, "index.ts"),
    path.join(basePath, "index.tsx"),
  ].filter(Boolean);

  return candidates.find((candidate) => fs.existsSync(candidate)) ?? null;
}

function workspacePackageAliases(packageJsonPath: string): PathAlias[] {
  try {
    const pkg: unknown = JSON.parse(fs.readFileSync(packageJsonPath, "utf-8"));
    if (!isRecord(pkg) || typeof pkg.name !== "string" || pkg.name.length === 0) return [];

    const sourceDir = path.join(path.dirname(packageJsonPath), "src");
    if (!fs.existsSync(sourceDir)) return [];

    const aliases: PathAlias[] = [];
    const sourceIndex = resolveExistingModulePath(path.join(sourceDir, "index"));
    if (sourceIndex) aliases.push({ pattern: pkg.name, prefix: pkg.name, baseDir: sourceIndex, exact: true });
    aliases.push({ pattern: `${pkg.name}/*`, prefix: `${pkg.name}/`, baseDir: sourceDir, exact: false });
    return aliases;
  } catch {
    return [];
  }
}

/** Import aliases of a project: tsconfig `paths` plus every workspace package that has a `src/` directory, most specific first. */
export function loadPathAliases(rootDir: string): PathAlias[] {
  const workspaceAliases = findPackageJsonFiles(rootDir).flatMap(workspacePackageAliases);
  return sortAliasesBySpecificity([...loadTsconfigPaths(rootDir), ...workspaceAliases]);
}

/** The first alias (in specificity order) that matches an import specifier. */
export function findMatchingAlias(importPath: string, aliases: PathAlias[]): PathAlias | undefined {
  return aliases.find((alias) => alias.exact ? importPath === alias.pattern : importPath.startsWith(alias.prefix));
}

/** Rewrite an aliased specifier as a root-relative path (`./...`), or null when no alias matches. */
export function expandAlias(importPath: string, aliases: PathAlias[], rootDir: string): string | null {
  const alias = findMatchingAlias(importPath, aliases);
  if (!alias) return null;

  const rest = alias.exact ? "" : importPath.slice(alias.prefix.length);
  const absolute = alias.exact ? alias.baseDir : path.join(alias.baseDir, rest);
  return "./" + path.relative(rootDir, absolute);
}
