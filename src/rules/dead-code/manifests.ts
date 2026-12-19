import fs from "node:fs";
import { builtinModules } from "node:module";
import path from "node:path";
import type { RuleContext } from "../engine.js";
import type { DependencyUse } from "./dependency-uses.js";
import { normalizePath } from "./paths.js";

export type DependencySection = "dependencies" | "optionalDependencies" | "peerDependencies" | "devDependencies";

export interface DependencyDeclaration {
  name: string;
  section: DependencySection;
  line: number;
}

export interface PackageManifest {
  relPath: string;
  dir: string;
  name: string | null;
  source: string;
  data: Record<string, unknown>;
  declarations: Map<string, DependencyDeclaration>;
}

export const BUILTIN_PACKAGES = new Set([
  ...builtinModules,
  ...builtinModules.map((moduleName) => `node:${moduleName}`),
]);

const DEPENDENCY_SECTIONS: DependencySection[] = [
  "dependencies",
  "optionalDependencies",
  "peerDependencies",
  "devDependencies",
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function lineOfNeedle(source: string, needle: string): number {
  const index = source.indexOf(needle);
  if (index < 0) return 1;
  return source.slice(0, index).split(/\r?\n/).length;
}

function collectDependencyDeclarations(source: string, data: Record<string, unknown>): Map<string, DependencyDeclaration> {
  const declarations = new Map<string, DependencyDeclaration>();

  for (const section of DEPENDENCY_SECTIONS) {
    const sectionValue = data[section];
    if (!isRecord(sectionValue)) continue;
    for (const [name, value] of Object.entries(sectionValue)) {
      if (typeof value !== "string") continue;
      declarations.set(name, { name, section, line: lineOfNeedle(source, `"${name}"`) });
    }
  }

  return declarations;
}

function readPackageJson(rootDir: string, relPath: string): PackageManifest | null {
  try {
    const source = fs.readFileSync(path.join(rootDir, relPath), "utf-8");
    const parsed: unknown = JSON.parse(source);
    if (!isRecord(parsed)) return null;
    const dir = path.posix.dirname(relPath);
    return {
      relPath,
      dir: dir === "." ? "" : dir,
      name: typeof parsed.name === "string" ? parsed.name : null,
      source,
      data: parsed,
      declarations: collectDependencyDeclarations(source, parsed),
    };
  } catch {
    return null;
  }
}

function syntheticRootManifest(): PackageManifest {
  return {
    relPath: "package.json",
    dir: "",
    name: null,
    source: "{}",
    data: {},
    declarations: new Map(),
  };
}

function manifestPaths(ctx: RuleContext, hasRootManifest: boolean): string[] {
  const relPaths = new Set<string>();
  if (hasRootManifest) relPaths.add("package.json");

  for (const file of ctx.fileRelPaths) {
    let dir = path.posix.dirname(normalizePath(file));
    while (dir !== ".") {
      const relPath = `${dir}/package.json`;
      if (fs.existsSync(path.join(ctx.rootDir, relPath))) relPaths.add(relPath);
      const parent = path.posix.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }

  return [...relPaths].sort((left, right) => left.localeCompare(right));
}

/** Every package.json that owns a parsed file; a synthetic empty root manifest stands in when the root has none. */
export function collectPackageManifests(ctx: RuleContext): PackageManifest[] {
  const hasRootManifest = fs.existsSync(path.join(ctx.rootDir, "package.json"));
  const manifests = manifestPaths(ctx, hasRootManifest)
    .map((relPath) => readPackageJson(ctx.rootDir, relPath))
    .filter((manifest): manifest is PackageManifest => manifest !== null);

  if (hasRootManifest) return manifests;
  return [syntheticRootManifest(), ...manifests];
}

function manifestForFile(file: string, manifests: PackageManifest[]): PackageManifest {
  const normalizedFile = normalizePath(file);
  let best = manifests[0];
  for (const manifest of manifests) {
    if (manifest.dir === "") {
      best = manifest;
      continue;
    }
    if (normalizedFile === manifest.dir || normalizedFile.startsWith(`${manifest.dir}/`)) {
      if (manifest.dir.length > best.dir.length) best = manifest;
    }
  }
  return best;
}

/** Group external-package uses by the nearest owning manifest, then by package name. */
export function groupUsesByManifest(
  uses: DependencyUse[],
  manifests: PackageManifest[],
): Map<PackageManifest, Map<string, DependencyUse[]>> {
  const grouped = new Map<PackageManifest, Map<string, DependencyUse[]>>();
  for (const use of uses) {
    if (BUILTIN_PACKAGES.has(use.packageName)) continue;
    const manifest = manifestForFile(use.file, manifests);
    const scoped = grouped.get(manifest) ?? new Map<string, DependencyUse[]>();
    const existing = scoped.get(use.packageName) ?? [];
    existing.push(use);
    scoped.set(use.packageName, existing);
    grouped.set(manifest, scoped);
  }
  return grouped;
}
