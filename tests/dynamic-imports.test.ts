import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { analyzeGraph } from "../src/analyzer/index.js";
import { computeDeadExports, computeFileContext } from "../src/core/index.js";
import { buildGraph, type BuiltGraph } from "../src/graph/index.js";
import { parseCodebase } from "../src/parser/index.js";
import type { CodebaseGraph, GraphEdge, ParsedFile, ParsedImport } from "../src/types/index.js";

interface Analysis {
  parsed: ParsedFile[];
  built: BuiltGraph;
  graph: CodebaseGraph;
}

const LIB = `export function a() { return 1; }
export function b() { return 2; }
export function unused() { return 3; }
`;

const created: string[] = [];
const savedLimit = process.env.CBI_FULL_PROGRAM_FILE_LIMIT;

afterEach(() => {
  for (const dir of created.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  if (savedLimit === undefined) delete process.env.CBI_FULL_PROGRAM_FILE_LIMIT;
  else process.env.CBI_FULL_PROGRAM_FILE_LIMIT = savedLimit;
});

function analyze(files: Record<string, string>): Analysis {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ci-dynamic-imports-"));
  created.push(dir);
  for (const [relative, content] of Object.entries(files)) {
    const full = path.join(dir, relative);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
  const parsed = parseCodebase(dir);
  const built = buildGraph(parsed);
  return { parsed, built, graph: analyzeGraph(built, parsed) };
}

function dead(analysis: Analysis, file: string): string[] {
  return analysis.graph.fileMetrics.get(file)?.deadExports ?? [];
}

function edge(analysis: Analysis, source: string, target: string): GraphEdge | undefined {
  return analysis.built.edges.find((candidate) => candidate.source === source && candidate.target === target);
}

function importsOf(analysis: Analysis, file: string): ParsedImport[] {
  return analysis.parsed.find((candidate) => candidate.relativePath === file)?.imports ?? [];
}

describe.each([
  ["full-program", undefined],
  ["ast-only", "1"],
])("dynamic import edges (%s analysis)", (_mode, limit) => {
  beforeEach(() => {
    if (limit === undefined) delete process.env.CBI_FULL_PROGRAM_FILE_LIMIT;
    else process.env.CBI_FULL_PROGRAM_FILE_LIMIT = limit;
  });

  it("resolves import() like a static specifier, including .js to .ts, and marks the edge dynamic", () => {
    const analysis = analyze({
      "app.ts": `export async function run() { const { a } = await import("./lib.js"); return a(); }\n`,
      "lib.ts": LIB,
    });

    const [entry] = importsOf(analysis, "app.ts");
    expect(entry).toMatchObject({ from: "./lib.js", resolvedFrom: "lib.ts", isDynamic: true, isTypeOnly: false });
    expect(edge(analysis, "app.ts", "lib.ts")).toMatchObject({ symbols: ["a"], weight: 1, isDynamic: true });
    expect(analysis.graph.fileMetrics.get("lib.ts")?.fanIn).toBe(1);
    expect(analysis.graph.fileMetrics.get("app.ts")?.fanOut).toBe(1);
  });

  it("destructuring consumes only the named exports, including renamed ones", () => {
    const analysis = analyze({
      "app.ts": `export async function run() { const { a, b: renamed } = await import("./lib.js"); return a() + renamed(); }\n`,
      "lib.ts": LIB,
    });

    expect(importsOf(analysis, "app.ts")[0]).toMatchObject({ symbols: ["a", "renamed"], importedSymbols: ["a", "b"] });
    expect(dead(analysis, "lib.ts")).toEqual(["unused"]);
    const reported = new Map(computeDeadExports(analysis.graph, undefined, 100).files.map((file) => [file.path, file.deadExports]));
    expect(Object.fromEntries(reported)).toEqual({ "app.ts": ["run"], "lib.ts": ["unused"] });
  });

  it("member and element access on the awaited module consume only that export", () => {
    const analysis = analyze({
      "member.ts": `export async function run() { return (await import("./lib.js")).a(); }\n`,
      "element.ts": `export async function run() { return (await import("./lib.js"))["b"](); }\n`,
      "lib.ts": LIB,
    });

    expect(importsOf(analysis, "member.ts")[0]?.importedSymbols).toEqual(["a"]);
    expect(importsOf(analysis, "element.ts")[0]?.importedSymbols).toEqual(["b"]);
    expect(dead(analysis, "lib.ts")).toEqual(["unused"]);
  });

  it("then() callbacks consume what their parameter uses", () => {
    const analysis = analyze({
      "destructured.ts": `export function run() { return import("./lib.js").then(({ a }) => a()); }\n`,
      "member.ts": `export function run() { return import("./lib.js").then((m) => m.b()); }\n`,
      "lib.ts": LIB,
    });

    expect(importsOf(analysis, "destructured.ts")[0]?.importedSymbols).toEqual(["a"]);
    expect(importsOf(analysis, "member.ts")[0]?.importedSymbols).toEqual(["b"]);
    expect(dead(analysis, "lib.ts")).toEqual(["unused"]);
  });

  it("a then() handler that is not an inline function consumes everything", () => {
    const analysis = analyze({
      "app.ts": `declare function handle(m: unknown): void;\nexport function run() { return import("./lib.js").then(handle); }\n`,
      "lib.ts": LIB,
    });

    expect(importsOf(analysis, "app.ts")[0]).toMatchObject({ consumesAllExports: true });
    expect(dead(analysis, "lib.ts")).toEqual([]);
  });

  it("a namespace binding used only through member access consumes only those members", () => {
    const analysis = analyze({
      "app.ts": `export async function run() { const m = await import("./lib.js"); return m.a() + m.b(); }\n`,
      "lib.ts": LIB,
    });

    expect(importsOf(analysis, "app.ts")[0]?.importedSymbols).toEqual(["a", "b"]);
    expect(importsOf(analysis, "app.ts")[0]?.consumesAllExports).toBeUndefined();
    expect(dead(analysis, "lib.ts")).toEqual(["unused"]);
  });

  it.each([
    ["passed to a function", `declare function register(m: unknown): void;\nexport async function run() { const m = await import("./lib.js"); register(m); }\n`],
    ["spread into an object", `export async function run() { const m = await import("./lib.js"); return { ...m }; }\n`],
    ["returned", `export async function run() { const m = await import("./lib.js"); return m; }\n`],
    ["indexed with a computed key", `export async function run(key: string) { const m = await import("./lib.js"); return Reflect.get(m, key); }\n`],
    ["exported", `export const ns = await import("./lib.js");\n`],
    ["a rest element", `export async function run() { const { a, ...rest } = await import("./lib.js"); return [a, rest]; }\n`],
    ["wrapped in a loader function", `export const load = () => import("./lib.js");\n`],
    ["gathered by Promise.all", `export const all = Promise.all([import("./lib.js")]);\n`],
  ])("an unanalyzable namespace (%s) consumes every export of the target", (_name, source) => {
    const analysis = analyze({ "app.ts": source, "lib.ts": LIB });

    expect(importsOf(analysis, "app.ts")[0]).toMatchObject({ isDynamic: true, consumesAllExports: true });
    expect(dead(analysis, "lib.ts")).toEqual([]);
  });

  it("a namespace that escapes also consumes what the target re-exports with export *", () => {
    const analysis = analyze({
      "app.ts": `declare function register(m: unknown): void;\nexport async function run() { register(await import("./barrel.js")); }\n`,
      "barrel.ts": `export * from "./impl.js";\nexport const own = 1;\n`,
      "impl.ts": LIB,
    });

    expect(dead(analysis, "barrel.ts")).toEqual([]);
    expect(dead(analysis, "impl.ts")).toEqual([]);
  });

  it("a bare import() statement adds the edge but consumes nothing", () => {
    const analysis = analyze({
      "app.ts": `export async function run() { await import("./lib.js"); }\n`,
      "lib.ts": LIB,
    });

    expect(edge(analysis, "app.ts", "lib.ts")).toMatchObject({ isDynamic: true });
    expect(dead(analysis, "lib.ts")).toEqual(["a", "b", "unused"]);
  });

  it("accepts a template literal without substitutions and finds imports at any depth", () => {
    const analysis = analyze({
      "app.ts": `export class Loader {
  load() {
    return () => async () => (await import(\`./lib.js\`)).a();
  }
}
`,
      "lib.ts": LIB,
    });

    expect(edge(analysis, "app.ts", "lib.ts")).toMatchObject({ isDynamic: true, symbols: ["a"] });
  });

  it("ignores non-literal import() expressions", () => {
    const analysis = analyze({
      "app.ts": `export async function run(name: string) {
  await import(name);
  await import("./" + name + ".js");
  await import(\`./\${name}.js\`);
}
`,
      "lib.ts": LIB,
    });

    expect(importsOf(analysis, "app.ts")).toEqual([]);
    expect(analysis.built.edges).toEqual([]);
    expect(dead(analysis, "lib.ts")).toEqual(["a", "b", "unused"]);
  });

  it("ignores bare package specifiers like a static import does", () => {
    const analysis = analyze({
      "app.ts": `export async function run() { return import("node:path"); }\n`,
      "lib.ts": LIB,
    });

    expect(importsOf(analysis, "app.ts")).toEqual([]);
  });

  it("treats a missing dynamic target exactly like a missing static target", () => {
    const analysis = analyze({
      "static.ts": `import { gone } from "./missing.js";\nexport const value = gone;\n`,
      "dynamic.ts": `export async function run() { const { gone } = await import("./missing.js"); return gone; }\n`,
    });

    expect(importsOf(analysis, "static.ts")[0]?.resolvedFrom).toBe("./missing.js");
    expect(importsOf(analysis, "dynamic.ts")[0]?.resolvedFrom).toBe("./missing.js");
    expect(analysis.built.edges).toEqual([]);
  });

  it("a module reached only through import() is neither isolated nor dead", () => {
    const analysis = analyze({
      "app.ts": `export async function start() { const { boot } = await import("./lazy.js"); return boot(); }\n`,
      "lazy.ts": `export function boot() { return 1; }\n`,
    });

    expect(analysis.graph.fileMetrics.get("lazy.ts")?.fanIn).toBe(1);
    expect(dead(analysis, "lazy.ts")).toEqual([]);
    expect(computeDeadExports(analysis.graph, undefined, 100).files.map((file) => file.path)).toEqual(["app.ts"]);
    const context = computeFileContext(analysis.graph, "lazy.ts");
    expect("error" in context).toBe(false);
    if (!("error" in context)) {
      expect(context.dependents).toEqual([{ path: "app.ts", symbols: ["boot"], isTypeOnly: false, weight: 1, isDynamic: true }]);
    }
  });

  it("merges static and dynamic imports of one file into a single static edge", () => {
    const analysis = analyze({
      "app.ts": `import { a } from "./lib.js";
export async function run() { return a() + (await import("./lib.js")).b() + (await import("./lib.js")).a(); }
`,
      "lib.ts": LIB,
    });

    const merged = analysis.built.edges.filter((candidate) => candidate.source === "app.ts" && candidate.target === "lib.ts");
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({ symbols: ["a", "b"], weight: 2 });
    expect(merged[0]?.isDynamic).toBeUndefined();
    expect(analysis.graph.fileMetrics.get("lib.ts")?.fanIn).toBe(1);
    expect(analysis.graph.stats.totalDependencies).toBe(1);
    expect(dead(analysis, "lib.ts")).toEqual(["unused"]);
  });

  it("keeps repeated dynamic imports of one file as one dynamic edge", () => {
    const analysis = analyze({
      "app.ts": `export async function one() { return (await import("./lib.js")).a(); }
export async function two() { return (await import("./lib.js")).a(); }
`,
      "lib.ts": LIB,
    });

    const edges = analysis.built.edges.filter((candidate) => candidate.target === "lib.ts");
    expect(edges).toHaveLength(1);
    expect(edges[0]).toMatchObject({ symbols: ["a"], weight: 1, isDynamic: true });
    expect(analysis.graph.fileMetrics.get("lib.ts")?.fanIn).toBe(1);
  });

  it("resolves tsconfig path aliases in import()", () => {
    const analysis = analyze({
      "tsconfig.json": JSON.stringify({ compilerOptions: { baseUrl: ".", paths: { "@lib/*": ["lib/*"] } } }),
      "app.ts": `export async function run() { return (await import("@lib/util.js")).a(); }\n`,
      "lib/util.ts": LIB,
    });

    expect(edge(analysis, "app.ts", "lib/util.ts")).toMatchObject({ isDynamic: true, symbols: ["a"] });
    expect(dead(analysis, "lib/util.ts")).toEqual(["b", "unused"]);
  });

  it("surfaces the edge kind in file context only for dynamic edges", () => {
    const analysis = analyze({
      "app.ts": `import { b } from "./static.js";\nexport async function run() { return b() + (await import("./lib.js")).a(); }\n`,
      "static.ts": LIB,
      "lib.ts": LIB,
    });

    const context = computeFileContext(analysis.graph, "app.ts");
    expect("error" in context).toBe(false);
    if (!("error" in context)) {
      expect(context.imports.find((entry) => entry.from === "lib.ts")?.isDynamic).toBe(true);
      expect(context.imports.find((entry) => entry.from === "static.ts")).not.toHaveProperty("isDynamic");
    }
  });
});
