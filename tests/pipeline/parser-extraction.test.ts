import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { parseCodebase } from "../../src/parser/index.js";
import type { ParsedFile } from "../../src/types/index.js";
import { removeProject, writeProject } from "../helpers/temp-project.js";

function fileNamed(files: ParsedFile[], relativePath: string): ParsedFile {
  const found = files.find((file) => file.relativePath === relativePath);
  if (!found) throw new Error(`parsed output has no ${relativePath}`);
  return found;
}

afterEach(() => {
  vi.unstubAllEnvs();
});

const SHAPES = [
  "export default function main(): void {}",
  "export class Widget<T = string> {",
  "  constructor(public id: T) {}",
  "  render(): string { return \"x\"; }",
  "}",
  "export interface Props<T> { value: T }",
  "export type Id = string | number;",
  "export enum Level { Low, High }",
  "export const answer = 42;",
  "export const double = (n: number): number => n * 2;",
  "export function helper(a: string, b?: number, ...rest: boolean[]): void {}",
].join("\n");

describe("export extraction", () => {
  let root: string;
  beforeAll(() => {
    root = writeProject({ "shapes.ts": SHAPES, "other.ts": "export const other = 1;\n" });
  });
  afterAll(() => {
    removeProject(root);
  });

  const summarize = (file: ParsedFile): string[] =>
    file.exports.map((exp) => `${exp.name}:${exp.type}:${String(exp.isDefault)}`).sort();

  it("reports every declaration kind with type-checker facts", () => {
    const shapes = fileNamed(parseCodebase(root), "shapes.ts");
    expect(summarize(shapes)).toEqual([
      "Id:type:false",
      "Level:enum:false",
      "Props:interface:false",
      "Widget:class:false",
      "answer:variable:false",
      "default:function:true",
      "double:function:false",
      "helper:function:false",
    ]);
    expect(shapes.exports.every((exp) => exp.typeFacts?.confidence === "resolved")).toBe(true);
    const helper = shapes.exports.find((exp) => exp.name === "helper");
    expect(helper?.typeFacts?.signature).toBe("helper(a: string, b?: number, ...rest: boolean[]): void");
  });

  it("syntax-only parsing reports the same exports with syntax-level facts", () => {
    vi.stubEnv("CBI_FULL_PROGRAM_FILE_LIMIT", "1");
    const files = parseCodebase(root);
    const shapes = fileNamed(files, "shapes.ts");
    expect(shapes.analysisMode).toBe("ast-only");
    expect(summarize(shapes)).toEqual([
      "Id:type:false",
      "Level:enum:false",
      "Props:interface:false",
      "Widget:class:false",
      "answer:variable:false",
      "default:function:true",
      "double:function:false",
      "helper:function:false",
    ]);
    const facts = new Map(shapes.exports.map((exp) => [exp.name, exp.typeFacts]));
    expect(facts.get("Props")?.signature).toBe("interface Props");
    expect(facts.get("Props")?.typeParameters.map((param) => param.name)).toEqual(["T"]);
    expect(facts.get("Id")?.signature).toBe("type Id = string | number");
    expect(facts.get("Level")?.signature).toBe("enum Level");
    expect(facts.get("Widget")?.signature).toBe("class Widget");
    expect(facts.get("double")?.confidence).toBe("syntax");
    expect(facts.get("double")?.signature).toBe("double(n: number): number");
    expect(facts.get("answer")).toBeUndefined();
  });

  it("syntax-only parsing reads re-exports, default expressions and star exports", () => {
    const reexports = writeProject({
      "base.ts": "export const a = 1;\nexport const b = 2;\n",
      "barrel.ts": [
        "export { a, b as renamed } from \"./base\";",
        "export * from \"./base\";",
        "const local = 1;",
        "export { local };",
        "export default local;",
      ].join("\n"),
    });
    try {
      vi.stubEnv("CBI_FULL_PROGRAM_FILE_LIMIT", "1");
      const barrel = fileNamed(parseCodebase(reexports), "barrel.ts");
      expect(summarize(barrel)).toEqual(["*:variable:false", "a:variable:false", "default:variable:true", "local:variable:false", "renamed:variable:false"]);
    } finally {
      removeProject(reexports);
    }
  });
});

