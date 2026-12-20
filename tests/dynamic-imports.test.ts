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

const PAIR = "export const used = 42;\nexport const sibling = 12;\n";
const REJECT = "(error: unknown) => { throw error; }";

function analyzePair(source: string): Analysis {
  return analyze({ "app.ts": `export {};\n${source}\n`, "lib.ts": PAIR });
}

const MODES: Array<[string, string | undefined]> = [
  ["full-program", undefined],
  ["ast-only", "1"],
];

const FORWARDING: Array<[string, string]> = [
  ["case 0: then() without a callback", `const { used } = await import("./lib.js").then(); console.log(used);`],
  ["then(undefined)", `const { used } = await import("./lib.js").then(undefined); console.log(used);`],
  ["then(null)", `const { used } = await import("./lib.js").then(null); console.log(used);`],
  ["then(void 0)", `const { used } = await import("./lib.js").then(void 0); console.log(used);`],
  ["then(undefined, onRejected)", `const { used } = await import("./lib.js").then(undefined, ${REJECT}); console.log(used);`],
  ["catch()", `const { used } = await import("./lib.js").catch(${REJECT}); console.log(used);`],
  ["finally()", `const { used } = await import("./lib.js").finally(() => undefined); console.log(used);`],
  ["a chain of forwarding calls", `const { used } = await import("./lib.js").then().catch(${REJECT}).finally(() => undefined); console.log(used);`],
  ["a parenthesized chain", `const { used } = await (import("./lib.js").then()); console.log(used);`],
  ["forwarding before a consuming then()", `const used = await import("./lib.js").then().then((m) => m.used); console.log(used);`],
  ["forwarding before member access", `const used = (await import("./lib.js").catch(${REJECT})).used; console.log(used);`],
  ["forwarding before a namespace binding", `const m = await import("./lib.js").finally(() => undefined); console.log(m.used);`],
];

const THIS_PARAMETER: Array<[string, string]> = [
  ["case 1: a this parameter before a namespace parameter", `await import("./lib.js").then(function (this: void, m) { return m.used; });`],
  ["a this parameter before a destructured parameter", `await import("./lib.js").then(function (this: void, { used }) { return used; });`],
  ["a this parameter in a parenthesized callback", `await import("./lib.js").then((function (this: void, m) { return m.used; }));`],
];

const OPAQUE_CALLBACKS: Array<[string, string]> = [
  ["case 2: implicit arguments in a regular function", `await import("./lib.js").then(function () { return arguments[0].used; });`],
  ["implicit arguments next to a named parameter", `await import("./lib.js").then(function (m) { return arguments.length + m.used; });`],
  ["implicit arguments read by a nested arrow", `await import("./lib.js").then(function () { return (() => arguments[0].used)(); });`],
  ["a rest parameter", `await import("./lib.js").then((...args) => args[0].used);`],
  ["an array pattern parameter", `await import("./lib.js").then(([first]) => first);`],
  ["a spread argument", `await import("./lib.js").then(...[(m) => m.used]);`],
];

const PRECISE_CALLBACKS: Array<[string, string]> = [
  ["a nested regular function with its own arguments", `await import("./lib.js").then(function (m) { return m.used + (function () { return arguments.length; })(); });`],
  ["an arrow callback that reads the outer arguments", `export function outer() { return import("./lib.js").then((m) => m.used + arguments.length); }`],
  ["a property that happens to be called arguments", `declare const options: { arguments: number };\nawait import("./lib.js").then(function (m) { return m.used + options.arguments; });`],
];

const PARENTHESIZED_SPECIFIERS: Array<[string, string]> = [
  ["case 4: a parenthesized specifier", `const { used } = await import(("./lib.js")); console.log(used);`],
  ["nested parentheses", `const { used } = await import(((("./lib.js")))); console.log(used);`],
  ["a type assertion", `const { used } = await import("./lib.js" as string); console.log(used);`],
  ["a satisfies expression", `const { used } = await import(("./lib.js" satisfies string)); console.log(used);`],
  ["a parenthesized template literal", "const { used } = await import((`./lib.js`)); console.log(used);"],
  ["a second options argument", `const { used } = await import(("./lib.js"), { with: { type: "javascript" } }); console.log(used);`],
];

