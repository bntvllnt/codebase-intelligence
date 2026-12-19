import path from "path";
import type { ParsedFile } from "../types/index.js";

function isTestPath(relativePath: string): boolean {
  return relativePath.includes(".test.") || relativePath.includes(".spec.") || relativePath.includes("__tests__/");
}

function isNamedTestFile(relativePath: string): boolean {
  return relativePath.includes(".test.") || relativePath.includes(".spec.");
}

/** Test files that live in a `tests/` or `__tests__/` subdirectory, keyed by the directory that contains that subdirectory. */
function indexTestDirectories(files: ParsedFile[]): Map<string, string[]> {
  const byParentDir = new Map<string, string[]>();
  for (const file of files) {
    if (!isNamedTestFile(file.relativePath)) continue;
    const dir = path.dirname(file.relativePath);
    const dirName = path.basename(dir);
    if (dirName !== "tests" && dirName !== "__tests__") continue;

    const parentDir = path.dirname(dir);
    const siblings = byParentDir.get(parentDir) ?? [];
    siblings.push(file.relativePath);
    byParentDir.set(parentDir, siblings);
  }
  return byParentDir;
}

function testCandidates(relativePath: string): string[] {
  const ext = path.extname(relativePath);
  const stem = relativePath.slice(0, -ext.length);
  const dir = path.dirname(relativePath);
  const name = path.basename(stem);
  return [
    `${stem}.test${ext}`,
    `${stem}.spec${ext}`,
    `${stem}.test.ts`,
    `${stem}.spec.ts`,
    path.join(dir, "__tests__", `${name}${ext}`),
    path.join(dir, "__tests__", `${name}.test${ext}`),
    path.join(dir, "tests", `${name}.test${ext}`),
    path.join(dir, "tests", `${name}.spec${ext}`),
    path.join(dir, "tests", `${name}.test.ts`),
    path.join(dir, "tests", `${name}.spec.ts`),
  ];
}

function findTestFile(
  file: ParsedFile,
  known: ReadonlySet<string>,
  testDirectories: ReadonlyMap<string, string[]>,
): string | undefined {
  const byName = testCandidates(file.relativePath).find((candidate) => known.has(candidate));
  return byName ?? testDirectories.get(path.dirname(file.relativePath))?.[0];
}

/**
 * Flag test files and link each source file to its test (same-name sibling, `__tests__/` or `tests/` entry,
 * else the first test in its `tests/` directory). Mutates and returns the given files.
 */
export function matchTestFiles(files: ParsedFile[]): ParsedFile[] {
  const known = new Set(files.map((file) => file.relativePath));
  const testDirectories = indexTestDirectories(files);

  for (const file of files) {
    file.isTestFile = isTestPath(file.relativePath);
    if (file.isTestFile) continue;

    const testFile = findTestFile(file, known, testDirectories);
    if (testFile !== undefined) file.testFile = testFile;
  }

  return files;
}
