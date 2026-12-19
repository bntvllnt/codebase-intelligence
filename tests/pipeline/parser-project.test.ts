import { execFileSync } from "child_process";
import fs from "fs";
import path from "path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseCodebase } from "../../src/parser/index.js";
import type { ParsedFile } from "../../src/types/index.js";
import { removeProject, writeProject } from "../helpers/temp-project.js";

function fileNamed(files: ParsedFile[], relativePath: string): ParsedFile {
  const found = files.find((file) => file.relativePath === relativePath);
  if (!found) throw new Error(`parsed output has no ${relativePath}`);
  return found;
}

function git(cwd: string, ...args: string[]): void {
  execFileSync(
    "git",
    ["-c", "user.name=fixture", "-c", "user.email=fixture@users.noreply.github.com", "-c", "commit.gpgsign=false", ...args],
    { cwd, stdio: "ignore" },
  );
}

describe("test file matching", () => {
  let root: string;
  let files: ParsedFile[];

  beforeAll(() => {
    const source = "export const value = 1;\n";
    root = writeProject({
      "src/a.ts": source,
      "src/a.test.ts": source,
      "src/b.ts": source,
      "src/b.spec.ts": source,
      "src/c.ts": source,
      "src/__tests__/c.ts": source,
      "src/d.ts": source,
      "src/tests/d.test.ts": source,
      "src/e.ts": source,
      "lib/x.ts": source,
      "lib/tests/only.test.ts": source,
      "solo/z.ts": source,
    });
    files = parseCodebase(root);
  });
  afterAll(() => {
    removeProject(root);
  });

  it.each([
    ["src/a.ts", "src/a.test.ts"],
    ["src/b.ts", "src/b.spec.ts"],
    ["src/c.ts", "src/__tests__/c.ts"],
    ["src/d.ts", "src/tests/d.test.ts"],
  ])("links %s to its same-name test %s", (source, test) => {
    const parsed = fileNamed(files, source);
    expect(parsed.testFile).toBe(test);
    expect(parsed.isTestFile).toBe(false);
  });

  it("falls back to the only test in the sibling tests/ directory when no name matches", () => {
    expect(fileNamed(files, "src/e.ts").testFile).toBe("src/tests/d.test.ts");
    expect(fileNamed(files, "lib/x.ts").testFile).toBe("lib/tests/only.test.ts");
  });

  it("leaves files without any test unlinked", () => {
    expect(fileNamed(files, "solo/z.ts").testFile).toBeUndefined();
  });

  it("flags test files by name or __tests__ location and never links them to a test", () => {
    const testPaths = ["src/a.test.ts", "src/b.spec.ts", "src/__tests__/c.ts", "src/tests/d.test.ts", "lib/tests/only.test.ts"];
    for (const testPath of testPaths) {
      const parsed = fileNamed(files, testPath);
      expect(parsed.isTestFile, testPath).toBe(true);
      expect(parsed.testFile, testPath).toBeUndefined();
    }
  });
});

describe("git churn", () => {
  let repo: string;
  let plain: string;

  beforeAll(() => {
    const files = { "a.ts": "export const a = 1;\n", "b.ts": "export const b = 1;\n" };
    repo = writeProject(files);
    plain = writeProject(files);
    git(repo, "init", "-q", "-b", "main");
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "first");
    fs.writeFileSync(path.join(repo, "a.ts"), "export const a = 2;\n");
    git(repo, "commit", "-q", "-am", "second");
  });
  afterAll(() => {
    removeProject(repo);
    removeProject(plain);
  });

  it("counts the commits that touched each file", () => {
    const files = parseCodebase(repo);
    expect(fileNamed(files, "a.ts").churn).toBe(2);
    expect(fileNamed(files, "b.ts").churn).toBe(1);
  });

  it("reports zero churn outside a git repository", () => {
    expect(parseCodebase(plain).map((file) => file.churn)).toEqual([0, 0]);
  });
});

describe("unreadable project configuration", () => {
  let root: string;

  beforeAll(() => {
    root = writeProject({
      "tsconfig.json": "{ \"compilerOptions\": { \"paths\": ",
      "package.json": "{ not json",
      "packages/nameless/package.json": "{ \"version\": \"1.0.0\" }",
      "packages/no-src/package.json": "{ \"name\": \"@scope/no-src\" }",
      "src/main.ts": "import { helper } from \"./helper\";\nexport const value = helper();\n",
      "src/helper.ts": "export function helper(): number { return 1; }\n",
    });
  });
  afterAll(() => {
    removeProject(root);
  });

  it("still parses and resolves relative imports", () => {
    const main = fileNamed(parseCodebase(root), "src/main.ts");
    expect(main.imports.map((imp) => imp.resolvedFrom)).toEqual(["src/helper.ts"]);
  });

  it("ignores tsconfig path entries without targets", () => {
    const withEmptyTargets = writeProject({
      "tsconfig.json": JSON.stringify({ compilerOptions: { baseUrl: "src", paths: { "@lib/*": ["lib/*"], "@empty/*": [] } } }),
      "src/lib/util.ts": "export const util = 1;\n",
      "src/main.ts": "import { util } from \"@lib/util\";\nimport { gone } from \"@empty/gone\";\nexport const both = [util, gone];\n",
    });
    try {
      const main = fileNamed(parseCodebase(withEmptyTargets), "src/main.ts");
      expect(main.imports.map((imp) => imp.from)).toEqual(["@lib/util"]);
      expect(main.imports[0].resolvedFrom).toBe("src/lib/util.ts");
    } finally {
      removeProject(withEmptyTargets);
    }
  });
});