const SHADOWED: Array<[string, string]> = [
  ["case 3: a parameter of another function", `function other(m: { sibling: number }) { return m.sibling; }\nconsole.log(other({ sibling: 10 }));`],
  ["an arrow function parameter", `const read = (m: { sibling: number }) => m.sibling;\nconsole.log(read({ sibling: 10 }));`],
  ["a destructured parameter", `const read = ({ m }: { m: { sibling: number } }) => m.sibling;\nconsole.log(read({ m: { sibling: 10 } }));`],
  ["a method parameter", `class Reader { read(m: { sibling: number }) { return m.sibling; } }\nconsole.log(new Reader().read({ sibling: 10 }));`],
  ["a block scoped const", `{ const m = { sibling: 10 }; console.log(m.sibling); }`],
  ["a for-of variable", `for (const m of [{ sibling: 10 }]) console.log(m.sibling);`],
  ["a for loop variable", `for (let m = { sibling: 10 }, i = 0; i < 1; i++) console.log(m.sibling);`],
  ["a catch variable", `try { throw { sibling: 10 }; } catch (m) { console.log((m as { sibling: number }).sibling); }`],
  ["a var hoisted inside another function", `function other() { if (Math.random() > 2) { var m = { sibling: 10 }; } return m?.sibling; }\nconsole.log(other());`],
  ["the name of a function expression", `const named = function m(): number { return (m as unknown as { sibling: number }).sibling; };\nconsole.log(named);`],
  ["a switch case const", `switch (Math.random()) { case 42: const m = { sibling: 10 }; console.log(m.sibling); }`],
];

const NOT_REFERENCES: Array<[string, string]> = [
  ["an object literal method and property", `const o = { m() { return 1; }, k: { m: 2 } };\nconsole.log(o);`],
  ["class members", `class K { m = 3; other() { return this.m; } }\nconsole.log(new K());`],
  ["an interface member", `interface Shape { m: number }\nconsole.log(0 as unknown as Shape);`],
  ["a label", `m: for (;;) { break m; }`],
];

describe.each(MODES)("dynamic import accuracy (%s analysis)", (_mode, limit) => {
  beforeEach(() => {
    if (limit === undefined) delete process.env.CBI_FULL_PROGRAM_FILE_LIMIT;
    else process.env.CBI_FULL_PROGRAM_FILE_LIMIT = limit;
  });

  it.each(FORWARDING)("forwards the namespace through %s", (_name, source) => {
    const analysis = analyzePair(source);

    expect(edge(analysis, "app.ts", "lib.ts")).toMatchObject({ isDynamic: true });
    expect(importsOf(analysis, "app.ts")[0]?.consumesAllExports).toBeUndefined();
    expect(dead(analysis, "lib.ts")).toEqual(["sibling"]);
  });

  it.each(THIS_PARAMETER)("skips the erased this parameter: %s", (_name, source) => {
    const analysis = analyzePair(source);

    expect(importsOf(analysis, "app.ts")[0]?.importedSymbols).toEqual(["used"]);
    expect(dead(analysis, "lib.ts")).toEqual(["sibling"]);
  });

  it.each(OPAQUE_CALLBACKS)("falls back to consuming every export for %s", (_name, source) => {
    const analysis = analyzePair(source);

    expect(importsOf(analysis, "app.ts")[0]).toMatchObject({ isDynamic: true, consumesAllExports: true });
    expect(dead(analysis, "lib.ts")).toEqual([]);
  });

  it.each(PRECISE_CALLBACKS)("stays precise for %s", (_name, source) => {
    const analysis = analyzePair(source);

    expect(importsOf(analysis, "app.ts")[0]?.importedSymbols).toEqual(["used"]);
    expect(dead(analysis, "lib.ts")).toEqual(["sibling"]);
  });

  it.each(PARENTHESIZED_SPECIFIERS)("resolves %s like a plain literal", (_name, source) => {
    const analysis = analyzePair(source);

    expect(importsOf(analysis, "app.ts")[0]).toMatchObject({ from: "./lib.js", resolvedFrom: "lib.ts", isDynamic: true });
    expect(edge(analysis, "app.ts", "lib.ts")).toMatchObject({ isDynamic: true, symbols: ["used"] });
    expect(dead(analysis, "lib.ts")).toEqual(["sibling"]);
  });

  it("still ignores a parenthesized non-literal specifier", () => {
    const analysis = analyzePair(`const loaded = await import(("./lib" + ".js")); console.log(loaded);`);

    expect(importsOf(analysis, "app.ts")).toEqual([]);
    expect(edge(analysis, "app.ts", "lib.ts")).toBeUndefined();
  });

  it.each(SHADOWED)("does not count a shadowing binding as a use: %s", (_name, shadow) => {
    const analysis = analyzePair(`const m = await import("./lib.js");\nconsole.log(m.used);\n${shadow}`);

    expect(importsOf(analysis, "app.ts")[0]?.importedSymbols).toEqual(["used"]);
    expect(importsOf(analysis, "app.ts")[0]?.consumesAllExports).toBeUndefined();
    expect(dead(analysis, "lib.ts")).toEqual(["sibling"]);
  });

  it.each(NOT_REFERENCES)("does not count a same-named property, member or label as a use: %s", (_name, other) => {
    const analysis = analyzePair(`const m = await import("./lib.js");\nconsole.log(m.used);\n${other}`);

    expect(importsOf(analysis, "app.ts")[0]?.importedSymbols).toEqual(["used"]);
    expect(dead(analysis, "lib.ts")).toEqual(["sibling"]);
  });

  it("a shadowing scope hides only its own uses, not the uses after it", () => {
    const analysis = analyzePair(
      `const m = await import("./lib.js");\n{ const m = { used: 1 }; console.log(m.used); }\nconsole.log(m.sibling);`,
    );

    expect(importsOf(analysis, "app.ts")[0]?.importedSymbols).toEqual(["sibling"]);
    expect(dead(analysis, "lib.ts")).toEqual(["used"]);
  });

  it("a closure over the namespace still counts as a use", () => {
    const analysis = analyzePair(
      `const m = await import("./lib.js");\nconst read = () => m.sibling;\nconsole.log(read(), m.used);`,
    );

    expect(importsOf(analysis, "app.ts")[0]?.importedSymbols).toEqual(["sibling", "used"]);
    expect(dead(analysis, "lib.ts")).toEqual([]);
  });

  it.each([
    ["a shorthand property", `console.log({ m });`],
    ["an alias", `const alias = m;\nconsole.log(alias);`],
    ["an export clause", `export { m };`],
  ])("a real use of the namespace that is not a member access still consumes everything: %s", (_name, use) => {
    const analysis = analyzePair(`const m = await import("./lib.js");\nconsole.log(m.used);\n${use}`);

    expect(importsOf(analysis, "app.ts")[0]).toMatchObject({ consumesAllExports: true });
    expect(dead(analysis, "lib.ts")).toEqual([]);
  });

  it("a shadowed use inside a then() callback does not count either", () => {
    const analysis = analyzePair(
      `await import("./lib.js").then((m) => { const read = (m: { sibling: number }) => m.sibling; return m.used + read({ sibling: 10 }); });`,
    );

    expect(importsOf(analysis, "app.ts")[0]?.importedSymbols).toEqual(["used"]);
    expect(dead(analysis, "lib.ts")).toEqual(["sibling"]);
  });
});

