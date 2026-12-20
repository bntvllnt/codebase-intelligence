import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { computeDependents, computeFileContext, computeHotspots, computeOverview } from "../src/core/index.js";
import { loadCodebaseGraph, type GraphLoadProgress } from "../src/graph-loader/index.js";
import { computeHealth } from "../src/health/index.js";
import { parseCodebase } from "../src/parser/index.js";
import type { CodebaseGraph } from "../src/types/index.js";

const progress: GraphLoadProgress[] = [];
const churnFile = "history é.ts";
let repo: string;
let source: string;
let graph: CodebaseGraph;

function git(...args: string[]): void {
  execFileSync("git", [
    "-c", "user.name=Fixture", "-c", "user.email=github-actions[bot]@users.noreply.github.com",
    "-c", "core.hooksPath=.git/empty-hooks", ...args,
  ], { cwd: repo, stdio: "ignore" });
}

function write(file: string, contents: string): void {
  fs.writeFileSync(path.join(source, file), contents);
}

function fileContext(file: string) {
  const result = computeFileContext(graph, file);
  if ("error" in result) throw new Error(result.error);
  return result;
}

describe("computation accuracy", () => {
  beforeAll(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), "cbi-computation-"));
    source = path.join(repo, "src");
    fs.mkdirSync(source);
    write("a.ts", `import "./b.js";
      export function simple(): boolean { return true; }
      export function branch(value: boolean): number { return value ? 1 : 0; }
      export { third } from "./b.js";
      export class Handler {}
      export const create = Object.assign({}, { ok: true });
      export default create;
    `);
    write("b.ts", `import "./a.js";
      export function third(): boolean { return false; }
    `);
    write("barrel.ts", `export * from "./a.js"; export * from "./callables.js";`);
    write("callables.ts", `
      function one(): number { return 1; }
      export const wrapped = ((((value: boolean) => value ? one() : 0) satisfies (value: boolean) => number) as (value: boolean) => number)!;
      export function overloaded(value: true): 1;
      export function overloaded(value: false): 0;
      export function overloaded(value: boolean): number {
        return value ? 1 : 0;
      }
    `);
    write("types.ts", `type RetryInput = string;
      interface Defaults {}
      interface Base {}
      type U = number;
      export interface ShouldRetryState<T extends Defaults> extends Base {
        /** The request. Starts a retry. */
        readonly Header: RetryInput | T | "Complete";
        attempt<G, U>(input: G): RetryInput | U;
        id: U;
      }
      export function finish(value: RetryInput | /** Inline comment. */ "Complete"): RetryInput | "Data" {
        return value;
      }
      export type ExtractState<S> = S extends { getState: () => infer T } ? T : never;
      export type StateOrDefault<S> = S extends [infer U] ? U : U;
    `);
    write(churnFile, "export const count = 1;\n");
    write("origin.ts", `
      export const used = 1;
      export const unused = 2;
      export const shadowed = 3;
      export const renamed = 4;
      export const publicName = 5;
      export const localName = 6;
    `);
    write("middle.ts", `export * from "./origin.js"; export * from "./cycle.js"; export const shadowed = 10;`);
    write("cycle.ts", `export * from "./middle.js";`);
    write("entry.ts", `export * from "./cycle.js"; export { renamed as publicName } from "./middle.js";`);
    write("consumer.ts", `import { used as localName, shadowed, publicName } from "./entry.js";
      export const result = localName + shadowed + publicName;
    `);
    git("init");
    fs.mkdirSync(path.join(repo, ".git", "empty-hooks"));
    git("add", "-A");
    git("commit", "--no-gpg-sign", "-m", "base");
    write(churnFile, "export const count = 2;\n");
    git("add", "-A");
    git("commit", "--no-gpg-sign", "-m", "update count");
    graph = loadCodebaseGraph({
      targetPath: source,
      cliVersion: "test",
      persist: true,
      onProgress: (event) => progress.push(event),
    }).graph;
  });

  afterAll(() => {
    fs.rmSync(repo, { recursive: true, force: true });
  });

  it("excludes the changed file itself from blast radius through a cycle", () => {
    expect(computeDependents(graph, "a.ts", 10)).toMatchObject({ totalAffected: 2 });
    expect(fileContext("a.ts").metrics.blastRadius).toBe(2);
    expect(computeHealth(graph).files.find((file) => file.file === "a.ts")?.metrics.blastRadius).toBe(2);
    expect(computeHotspots(graph, "blast_radius").hotspots.find((hotspot) => hotspot.path === "a.ts")?.score).toBe(2);
  });

  it.each(["full-program", "ast-only"])("only reports type references in %s declarations", (mode) => {
    vi.stubEnv("CBI_FULL_PROGRAM_FILE_LIMIT", mode === "ast-only" ? "1" : "100");
    try {
      const types = parseCodebase(source).find((file) => file.relativePath === "types.ts");
      const shape = types?.exports.find((item) => item.name === "ShouldRetryState");
      const finish = types?.exports.find((item) => item.name === "finish");
      expect(types?.analysisMode).toBe(mode);
      expect(shape?.typeFacts?.consumes).toEqual(["Base", "Defaults", "RetryInput", "U"]);
      expect(finish?.typeFacts).toMatchObject({ consumes: ["RetryInput"], produces: ["RetryInput"] });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("scopes inferred type parameters to the conditional true branch", () => {
    const types = parseCodebase(source).find((file) => file.relativePath === "types.ts");
    const extracts = types?.exports.find((item) => item.name === "ExtractState");
    const defaults = types?.exports.find((item) => item.name === "StateOrDefault");
    expect(extracts?.typeFacts?.consumes).toEqual([]);
    expect(defaults?.typeFacts?.consumes).toEqual(["U"]);
  });

  it.each(["create", "default"])("reports the %s variable export without adding a call graph symbol", (name) => {
    const reloaded = loadCodebaseGraph({ targetPath: source, cliVersion: "test" });
    expect(reloaded.fromCache).toBe(true);
    for (const current of [graph, reloaded.graph]) {
      const result = computeFileContext(current, "a.ts");
      expect(result).toMatchObject({ exports: expect.arrayContaining([expect.objectContaining({ name, type: "variable" })]) });
      expect(current.symbolNodes.some((symbol) => symbol.file === "a.ts" && symbol.name === name)).toBe(false);
    }
  });

  it("counts functions in overview like the graph loader", () => {
    const graphBuilt = progress.find((event) => event.step === "graph-built");
    expect(graph.stats.totalFunctions).toBe(graphBuilt?.functionCount);
    expect(computeOverview(graph).totalFunctions).toBe(graphBuilt?.functionCount);
  });

  it("averages local exported functions for cyclomatic complexity", () => {
    expect(fileContext("a.ts").metrics.cyclomaticComplexity).toBe(1.5);
    expect(fileContext("barrel.ts").metrics.cyclomaticComplexity).toBe(1);
  });

  it("recognizes exported arrow functions wrapped in type assertions", () => {
    expect(fileContext("callables.ts").exports).toContainEqual(expect.objectContaining({ name: "wrapped", type: "function" }));
    expect(graph.nodes).toContainEqual(expect.objectContaining({ id: "barrel.ts::wrapped", type: "function" }));
    expect(graph.callEdges).toContainEqual(expect.objectContaining({ source: "callables.ts::wrapped", target: "callables.ts::one" }));
  });

  it("measures overloaded functions using the implementation body", () => {
    const file = parseCodebase(source).find((candidate) => candidate.relativePath === "callables.ts");
    expect(file?.exports).toContainEqual(expect.objectContaining({ name: "overloaded", complexity: 2 }));
    expect(fileContext("callables.ts").metrics.cyclomaticComplexity).toBe(2);
  });

  it.each(["full-program", "ast-only"])("uses implementation metrics with the overload signature in %s mode", (mode) => {
    vi.stubEnv("CBI_FULL_PROGRAM_FILE_LIMIT", mode === "ast-only" ? "1" : "100");
    try {
      const current = loadCodebaseGraph({ targetPath: source, cliVersion: "test", force: true }).graph;
      const context = computeFileContext(current, "callables.ts");
      expect(current.stats.analysisMode).toBe(mode);
      expect(context).toMatchObject({
        exports: expect.arrayContaining([expect.objectContaining({ name: "overloaded", loc: 3 })]),
        metrics: { cognitiveComplexity: 1 },
      });
      expect(current.symbolNodes.find(({ id }) => id === "callables.ts::overloaded")).toMatchObject({
        loc: 3,
        complexity: 2,
        cognitiveComplexity: 1,
        typeFacts: { parameters: [{ name: "value", type: "true" }], returnType: "1" },
      });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it.each(["full-program", "ast-only"])("follows used original names through wildcard barrels in %s mode", (mode) => {
    vi.stubEnv("CBI_FULL_PROGRAM_FILE_LIMIT", mode === "ast-only" ? "1" : "100");
    try {
      const current = loadCodebaseGraph({ targetPath: source, cliVersion: "test", force: true }).graph;
      expect(current.stats.analysisMode).toBe(mode);
      expect(current.fileMetrics.get("origin.ts")?.deadExports.slice().sort()).toEqual(["localName", "publicName", "shadowed", "unused"]);
      expect(current.edges).toContainEqual(expect.objectContaining({
        source: "consumer.ts", target: "entry.ts", symbols: ["localName", "shadowed", "publicName"],
      }));
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("counts commits for scanned files relative to the requested subdirectory", () => {
    expect(fileContext(churnFile).metrics.churn).toBe(2);
    expect(fileContext("a.ts").metrics.churn).toBe(1);
  });
});
