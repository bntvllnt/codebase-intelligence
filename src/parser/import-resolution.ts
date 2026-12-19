import path from "path";
import type { ParsedFile } from "../types/index.js";
import { expandAlias, type PathAlias } from "./path-aliases.js";

function resolveModulePath(fromDir: string, importPath: string, knownFiles: ReadonlySet<string>): string | null {
  const base = path.resolve(fromDir, importPath);
  const strippedBase = base.endsWith(".js") ? base.slice(0, -3) : base;

  const candidates = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    path.join(base, "index.ts"),
    path.join(base, "index.tsx"),
    `${strippedBase}.ts`,
    `${strippedBase}.tsx`,
    path.join(strippedBase, "index.ts"),
    path.join(strippedBase, "index.tsx"),
  ];

  return candidates.find((candidate) => knownFiles.has(candidate)) ?? null;
}

/**
 * Set `resolvedFrom` on every import to the root-relative path of the parsed file it points at
 * (mapping `.js` specifiers to `.ts` and directories to `index.ts`); unresolved imports keep their specifier.
 * Mutates and returns the given files.
 */
export function resolveImportPaths(files: ParsedFile[], rootDir: string, aliases: PathAlias[]): ParsedFile[] {
  const knownFiles = new Set(files.map((file) => file.path));

  for (const file of files) {
    for (const imp of file.imports) {
      const expandedPath = expandAlias(imp.from, aliases, rootDir);
      const fromDir = expandedPath ? rootDir : path.dirname(file.path);
      const resolved = resolveModulePath(fromDir, expandedPath ?? imp.from, knownFiles);
      imp.resolvedFrom = resolved ? path.relative(rootDir, resolved) : imp.from;
    }
  }

  return files;
}