const LOOP_HEAD_NAMESPACES: Array<[string, string]> = [
  ["case b0: a const in a for head", `for (const m = await import("./lib.js");;) { console.log(m.used); break; }`],
  ["case b9: a let in a for head", `let i = 0;\nfor (let ns = await import("./lib.js"); i < 1; ++i) { console.log(ns.used); }`],
  ["a var in a for head", `for (var m = await import("./lib.js");;) { console.log(m.used); break; }`],
  ["a let next to another declarator", `for (let m = await import("./lib.js"), i = 0; i < 1; i++) { console.log(m.used); }`],
  ["a use in the loop condition", `for (const m = await import("./lib.js"); m.used > 0;) { break; }`],
  ["a use in a closure inside the body", `for (const m = await import("./lib.js");;) { const read = () => m.used; console.log(read()); break; }`],
  [
    "an inner loop that redeclares the name",
    `for (const m = await import("./lib.js");;) { console.log(m.used); for (const m of [{ sibling: 1 }]) console.log(m.sibling); break; }`,
  ],
];

const LOOP_HEAD_SHADOWS: Array<[string, string]> = [
  ["case b5: a for-of const", `const m = await import("./lib.js");\nfor (const m of [{ sibling: 0 }]) { console.log(m.sibling); }\nconsole.log(m.used);`],
  ["a for-of let", `const m = await import("./lib.js");\nfor (let m of [{ sibling: 0 }]) { console.log(m.sibling); }\nconsole.log(m.used);`],
  ["a for-in const", `const m = await import("./lib.js");\nfor (const m in { sibling: 0 }) { console.log(m.length); }\nconsole.log(m.used);`],
  ["a destructured for-of binding", `const m = await import("./lib.js");\nfor (const { m } of [{ m: { sibling: 0 } }]) { console.log(m.sibling); }\nconsole.log(m.used);`],
  ["a for loop declaring the name again", `const m = await import("./lib.js");\nfor (let m = { sibling: 0 }; m.sibling < 1; m.sibling++) { console.log(m.sibling); }\nconsole.log(m.used);`],
];