describe("import extraction", () => {
  let root: string;
  beforeAll(() => {
    root = writeProject({
      "shapes.ts": SHAPES,
      "side-effect.ts": "export const effect = 1;\n",
      "consumer.ts": [
        "import def from \"./shapes\";",
        "import { helper, type Props } from \"./shapes\";",
        "import * as everything from \"./shapes\";",
        "import type { Id } from \"./shapes\";",
        "import \"./side-effect\";",
        "import { join } from \"path\";",
        "export { answer } from \"./shapes\";",
        "export type { Level } from \"./shapes\";",
        "export * from \"./shapes\";",
        "export const used = [def, helper, everything, join];",
        "export type Used = Props | Id;",
      ].join("\n"),
    });
  });
  afterAll(() => {
    removeProject(root);
  });

  it("captures each import and re-export form and skips bare package imports", () => {
    const consumer = fileNamed(parseCodebase(root), "consumer.ts");
    const shape = consumer.imports.map((imp) => ({
      from: imp.from,
      symbols: imp.symbols,
      isTypeOnly: imp.isTypeOnly,
      resolvedFrom: imp.resolvedFrom,
    }));
    expect(shape).toEqual([
      { from: "./shapes", symbols: ["default"], isTypeOnly: false, resolvedFrom: "shapes.ts" },
      { from: "./shapes", symbols: ["helper", "Props"], isTypeOnly: false, resolvedFrom: "shapes.ts" },
      { from: "./shapes", symbols: ["* as everything"], isTypeOnly: false, resolvedFrom: "shapes.ts" },
      { from: "./shapes", symbols: ["Id"], isTypeOnly: true, resolvedFrom: "shapes.ts" },
      { from: "./side-effect", symbols: [], isTypeOnly: false, resolvedFrom: "side-effect.ts" },
      { from: "./shapes", symbols: ["answer"], isTypeOnly: false, resolvedFrom: "shapes.ts" },
      { from: "./shapes", symbols: ["Level"], isTypeOnly: true, resolvedFrom: "shapes.ts" },
      { from: "./shapes", symbols: ["*"], isTypeOnly: false, resolvedFrom: "shapes.ts" },
    ]);
  });
});

describe("call-site extraction", () => {
  let root: string;
  beforeAll(() => {
    root = writeProject({
      "util.ts": [
        "export function helper(): number { return 1; }",
        "export class Svc {",
        "  run(): number { return helper(); }",
        "}",
      ].join("\n"),
      "main.ts": [
        "import { helper, Svc } from \"./util\";",
        "export function top(): number { return helper(); }",
        "export const arrow = (): number => helper();",
        "const svc = new Svc();",
        "export const fromModule = svc.run();",
        "export class Local {",
        "  constructor() { helper(); }",
        "  method(): number { return svc.run(); }",
        "}",
        "helper();",
        "helper();",
      ].join("\n"),
    });
  });
  afterAll(() => {
    removeProject(root);
  });

  it("names callers by enclosing function, arrow variable, method, constructor and module scope", () => {
    const main = fileNamed(parseCodebase(root), "main.ts");
    const edges = main.callSites.map((site) => `${site.callerSymbol} -> ${site.calleeFile}::${site.calleeSymbol}`);
    expect(edges.sort()).toEqual([
      "<module> -> util.ts::Svc.run",
      "<module> -> util.ts::helper",
      "Local.constructor -> util.ts::helper",
      "Local.method -> util.ts::Svc.run",
      "arrow -> util.ts::helper",
      "top -> util.ts::helper",
    ]);
    expect(main.callSites.every((site) => site.confidence === "type-resolved" && site.callerFile === "main.ts")).toBe(true);
  });

  it("records methods calling free functions and omits calls outside the project", () => {
    const files = parseCodebase(root);
    const util = fileNamed(files, "util.ts");
    expect(util.callSites.map((site) => `${site.callerSymbol} -> ${site.calleeSymbol}`)).toEqual(["Svc.run -> helper"]);
  });

  it("produces no call sites in syntax-only mode", () => {
    vi.stubEnv("CBI_FULL_PROGRAM_FILE_LIMIT", "1");
    expect(parseCodebase(root).flatMap((file) => file.callSites)).toEqual([]);
  });
});
