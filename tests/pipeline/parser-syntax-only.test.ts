import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { parseCodebase } from "../../src/parser/index.js";
import type { ParsedFile } from "../../src/types/index.js";
import { removeProject, writeProject } from "../helpers/temp-project.js";

function fileNamed(files: ParsedFile[], relativePath: string): ParsedFile {
  const found = files.find((file) => file.relativePath === relativePath);
  if (!found) throw new Error(`parsed output has no ${relativePath}`);
  return found;
}

function signatureOf(file: ParsedFile, exportName: string): string | undefined {
  return file.exports.find((exported) => exported.name === exportName)?.typeFacts?.signature;
}

describe("syntax-only parsing of unusual declarations", () => {
  let root: string;
  let files: ParsedFile[];

  beforeAll(() => {
    vi.stubEnv("CBI_FULL_PROGRAM_FILE_LIMIT", "1");
    root = writeProject({
      "view.tsx": "export const View = () => <div />;\n",
      "shapes.ts": [
        "export namespace Ns { export const x = 1; }",
        "export const { p, q } = { p: 1, q: 2 };",
        "export * as star from \"./plain\";",
        "export * from \"./plain\";",
        "export function over(a: string): void;",
        "export function over(a: number): void;",
        "export function over(a: unknown): void {}",
        "export default function () {}",
        "export function untyped(a, { b, c }: { b: number; c: number }, d = 1) { return a; }",
        "export function gen<T = string>(a: T): T { return a; }",
      ].join("\n"),
      "plain.ts": "export const plain = 1;\n",
      "anon-class.ts": "export default class {}\n",
      "kinds.ts": "export enum Kind { A }\nexport interface Shape {}\nexport type Alias = string;\n",
    });
    files = parseCodebase(root);
  });
  afterAll(() => {
    vi.unstubAllEnvs();
    removeProject(root);
  });

  it("parses every file as syntax-only, including .tsx sources", () => {
    expect(new Set(files.map((file) => file.analysisMode))).toEqual(new Set(["ast-only"]));
    expect(fileNamed(files, "view.tsx").exports.map((exported) => exported.name)).toEqual(["View"]);
  });

  it("lists exported declarations in source order, skipping namespaces and destructured bindings", () => {
    const names = fileNamed(files, "shapes.ts").exports.map((exported) => [exported.name, exported.type]);
    expect(names).toEqual([
      ["*", "variable"],
      ["over", "function"],
      ["default", "function"],
      ["untyped", "function"],
      ["gen", "function"],
    ]);
  });

  it("reports overloaded functions once, as export and as symbol", () => {
    const shapes = fileNamed(files, "shapes.ts");
    expect(shapes.exports.filter((exported) => exported.name === "over")).toHaveLength(1);
    expect(shapes.symbols?.filter((symbol) => symbol.name === "over")).toHaveLength(1);
    expect(signatureOf(shapes, "over")).toBe("over(a: string): void");
  });

  it("reads parameter facts from annotations, falling back to unknown and keeping destructured names", () => {
    const shapes = fileNamed(files, "shapes.ts");
    expect(signatureOf(shapes, "untyped")).toBe("untyped(a: unknown, { b, c }: { b: number; c: number }, d?: unknown): unknown");
    expect(signatureOf(shapes, "gen")).toBe("gen<T = string>(a: T): T");
    expect(signatureOf(shapes, "default")).toBe("default(): unknown");
  });

  it("records a namespace re-export without symbols next to a star re-export", () => {
    const reExports = fileNamed(files, "shapes.ts").imports.map((imported) => [imported.from, imported.resolvedFrom, imported.symbols]);
    expect(reExports).toEqual([
      ["./plain", "plain.ts", []],
      ["./plain", "plain.ts", ["*"]],
    ]);
  });

  it("names an anonymous default class and reads enum, interface and type exports", () => {
    expect(fileNamed(files, "anon-class.ts").exports).toMatchObject([{ name: "default", type: "class", isDefault: true }]);
    expect(fileNamed(files, "kinds.ts").exports.map((exported) => [exported.name, exported.type])).toEqual([
      ["Kind", "enum"],
      ["Shape", "interface"],
      ["Alias", "type"],
    ]);
  });
});

describe("syntax-only parsing of malformed declarations", () => {
  let root: string;

  beforeAll(() => {
    vi.stubEnv("CBI_FULL_PROGRAM_FILE_LIMIT", "1");
    root = writeProject({
      "broken.ts": "export class {}\nexport const ok = 1;\n",
      "other.ts": "export const other = 1;\n",
    });
  });
  afterAll(() => {
    vi.unstubAllEnvs();
    removeProject(root);
  });

  it("keeps parsing the rest of a file whose exported class has no name", () => {
    const exportsOfBroken = fileNamed(parseCodebase(root), "broken.ts").exports.map((exported) => [exported.name, exported.type]);
    expect(exportsOfBroken).toEqual([
      ["default", "class"],
      ["ok", "variable"],
    ]);
  });
});