const PARAMETER_DEFAULTS: Array<[string, string]> = [
  [
    "case b6: a function declaration with a body var",
    `const m = await import("./lib.js");\nfunction read(f = () => m.used) { var m = { sibling: 0 }; return f() + m.sibling; }\nconsole.log(read());`,
  ],
  [
    "a default that reads the namespace directly",
    `const m = await import("./lib.js");\nfunction read(x = m.used) { var m = { sibling: 0 }; return x + m.sibling; }\nconsole.log(read());`,
  ],
  [
    "an arrow function",
    `const m = await import("./lib.js");\nconst read = (f = () => m.used) => { var m = { sibling: 0 }; return f() + m.sibling; };\nconsole.log(read());`,
  ],
  [
    "a function expression",
    `const m = await import("./lib.js");\nconst read = function (f = () => m.used) { var m = { sibling: 0 }; return f() + m.sibling; };\nconsole.log(read());`,
  ],
  [
    "a method",
    `const m = await import("./lib.js");\nclass Reader { read(f = () => m.used) { var m = { sibling: 0 }; return f() + m.sibling; } }\nconsole.log(new Reader().read());`,
  ],
  [
    "a constructor",
    `const m = await import("./lib.js");\nclass Reader { constructor(f = () => m.used) { var m = { sibling: 0 }; console.log(f(), m.sibling); } }\nconsole.log(new Reader());`,
  ],
  [
    "a var hoisted out of a nested body block",
    `const m = await import("./lib.js");\nfunction read(f = () => m.used) { if (f) { var m = { sibling: 0 }; } return f() + m.sibling; }\nconsole.log(read());`,
  ],
  [
    "a function declaration in the body",
    `const m = await import("./lib.js");\nfunction read(f = () => m.used) { function m() { return 0; } return f() + m(); }\nconsole.log(read());`,
  ],
];

const PARAMETER_SCOPE_SHADOWS: Array<[string, string]> = [
  [
    "a parameter that is read by a later default",
    `const m = await import("./lib.js");\nconsole.log(m.used);\nfunction read(m: { sibling: number }, f = () => m.sibling) { return f(); }\nconsole.log(read({ sibling: 1 }));`,
  ],
  [
    "a body var read in the body",
    `const m = await import("./lib.js");\nconsole.log(m.used);\nfunction read() { var m = { sibling: 0 }; return m.sibling; }\nconsole.log(read());`,
  ],
];

const SHADOWED_UNDEFINED: Array<[string, string]> = [
  [
    "case b1: a parameter named undefined",
    `async function consume(undefined: (m: { used: number }) => void) { await import("./lib.js").then(undefined); }\nawait consume((m) => console.log(m.used));`,
  ],
  [
    "a parameter named undefined as the first of two handlers",
    `async function consume(undefined: (m: { used: number }) => void) { await import("./lib.js").then(undefined, (error: unknown) => { throw error; }); }\nawait consume((m) => console.log(m.used));`,
  ],
  [
    "a local const named undefined",
    `async function consume() { const undefined = (m: { used: number }) => console.log(m.used); await import("./lib.js").then(undefined); }\nawait consume();`,
  ],
  [
    "a module level const named undefined",
    `const undefined = (m: { used: number }) => console.log(m.used);\nawait import("./lib.js").then(undefined);`,
  ],
  [
    "a catch variable named undefined",
    `try { throw new Error("x"); } catch (undefined) { await import("./lib.js").then(undefined as never); }`,
  ],
  [
    "an arrow parameter named undefined",
    `const consume = async (undefined: (m: { used: number }) => void) => { await import("./lib.js").then(undefined); };\nawait consume((m) => console.log(m.used));`,
  ],
];

const GLOBAL_UNDEFINED: Array<[string, string]> = [
  ["a global undefined inside a function with other names", `async function load(other: number) { const { used } = await import("./lib.js").then(undefined); return used + other; }\nawait load(1);`],
  ["a global undefined as the first of two handlers", `async function load(other: number) { const { used } = await import("./lib.js").then(undefined, (error: unknown) => { throw error; }); return used + other; }\nawait load(1);`],
  ["void 0 when a local undefined exists", `async function load(undefined: number) { const { used } = await import("./lib.js").then(void 0); return used + undefined; }\nawait load(1);`],
  ["null when a local undefined exists", `async function load(undefined: number) { const { used } = await import("./lib.js").then(null); return used + undefined; }\nawait load(1);`],
];

