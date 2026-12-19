import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { buildGraph } from "../../src/graph/index.js";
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

afterEach(() => {
  vi.restoreAllMocks();
});

describe("type-checked parsing of unusual declarations", () => {
  let root: string;
  let files: ParsedFile[];

  beforeAll(() => {
    root = writeProject({
      "script.ts": "console.log(1);\n",
      "shapes.ts": [
        "export { missing } from \"./nowhere\";",
        "export function gen<T = string>(a: T): T { return a; }",
        "export function untyped(a, { b, c }: { b: number; c: number }) { return a; }",
        "export function withThis(this: Date, a: string): string { return a; }",
        "export const literal = { m() { return helper(); } };",
        "export const Expr = class { m() { return helper(); } };",
        "function helper(): number { return 1; }",
      ].join("\n"),
    });
    files = parseCodebase(root);
  });
  afterAll(() => {
    removeProject(root);
  });

  it("gives a file that is not a module no exports and no symbols", () => {
    expect(fileNamed(files, "script.ts")).toMatchObject({ exports: [], symbols: [] });
  });

  it("drops a re-export whose target cannot be resolved but keeps the import record", () => {
    const shapes = fileNamed(files, "shapes.ts");
    expect(shapes.exports.map((exported) => exported.name)).toEqual(["gen", "untyped", "withThis", "literal", "Expr"]);
    expect(shapes.imports.map((imported) => [imported.from, imported.symbols])).toEqual([["./nowhere", ["missing"]]]);
  });

  it("resolves generics with defaults, untyped and destructured parameters through the checker", () => {
    const shapes = fileNamed(files, "shapes.ts");
    expect(signatureOf(shapes, "gen")).toBe("gen<T = string>(a: T): T");
    expect(signatureOf(shapes, "untyped")).toBe("untyped(a: any, { b, c }: { b: number; c: number; }): any");
  });

  it("describes the declared parameters of a function with a this parameter", () => {
    expect(signatureOf(fileNamed(files, "shapes.ts"), "withThis")).toContain("a: string): string");
  });

  it("names callers inside object-literal and class-expression methods after the method", () => {
    const callSites = fileNamed(files, "shapes.ts").callSites.map((site) => [site.callerSymbol, site.calleeFile, site.calleeSymbol]);
    expect(callSites).toEqual([["m", "shapes.ts", "helper"]]);
  });
});

describe("call graph boundaries", () => {
  let root: string;

  beforeAll(() => {
    root = writeProject({
      "node_modules/dep/package.json": JSON.stringify({ name: "dep", version: "1.0.0", types: "index.d.ts" }),
      "node_modules/dep/index.d.ts": "export declare function dep(): number;\n",
      "ambient.d.ts": "export declare function ambient(): number;\n",
      "src/a.ts": [
        "import { dep } from \"dep\";",
        "import { ambient } from \"../ambient\";",
        "import { local } from \"./local\";",
        "export const x = [dep(), ambient(), local()];",
      ].join("\n"),
      "src/local.ts": "export function local(): number { return 1; }\n",
    });
  });
  afterAll(() => {
    removeProject(root);
  });

  it("sees calls into dependency and ambient declaration files while parsing", () => {
    const targets = fileNamed(parseCodebase(root), "src/a.ts").callSites.map((site) => site.calleeFile);
    expect(targets).toEqual(["node_modules/dep/index.d.ts", "ambient.d.ts", "src/local.ts"]);
  });

  it("keeps only calls between parsed project files in the call graph", () => {
    const built = buildGraph(parseCodebase(root));
    expect(built.callEdges.map((edge) => [edge.source, edge.target])).toEqual([["src/a.ts::<module>", "src/local.ts::local"]]);
    expect(built.symbolNodes.map((symbol) => symbol.file)).not.toContain("ambient.d.ts");
    expect(built.callGraph.nodes().some((node) => node.includes("node_modules"))).toBe(false);
  });
});

describe("files the type checker cannot analyze", () => {
  let root: string;

  beforeAll(() => {
    root = writeProject({
      "namespace-reexport.ts": "export * as ns from \"./other\";\n",
      "other.ts": "export const other = 1;\n",
      "fine.ts": "export const fine = 1;\n",
    });
  });
  afterAll(() => {
    removeProject(root);
  });

  it("warns about a file whose analysis fails and keeps parsing the rest", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const names = parseCodebase(root).map((file) => file.relativePath).sort();
    expect(names).toEqual(["fine.ts", "other.ts"]);
    expect(warn).toHaveBeenCalledWith("Skipped namespace-reexport.ts: parse error");
  });
});
