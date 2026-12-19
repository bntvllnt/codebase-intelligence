import fs from "fs";
import path from "path";

const BUILT_IN_IGNORE_PATTERNS = [
  ".git",
  "node_modules",
  ".codebase-intelligence",
  ".code-visualizer",
  ".next",
  "dist",
  "coverage",
  ".turbo",
  ".cache",
  ".worktrees",
  ".claude/worktrees",
];

function readGitignoreLines(dir: string): string[] {
  const gitignorePath = path.join(dir, ".gitignore");
  if (!fs.existsSync(gitignorePath)) return [];

  return fs.readFileSync(gitignorePath, "utf-8")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"));
}

/** Built-in ignores plus the `.gitignore` lines of the root and each parent directory up to the git root. */
export function loadGitignorePatterns(rootDir: string): string[] {
  const patterns = [...BUILT_IN_IGNORE_PATTERNS];
  let current = path.resolve(rootDir);

  for (;;) {
    patterns.push(...readGitignoreLines(current));

    const parent = path.dirname(current);
    if (fs.existsSync(path.join(current, ".git")) || parent === current) break;
    current = parent;
  }

  return patterns;
}

function matchesSegmentSequence(patternSegments: string[], pathSegments: string[]): boolean {
  for (let index = 0; index <= pathSegments.length - patternSegments.length; index += 1) {
    if (patternSegments.every((segment, offset) => pathSegments[index + offset] === segment)) return true;
  }
  return false;
}

function matchesPattern(pattern: string, normalizedPath: string, pathSegments: string[]): boolean {
  const clean = pattern.replaceAll("\\", "/").replace(/\/+$/, "");
  if (!clean) return false;

  const isPathPrefix = normalizedPath === clean || normalizedPath.startsWith(`${clean}/`);
  if (clean.includes("/")) return matchesSegmentSequence(clean.split("/"), pathSegments) || isPathPrefix;
  return pathSegments.includes(clean) || isPathPrefix;
}

/** True when a root-relative path matches any ignore pattern, as a whole path, a prefix, or a run of path segments. */
export function isGitignored(relativePath: string, patterns: string[]): boolean {
  const normalizedPath = relativePath.split(path.sep).join("/");
  const pathSegments = normalizedPath.split("/");
  return patterns.some((pattern) => matchesPattern(pattern, normalizedPath, pathSegments));
}