const COMPUTED_NAMES: Array<[string, string]> = [
  [
    "case b0: an object literal method with a same-named parameter",
    `const m = await import("./lib.js");\nconst obj = { [m.used](m: number) { return m; } };\nconsole.log(Object.keys(obj)[0]);`,
  ],
  [
    "case b1: a class method with a same-named parameter",
    `const m = await import("./lib.js");\nclass C { [m.used](m: number) { return m; } }\nconsole.log(Object.getOwnPropertyNames(C.prototype)[1]);`,
  ],
  [
    "case b2: an object literal method with a same-named body var",
    `const m = await import("./lib.js");\nconst obj = { [m.used]() { var m = 0; return m; } };\nconsole.log(Object.keys(obj)[0]);`,
  ],
  [
    "case b5: a same-named parameter that is read in the body",
    `const m = await import("./lib.js");\nconst obj = { [m.used](m: { sibling: number }) { return m.sibling; } };\nconsole.log(Object.keys(obj)[0]);`,
  ],
  [
    "a class getter with a body var",
    `const m = await import("./lib.js");\nclass C { get [m.used]() { var m = 0; return m; } }\nconsole.log(Object.getOwnPropertyNames(C.prototype)[1]);`,
  ],
  [
    "a class setter with a same-named parameter",
    `const m = await import("./lib.js");\nclass C { set [m.used](m: number) { console.log(m); } }\nconsole.log(Object.getOwnPropertyNames(C.prototype)[1]);`,
  ],
  [
    "a static class method",
    `const m = await import("./lib.js");\nclass C { static [m.used](m: number) { return m; } }\nconsole.log(Object.getOwnPropertyNames(C)[3]);`,
  ],
  [
    "an object literal getter",
    `const m = await import("./lib.js");\nconst obj = { get [m.used]() { var m = 0; return m; } };\nconsole.log(Object.keys(obj)[0]);`,
  ],
  [
    "an object literal setter",
    `const m = await import("./lib.js");\nconst obj = { set [m.used](m: number) { console.log(m); } };\nconsole.log(Object.keys(obj)[0]);`,
  ],
  [
    "an async generator method",
    `const m = await import("./lib.js");\nconst obj = { async *[m.used](m: number) { yield m; } };\nconsole.log(Object.keys(obj)[0]);`,
  ],
  [
    "a decorator on a method with a same-named parameter",
    `declare function tag(value: number): MethodDecorator;\nconst m = await import("./lib.js");\nclass K { @tag(m.used) read(m: number) { return m; } }\nconsole.log(new K().read(1));`,
  ],
  [
    "a decorator on a parameter with the same name",
    `declare function tag(value: number): ParameterDecorator;\nconst m = await import("./lib.js");\nclass K { read(@tag(m.used) m: number) { return m; } }\nconsole.log(new K().read(1));`,
  ],
];

const COMPUTED_NAME_CONTROLS: Array<[string, string]> = [
  [
    "case b3: a differently named parameter",
    `const m = await import("./lib.js");\nconst obj = { [m.used](n: number) { return n; } };\nconsole.log(Object.keys(obj)[0]);`,
  ],
  [
    "case b4: a method parameter that shadows only inside the method",
    `const m = await import("./lib.js");\nconst obj = { method(m: { sibling: number }) { return m.sibling; } };\nconsole.log(m.used, obj);`,
  ],
  [
    "a class property with an arrow initializer",
    `const m = await import("./lib.js");\nclass C { [m.used] = (m: number) => m; }\nconsole.log(new C());`,
  ],
  [
    "an object property with an arrow value",
    `const m = await import("./lib.js");\nconst obj = { [m.used]: (m: number) => m };\nconsole.log(Object.keys(obj)[0]);`,
  ],
];

const COMPUTED_NAME_READS: Array<[string, string]> = [
  [
    "case b6: a parameter default reads the namespace of the enclosing scope",
    `const m = await import("./lib.js");\nconst obj = { [m.used](arg = m.sibling) { return arg; } };\nconsole.log(Object.keys(obj)[0]);`,
  ],
];

