import path from "path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { detectPackageEntrypoints } from "../../src/analyzer/entrypoints.js";
import { analyzeGraph } from "../../src/analyzer/index.js";
import { buildGraph } from "../../src/graph/index.js";
import { parseCodebase } from "../../src/parser/index.js";
import type { CodebaseGraph } from "../../src/types/index.js";
import { analyzeProject } from "../helpers/analyze-project.js";
import { removeProject, writeProject } from "../helpers/temp-project.js";

afterEach(() => {
  vi.unstubAllEnvs();
});

function entrypointsOf(graph: CodebaseGraph): Array<[string, string]> {
  return [...graph.fileMetrics.entries()]
    .filter(([, metrics]) => metrics.isPackageEntrypoint)
    .map(([file, metrics]): [string, string] => [file, metrics.packageEntrypointReason])
    .sort(([left], [right]) => left.localeCompare(right));
}

describe("package entrypoint detection", () => {
  let root: string;
  let graph: CodebaseGraph;

  beforeAll(() => {
    root = writeProject({
      "package.json": JSON.stringify({
        name: "root",
        main: "./dist/main.js",
        bin: { tool: "./bin/tool.ts" },
        exports: {
          ".": ["./src/list-a.ts", "./src/list-b.ts"],
          "./internal": "#internal",
          "./gone": "./src/missing.js",
          "./escape": "../outside.js",
        },
      }),
      "src/main.ts": "export const main = 1;\n",
      "bin/tool.ts": "export const tool = 1;\n",
      "src/list-a.ts": "export const a = 1;\n",
      "src/list-b.ts": "export const b = 1;\n",
      "packages/array/package.json": "[]",
      "packages/array/src/index.ts": "export const arr = 1;\n",
      "packages/scalar/package.json": "\"just a string\"",
      "packages/scalar/index.ts": "export const scalar = 1;\n",
      "packages/web/package.json": JSON.stringify({ name: "web", module: "./build/index.js", types: "./index.d.ts" }),
      "packages/web/src/index.ts": "export const web = 1;\n",
      "packages/web/index.ts": "export const webTop = 1;\n",
      "packages/dot/package.json": JSON.stringify({ name: "dot", main: "." }),
      "packages/dot/index.ts": "export const dot = 1;\n",
      "packages/broken/package.json": "{ not json",
      "packages/broken/index.ts": "export const broken = 1;\n",
    });
    graph = analyzeProject(root);
  });
  afterAll(() => {
    removeProject(root);
  });

  it("maps each manifest field, list entry and build-output path to the source file it names", () => {
    expect(entrypointsOf(graph)).toEqual([
      ["bin/tool.ts", "package.json:./bin/tool.ts"],
      ["packages/dot/index.ts", "packages/dot/package.json:."],
      ["packages/web/index.ts", "packages/web/package.json:./build/index.js"],
      ["src/list-a.ts", "package.json:./src/list-a.ts"],
      ["src/list-b.ts", "package.json:./src/list-b.ts"],
      ["src/main.ts", "package.json:./dist/main.js"],
    ]);
  });

  it("ignores array and string manifests, internal import aliases, missing targets and paths outside the project", () => {
    const flagged = new Set(entrypointsOf(graph).map(([file]) => file));
    expect(flagged.has("packages/array/src/index.ts")).toBe(false);
    expect(flagged.has("packages/scalar/index.ts")).toBe(false);
    expect(flagged.has("packages/web/src/index.ts")).toBe(false);
    expect(flagged.has("packages/broken/index.ts")).toBe(false);
    expect(graph.fileMetrics.get("src/main.ts")?.isPackageEntrypoint).toBe(true);
    expect(graph.fileMetrics.get("packages/array/src/index.ts")?.packageEntrypointReason).toBe("");
  });
});

describe("package entrypoint root inference", () => {
  let root: string;

  beforeAll(() => {
    root = writeProject({
      "package.json": JSON.stringify({ name: "root", main: "./index.ts" }),
      "index.ts": "export const main = 1;\n",
    });
  });
  afterAll(() => {
    removeProject(root);
  });

  it("returns nothing when there are no parsed files", () => {
    expect(detectPackageEntrypoints().size).toBe(0);
    expect(detectPackageEntrypoints([]).size).toBe(0);
  });

  it("uses the directory of the first file when its path does not end with its relative path", () => {
    const [file] = parseCodebase(root);
    const relocated = { ...file, path: path.join(root, "renamed.ts") };
    expect([...detectPackageEntrypoints([relocated]).entries()]).toEqual([["index.ts", "package.json:./index.ts"]]);
  });

  it("finds no manifests for a project that sits directly at the filesystem root", () => {
    const [file] = parseCodebase(root);
    const atFilesystemRoot = { ...file, path: path.resolve(path.sep, "index.ts") };
    expect(detectPackageEntrypoints([atFilesystemRoot]).size).toBe(0);
  });
});

