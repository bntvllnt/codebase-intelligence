import { execFileSync } from "child_process";
import fs from "fs";
import path from "path";

export interface CodeownersEntry {
  pattern: string;
  owners: string[];
}

export function normalizePath(filePath: string): string {
  return filePath.replace(/\\/g, "/");
}

function packageJsonName(pkgPath: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(pkgPath, "utf-8"));
    if (parsed && typeof parsed === "object" && "name" in parsed && typeof parsed.name === "string") {
      return parsed.name;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

/** The name of the nearest package.json at or above the file (within the root), else its folder path, else ".". */
export function packageNameFor(rootDir: string, file: string): string {
  let dir = path.dirname(path.resolve(rootDir, file));
  const root = path.resolve(rootDir);
  while (dir.startsWith(root)) {
    const pkgPath = path.join(dir, "package.json");
    if (fs.existsSync(pkgPath)) {
      return packageJsonName(pkgPath) ?? (normalizePath(path.relative(root, dir)) || ".");
    }
    if (dir === root) break;
    dir = path.dirname(dir);
  }
  return ".";
}

/** Entries from the first CODEOWNERS file found (root, .github or docs), without comments or ownerless lines. */
export function parseCodeowners(rootDir: string): CodeownersEntry[] {
  const candidates = ["CODEOWNERS", ".github/CODEOWNERS", "docs/CODEOWNERS"];
  const file = candidates.map((candidate) => path.join(rootDir, candidate)).find((candidate) => fs.existsSync(candidate));
  if (!file) return [];
  return fs.readFileSync(file, "utf-8")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#"))
    .map((line) => {
      const [pattern, ...owners] = line.split(/\s+/);
      return { pattern: normalizePath(pattern.replace(/^\//, "")), owners };
    })
    .filter((entry) => entry.owners.length > 0);
}

/** The owners of the last matching CODEOWNERS entry, or "unowned". */
export function codeownerFor(file: string, entries: readonly CodeownersEntry[]): string {
  let owner = "unowned";
  for (const entry of entries) {
    const pattern = entry.pattern.replace(/\*.*$/, "");
    if (entry.pattern === "*" || file.startsWith(pattern) || file === pattern) {
      owner = entry.owners.join(",");
    }
  }
  return owner;
}

/** Distinct git commit authors of the file; empty when git is missing or the path is untracked. */
export function blameAuthors(rootDir: string, file: string): Set<string> {
  try {
    const output = execFileSync("git", ["log", "--format=%an", "--", file], {
      cwd: rootDir,
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 10000,
    });
    return new Set(output.split("\n").map((line) => line.trim()).filter(Boolean));
  } catch {
    return new Set<string>();
  }
}