const READS_OUTSIDE_BODY_VAR_SCOPE: Array<[string, string]> = [
  [
    "a parameter default that reads another variable of the same spelling",
    `const m = { sibling: 10 };\nasync function read(arg = m.sibling) { var m = await import("./lib.js"); return arg + m.used; }\nconsole.log(read());`,
  ],
  [
    "a class method whose computed name reads another variable of the same spelling",
    `const m = { sibling: 10 };\nclass K { async [m.sibling]() { var m = await import("./lib.js"); return m.used; } }\nconsole.log(new K());`,
  ],
  [
    "an object literal method whose computed name reads another variable of the same spelling",
    `const m = { sibling: 10 };\nconst obj = { async [m.sibling]() { var m = await import("./lib.js"); return m.used; } };\nconsole.log(obj);`,
  ],
];

describe.each(MODES)("dynamic import scope edges (%s analysis)", (_mode, limit) => {
  beforeEach(() => {
    if (limit === undefined) delete process.env.CBI_FULL_PROGRAM_FILE_LIMIT;
    else process.env.CBI_FULL_PROGRAM_FILE_LIMIT = limit;
  });

  it.each(COMPUTED_NAMES)("a computed member name is evaluated outside the member's own scope: %s", (_name, source) => {
    const analysis = analyzePair(source);

    expect(importsOf(analysis, "app.ts")[0]?.importedSymbols).toEqual(["used"]);
    expect(importsOf(analysis, "app.ts")[0]?.consumesAllExports).toBeUndefined();
    expect(dead(analysis, "lib.ts")).toEqual(["sibling"]);
  });

  it.each(COMPUTED_NAME_CONTROLS)("members next to a computed name keep their scopes: %s", (_name, source) => {
    const analysis = analyzePair(source);

    expect(importsOf(analysis, "app.ts")[0]?.importedSymbols).toEqual(["used"]);
    expect(dead(analysis, "lib.ts")).toEqual(["sibling"]);
  });

  it.each(COMPUTED_NAME_READS)("a computed name and a parameter default both read the namespace: %s", (_name, source) => {
    const analysis = analyzePair(source);

    expect([...(importsOf(analysis, "app.ts")[0]?.importedSymbols ?? [])].sort()).toEqual(["sibling", "used"]);
    expect(dead(analysis, "lib.ts")).toEqual([]);
  });

  it.each(READS_OUTSIDE_BODY_VAR_SCOPE)("a body var is not credited with reads outside its own body: %s", (_name, source) => {
    const analysis = analyzePair(source);

    expect(importsOf(analysis, "app.ts")[0]?.importedSymbols).toEqual(["used"]);
    expect(dead(analysis, "lib.ts")).toEqual(["sibling"]);
  });

  it.each(LOOP_HEAD_NAMESPACES)("a namespace declared in a loop head is not shadowed by its own loop: %s", (_name, source) => {
    const analysis = analyzePair(source);

    expect(importsOf(analysis, "app.ts")[0]?.importedSymbols).toEqual(["used"]);
    expect(importsOf(analysis, "app.ts")[0]?.consumesAllExports).toBeUndefined();
    expect(dead(analysis, "lib.ts")).toEqual(["sibling"]);
  });

  it.each(LOOP_HEAD_SHADOWS)("an unrelated loop that declares the same name still shadows: %s", (_name, source) => {
    const analysis = analyzePair(source);

    expect(importsOf(analysis, "app.ts")[0]?.importedSymbols).toEqual(["used"]);
    expect(dead(analysis, "lib.ts")).toEqual(["sibling"]);
  });

  it.each(PARAMETER_DEFAULTS)("a body declaration is not visible in parameter defaults: %s", (_name, source) => {
    const analysis = analyzePair(source);

    expect(importsOf(analysis, "app.ts")[0]?.importedSymbols).toEqual(["used"]);
    expect(importsOf(analysis, "app.ts")[0]?.consumesAllExports).toBeUndefined();
    expect(dead(analysis, "lib.ts")).toEqual(["sibling"]);
  });

  it.each(PARAMETER_SCOPE_SHADOWS)("parameters still shadow and body names still shadow the body: %s", (_name, source) => {
    const analysis = analyzePair(source);

    expect(importsOf(analysis, "app.ts")[0]?.importedSymbols).toEqual(["used"]);
    expect(dead(analysis, "lib.ts")).toEqual(["sibling"]);
  });

  it.each(SHADOWED_UNDEFINED)("a local undefined used as a then() handler consumes every export: %s", (_name, source) => {
    const analysis = analyzePair(source);

    expect(importsOf(analysis, "app.ts")[0]).toMatchObject({ isDynamic: true, consumesAllExports: true });
    expect(dead(analysis, "lib.ts")).toEqual([]);
  });

  it.each(GLOBAL_UNDEFINED)("stays precise for %s", (_name, source) => {
    const analysis = analyzePair(source);

    expect(importsOf(analysis, "app.ts")[0]?.importedSymbols).toEqual(["used"]);
    expect(importsOf(analysis, "app.ts")[0]?.consumesAllExports).toBeUndefined();
    expect(dead(analysis, "lib.ts")).toEqual(["sibling"]);
  });
});