describe("call sites from files outside the project", () => {
  let root: string;

  beforeAll(() => {
    root = writeProject({
      "a.ts": "import { helper } from \"./b\";\nexport function run(): number { return helper(); }\n",
      "b.ts": "export function helper(): number { return 1; }\n",
    });
  });
  afterAll(() => {
    removeProject(root);
  });

  it("keeps one edge for a repeated call site and still records a caller the project does not declare", () => {
    const files = parseCodebase(root);
    const caller = files.find((file) => file.relativePath === "a.ts");
    if (!caller) throw new Error("a.ts was not parsed");
    const [site] = caller.callSites;
    caller.callSites.push({ ...site }, { ...site, callerFile: "ghost.ts", callerSymbol: "ghostCaller" });

    const built = buildGraph(files);
    expect(built.callEdges.map((edge) => [edge.source, edge.target])).toEqual([
      ["a.ts::run", "b.ts::helper"],
      ["ghost.ts::ghostCaller", "b.ts::helper"],
    ]);
    expect(built.symbolNodes.map((symbol) => symbol.id)).not.toContain("ghost.ts::ghostCaller");

    const graph = analyzeGraph(built, files);
    expect(graph.symbolMetrics.get("ghost.ts::ghostCaller")).toMatchObject({
      name: "ghostCaller",
      file: "ghost.ts",
      fanIn: 0,
      fanOut: 1,
    });
    expect(graph.symbolMetrics.get("b.ts::helper")).toMatchObject({ fanIn: 2, fanOut: 0 });
  });
});

describe("analysis without parsed files", () => {
  it("falls back to neutral per-file metrics when only the graph is available", () => {
    const root = writeProject({
      "a.ts": "import { b } from \"./b\";\nexport const a = b;\nexport const unused = 1;\n",
      "b.ts": "export const b = 1;\n",
    });
    try {
      const graph = analyzeGraph(buildGraph(parseCodebase(root)));
      for (const file of ["a.ts", "b.ts"]) {
        expect(graph.fileMetrics.get(file), file).toMatchObject({
          cyclomaticComplexity: 1,
          cognitiveComplexity: 0,
          deadExports: [],
          totalExports: 0,
          hasTests: false,
          testFile: "",
          isTestFile: false,
          churn: 0,
          isPackageEntrypoint: false,
        });
      }
      expect(graph.stats.totalDependencies).toBe(1);
      expect(graph.fileMetrics.get("b.ts")?.blastRadius).toBe(1);
    } finally {
      removeProject(root);
    }
  });

  it("analyzes an empty graph into empty results", () => {
    const graph = analyzeGraph(buildGraph([]));
    expect(graph.fileMetrics.size).toBe(0);
    expect(graph.moduleMetrics.size).toBe(0);
    expect(graph.symbolMetrics.size).toBe(0);
    expect(graph.groups).toEqual([]);
    expect(graph.processes).toEqual([]);
    expect(graph.clusters).toEqual([]);
    expect(graph.stats.totalFiles).toBe(0);
    expect(graph.forceAnalysis.summary).toContain("Codebase architecture looks healthy");
  });
});

describe("analysis facts in stats", () => {
  let root: string;
  beforeAll(() => {
    root = writeProject({ "a.ts": "export const a = 1;\n", "b.ts": "export const b = 1;\n" });
  });
  afterAll(() => {
    removeProject(root);
  });

  it("reports full-program analysis with the default limit", () => {
    vi.stubEnv("CBI_FULL_PROGRAM_FILE_LIMIT", "");
    expect(analyzeProject(root).stats).toMatchObject({
      analysisMode: "full-program",
      callGraphPrecision: "type-resolved",
      fullProgramFileLimit: 1500,
    });
  });

  it("reports syntax-only analysis once the file limit is exceeded", () => {
    vi.stubEnv("CBI_FULL_PROGRAM_FILE_LIMIT", "1");
    expect(analyzeProject(root).stats).toMatchObject({
      analysisMode: "ast-only",
      callGraphPrecision: "syntax-only",
      fullProgramFileLimit: 1,
    });
  });
});

describe("dead exports and test linkage", () => {
  let root: string;
  let graph: CodebaseGraph;

  beforeAll(() => {
    root = writeProject({
      "util.ts": [
        "export function helper(): number { return 1; }",
        "export function caller(): number { return helper(); }",
        "export class Box {",
        "  open(): number { return 1; }",
        "  close(): number { return this.open(); }",
        "}",
        "export const orphan = 1;",
        "export default function main(): void {}",
      ].join("\n"),
      "util.test.ts": "export const covered = 1;\n",
      "use.ts": "import { caller } from \"./util\";\nexport const run = caller();\n",
    });
    graph = analyzeProject(root);
  });
  afterAll(() => {
    removeProject(root);
  });

  it("counts same-file calls and class-method calls as consumption but not unused exports", () => {
    const util = graph.fileMetrics.get("util.ts");
    expect(util?.deadExports).toEqual(["orphan"]);
    expect(util?.totalExports).toBe(4);
    expect(graph.fileMetrics.get("use.ts")?.deadExports).toEqual(["run"]);
  });

  it("derives fan-in, fan-out, coupling and blast radius from imports plus the test-to-implementation edge", () => {
    expect(graph.fileMetrics.get("util.ts")).toMatchObject({ fanIn: 2, fanOut: 0, coupling: 0, blastRadius: 2 });
    expect(graph.fileMetrics.get("use.ts")).toMatchObject({ fanIn: 0, fanOut: 1, coupling: 0.5, blastRadius: 0 });
  });

  it("links the implementation to its test file and flags the test file itself", () => {
    expect(graph.fileMetrics.get("util.ts")).toMatchObject({ hasTests: true, testFile: "util.test.ts", isTestFile: false });
    expect(graph.fileMetrics.get("util.test.ts")).toMatchObject({ hasTests: false, testFile: "", isTestFile: true });
  });

  it("measures call-graph fan-in and fan-out per symbol", () => {
    const helper = graph.symbolMetrics.get("util.ts::helper");
    expect(helper).toMatchObject({ symbolId: "util.ts::helper", name: "helper", file: "util.ts", fanIn: 1, fanOut: 0 });
    expect(graph.symbolMetrics.get("util.ts::caller")).toMatchObject({ fanIn: 1, fanOut: 1 });
  });
});
