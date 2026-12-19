import fs from "fs";
import path from "path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { parseCodebase } from "../../src/parser/index.js";
import { removeProject, writeProject } from "../helpers/temp-project.js";

function parsedPaths(root: string): string[] {
  return parseCodebase(root).map((file) => file.relativePath).sort();
}

describe("symbolic links during discovery", () => {
  let outside: string;
  let root: string;
  const PAIRS = 8;

  beforeAll(() => {
    outside = writeProject({ "ext/e.ts": "export const e = 1;\n", "notes.txt": "plain text\n" });
    root = writeProject({ "main.ts": "export const m = 1;\n" });
    fs.symlinkSync(path.join(outside, "ext"), path.join(root, "linked-dir"));
    fs.symlinkSync(path.join(outside, "ext/e.ts"), path.join(root, "linked-file.ts"));
    fs.symlinkSync(path.join(outside, "notes.txt"), path.join(root, "linked-notes.ts.txt"));
    fs.symlinkSync(path.join(root, "gone.ts"), path.join(root, "dangling.ts"));
    fs.symlinkSync(root, path.join(root, "loop"));

    for (let i = 0; i < PAIRS; i++) {
      const real = path.join(root, `real${i}`);
      const alias = path.join(root, `alias${i}`);
      if (i % 2 === 0) fs.symlinkSync(real, alias);
      fs.mkdirSync(real);
      fs.writeFileSync(path.join(real, "f.ts"), `export const f${i} = ${i};\n`);
      if (i % 2 === 1) fs.symlinkSync(real, alias);
    }
  });
  afterAll(() => {
    removeProject(root);
    removeProject(outside);
  });

  it("follows links to directories and TypeScript files outside the root", () => {
    const found = parsedPaths(root);
    expect(found).toContain("linked-dir/e.ts");
    expect(found).toContain("linked-file.ts");
    expect(found).toContain("main.ts");
  });

  it("ignores links to other file types, dangling links and links back to the root", () => {
    const found = parsedPaths(root);
    expect(found.filter((file) => file.includes("notes") || file.includes("dangling") || file.startsWith("loop"))).toEqual([]);
  });

  it("visits a directory reachable both directly and through a link exactly once", () => {
    const found = parsedPaths(root);
    for (let i = 0; i < PAIRS; i++) {
      const copies = found.filter((file) => file === `real${i}/f.ts` || file === `alias${i}/f.ts`);
      expect(copies, `pair ${i}`).toHaveLength(1);
    }
  });
});

describe("project configuration edge cases", () => {
  const roots: string[] = [];

  function project(files: Record<string, string>): string {
    const root = writeProject(files);
    roots.push(root);
    return root;
  }

  afterAll(() => {
    roots.forEach(removeProject);
  });

  it("treats a tsconfig without path mappings as having no aliases", () => {
    const root = project({
      "tsconfig.json": JSON.stringify({ compilerOptions: { strict: true } }),
      "a.ts": "import { b } from \"./b\";\nexport const a = b;\n",
      "b.ts": "export const b = 1;\n",
    });
    const a = parseCodebase(root).find((file) => file.relativePath === "a.ts");
    expect(a?.imports.map((imported) => imported.resolvedFrom)).toEqual(["b.ts"]);
  });

  it("keeps parsing when a path mapping has no target list", () => {
    const root = project({
      "tsconfig.json": JSON.stringify({ compilerOptions: { paths: { "@broken": null } } }),
      "a.ts": "import { b } from \"./b\";\nexport const a = b;\n",
      "b.ts": "export const b = 1;\n",
    });
    const a = parseCodebase(root).find((file) => file.relativePath === "a.ts");
    expect(a?.imports.map((imported) => imported.resolvedFrom)).toEqual(["b.ts"]);
  });

  it("ignores .gitignore lines that are only separators and still honours real patterns", () => {
    const root = project({
      ".gitignore": "/\n\\\n# a comment\nskipme.ts\n",
      "keep.ts": "export const keep = 1;\n",
      "skipme.ts": "export const skipped = 1;\n",
    });
    expect(parsedPaths(root)).toEqual(["keep.ts"]);
  });

  it("resolves path aliases written with a .js extension to TypeScript and TSX sources", () => {
    const root = project({
      "tsconfig.json": JSON.stringify({ compilerOptions: { baseUrl: ".", paths: { "@/*": ["src/*"] } } }),
      "app.ts": "import { b } from \"@/b.js\";\nimport { c } from \"@/c.js\";\nexport const app = [b, c];\n",
      "src/b.ts": "export const b = 1;\n",
      "src/c.tsx": "export const c = 2;\n",
    });
    const app = parseCodebase(root).find((file) => file.relativePath === "app.ts");
    expect(app?.imports.map((imported) => imported.resolvedFrom)).toEqual(["src/b.ts", "src/c.tsx"]);
  });

  it("resolves imports written with a .js extension to the TypeScript source", () => {
    const root = project({
      "a.ts": "import { b } from \"./b.js\";\nexport const a = b;\n",
      "b.ts": "export const b = 1;\n",
    });
    const a = parseCodebase(root).find((file) => file.relativePath === "a.ts");
    expect(a?.imports.map((imported) => imported.resolvedFrom)).toEqual(["b.ts"]);
  });
});

describe("unreadable sources", () => {
  let root: string;
  let lockedIsUnreadable: boolean;

  beforeAll(() => {
    root = writeProject({ "ok.ts": "export const ok = 1;\n", "locked.ts": "export const locked = 1;\n" });
    const locked = path.join(root, "locked.ts");
    fs.chmodSync(locked, 0o000);
    try {
      fs.readFileSync(locked);
      lockedIsUnreadable = false;
    } catch {
      lockedIsUnreadable = true;
    }
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });
  afterAll(() => {
    fs.chmodSync(path.join(root, "locked.ts"), 0o644);
    removeProject(root);
  });

  it("leaves a file the compiler cannot open out of the type-checked parse", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect(parsedPaths(root)).toEqual(lockedIsUnreadable ? ["ok.ts"] : ["locked.ts", "ok.ts"]);
    expect(warn).not.toHaveBeenCalled();
  });

  it("warns about a file it cannot read in syntax-only mode and keeps the others", () => {
    vi.stubEnv("CBI_FULL_PROGRAM_FILE_LIMIT", "1");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect(parsedPaths(root)).toEqual(lockedIsUnreadable ? ["ok.ts"] : ["locked.ts", "ok.ts"]);
    expect(warn.mock.calls.map(([message]: unknown[]): unknown => message)).toEqual(lockedIsUnreadable ? ["Skipped locked.ts: parse error"] : []);
  });
});