const NESTED_FUNCTION_ARGUMENTS: Array<[string, string]> = [
  ["case a0: an object literal method", `await import("./lib.js").then(function () { const obj = { [arguments[0].used]() {} }; console.log(Object.keys(obj)[0]); });`],
  ["case a1: a class method", `await import("./lib.js").then(function () { class Obj { [arguments[0].used]() {} } console.log(Object.getOwnPropertyNames(Obj.prototype)[1]); });`],
  ["case a2: a getter", `await import("./lib.js").then(function () { const obj = { get [arguments[0].used]() { return 0; } }; console.log(Object.keys(obj)[0]); });`],
  ["case a5: an arrow function in the computed name", `await import("./lib.js").then(function () { const obj = { [(() => arguments[0].used)()]() {} }; console.log(Object.keys(obj)[0]); });`],
  ["case a6: a callback that also names its parameter", `await import("./lib.js").then(function (m) { const obj = { [arguments[0].used]() {} }; console.log(Object.keys(obj)[0]); });`],
  ["a setter", `await import("./lib.js").then(function () { const obj = { set [arguments[0].used](value: number) { console.log(value); } }; console.log(Object.keys(obj)[0]); });`],
  ["a static method", `await import("./lib.js").then(function () { class Obj { static [arguments[0].used]() {} } console.log(Object.getOwnPropertyNames(Obj)[3]); });`],
  ["an async generator method", `await import("./lib.js").then(function () { const obj = { async *[arguments[0].used]() {} }; console.log(Object.keys(obj)[0]); });`],
  ["case h03b: a computed class key", `export function load() { return import("./lib.js").then(function () { class K { [arguments[0].used]() { return 1; } } return Object.getOwnPropertyNames(K.prototype).join(","); }); }`],
  ["a decorator on a method", `declare function tag(value: unknown): MethodDecorator;\nawait import("./lib.js").then(function () { class K { @tag(arguments[0].used) read() { return 1; } } return K; });`],
  ["a decorator on a parameter of a method", `declare function tag(value: unknown): ParameterDecorator;\nawait import("./lib.js").then(function () { class K { read(@tag(arguments[0].used) x: number) { return x; } } return K; });`],
  ["a decorator on a class", `declare function tag(value: unknown): ClassDecorator;\nawait import("./lib.js").then(function () { @tag(arguments[0].used) class K {} return K; });`],
  ["an extends expression", `await import("./lib.js").then(function () { class K extends (arguments[0] as { used: new () => object }).used {} return K; });`],
];

const NESTED_FUNCTION_SCOPES: Array<[string, string]> = [
  ["case a3: a nested method body reads its own arguments", `await import("./lib.js").then(function (m) { const obj = { fn() { return arguments[0].sibling; } }; console.log(m.used, obj); });`],
  ["case a4: an ordinary computed name", `await import("./lib.js").then(function (m) { const obj = { [m.used]() {} }; console.log(Object.keys(obj)[0]); });`],
  ["a nested method parameter default reads its own arguments", `await import("./lib.js").then(function (m) { const obj = { fn(x = arguments.length) { return x; } }; console.log(m.used, obj); });`],
  ["a nested getter body", `await import("./lib.js").then(function (m) { const obj = { get size() { return arguments.length; } }; console.log(m.used, obj); });`],
  ["a nested constructor body", `await import("./lib.js").then(function (m) { class K { constructor() { console.log(arguments.length); } } console.log(m.used, K); });`],
  ["a nested function declaration default", `await import("./lib.js").then(function (m) { function inner(x = arguments.length) { return x; } console.log(m.used, inner()); });`],
  ["a nested method whose decorator reads the namespace and whose body reads arguments", `declare function tag(value: unknown): MethodDecorator;\nawait import("./lib.js").then(function (m) { class K { @tag(m.used) read() { return arguments.length; } } return K; });`],
];

const TYPE_WRAPPERS: Array<[string, string]> = [
  ["case h06: a non-null assertion after catch()", `const used = await import("./lib.js").catch(() => null).then((m) => m!.used); console.log(used);`],
  ["a non-null assertion on a namespace variable", `const m = await import("./lib.js"); console.log(m!.used);`],
  ["an as assertion", `const m = await import("./lib.js"); console.log((m as { used: number }).used);`],
  ["an angle bracket assertion", `const m = await import("./lib.js"); console.log((<{ used: number }>m).used);`],
  ["a satisfies expression", `const m = await import("./lib.js"); console.log((m satisfies { used: number }).used);`],
  ["parentheses", `const m = await import("./lib.js"); console.log((m).used);`],
  ["nested wrappers", `const m = await import("./lib.js"); console.log(((m as object)! as { used: number }).used);`],
  ["an element access", `const m = await import("./lib.js"); console.log((m as { used: number })["used"]);`],
  ["a destructuring", `const m = await import("./lib.js"); const { used } = m as { used: number }; console.log(used);`],
  ["a then() handler parameter", `await import("./lib.js").then((m) => (m as { used: number }).used);`],
];

const TYPE_WRAPPER_ESCAPES: Array<[string, string]> = [
  ["a wrapped namespace that is passed", `const m = await import("./lib.js"); console.log(m as unknown);`],
  ["a wrapped namespace that is aliased", `const m = await import("./lib.js"); const n = m!; console.log(n.used);`],
  ["a wrapped namespace that is spread", `const m = await import("./lib.js"); console.log({ ...(m as object) });`],
];

const NON_CALLABLE_HANDLERS: Array<[string, string]> = [
  ["case h28: then(false)", `const { used } = await import("./lib.js").then(false as never); console.log(used);`],
  ["then(true)", `const { used } = await import("./lib.js").then(true as never); console.log(used);`],
  ["then(false, onRejected)", `const { used } = await import("./lib.js").then(false as never, ${REJECT}); console.log(used);`],
  ["then(false) before a consuming then()", `const used = await import("./lib.js").then(false as never).then((m) => m.used); console.log(used);`],
];

describe.each(MODES)("dynamic import callback scopes and wrappers (%s analysis)", (_mode, limit) => {
  beforeEach(() => {
    if (limit === undefined) delete process.env.CBI_FULL_PROGRAM_FILE_LIMIT;
    else process.env.CBI_FULL_PROGRAM_FILE_LIMIT = limit;
  });

  it.each(NESTED_FUNCTION_ARGUMENTS)("implicit arguments read in a part of a nested function that belongs to the handler consume every export: %s", (_name, source) => {
    const analysis = analyzePair(source);

    expect(importsOf(analysis, "app.ts")[0]).toMatchObject({ isDynamic: true, consumesAllExports: true });
    expect(dead(analysis, "lib.ts")).toEqual([]);
  });

  it.each(NESTED_FUNCTION_SCOPES)("a nested function keeps its own arguments and the analysis stays precise: %s", (_name, source) => {
    const analysis = analyzePair(source);

    expect(importsOf(analysis, "app.ts")[0]?.importedSymbols).toEqual(["used"]);
    expect(importsOf(analysis, "app.ts")[0]?.consumesAllExports).toBeUndefined();
    expect(dead(analysis, "lib.ts")).toEqual(["sibling"]);
  });

  it.each(TYPE_WRAPPERS)("type-only wrappers around a namespace use are looked through: %s", (_name, source) => {
    const analysis = analyzePair(source);

    expect(importsOf(analysis, "app.ts")[0]?.importedSymbols).toEqual(["used"]);
    expect(importsOf(analysis, "app.ts")[0]?.consumesAllExports).toBeUndefined();
    expect(dead(analysis, "lib.ts")).toEqual(["sibling"]);
  });

  it.each(TYPE_WRAPPER_ESCAPES)("a wrapped namespace that escapes still consumes every export: %s", (_name, source) => {
    const analysis = analyzePair(source);

    expect(importsOf(analysis, "app.ts")[0]).toMatchObject({ isDynamic: true, consumesAllExports: true });
    expect(dead(analysis, "lib.ts")).toEqual([]);
  });

  it.each(NON_CALLABLE_HANDLERS)("a boolean literal is not a then() handler: %s", (_name, source) => {
    const analysis = analyzePair(source);

    expect(importsOf(analysis, "app.ts")[0]?.importedSymbols).toEqual(["used"]);
    expect(importsOf(analysis, "app.ts")[0]?.consumesAllExports).toBeUndefined();
    expect(dead(analysis, "lib.ts")).toEqual(["sibling"]);
  });
});
