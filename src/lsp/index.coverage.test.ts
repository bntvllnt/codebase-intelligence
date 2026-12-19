import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { buildRepoGraph } from "../../tests/helpers/analyze-project.js";
import { createTempRepo, removeTempRepos } from "../../tests/helpers/temp-repo.js";
import { asOlderCache, fileMetricsOf } from "../../tests/support/cache-shapes.js";
import type { CodebaseGraph } from "../types/index.js";
import { computeLspSnapshot, startLspServer } from "./index.js";

function branchy(): string {
  const branches = Array.from({ length: 12 }, (_, index) => `  if (n === ${String(index)}) { return "case-${String(index)}"; }`);
  return `export function classify(n: number): string {\n${branches.join("\n")}\n  return "other";\n}\n`;
}

const SHAPES = [
  "export interface Shape { n: number }",
  "export type Id = string;",
  "export class Box { v = 1; }",
  "export enum Kind { A }",
  "export function area(shape: Shape): number { return shape.n; }",
].join("\n");

let graph: CodebaseGraph;

beforeAll(() => {
  const repo = createTempRepo({ "src/complex.ts": branchy(), "src/shapes.ts": `${SHAPES}\n` }, { git: false });
  graph = buildRepoGraph(repo.dir);
  removeTempRepos();
});

describe("computeLspSnapshot for a cache from an older version", () => {
  it("measures the risk hotspot by cyclomatic complexity when there is no cognitive complexity", () => {
    const metrics = fileMetricsOf(graph, "src/complex.ts");
    const risk = (snapshotGraph: CodebaseGraph): string | undefined =>
      computeLspSnapshot(snapshotGraph).diagnostics.find((item) => item.file === "src/complex.ts" && item.code === "codebase-intelligence/risk")?.message;

    expect(metrics.cognitiveComplexity).toBeDefined();
    expect(risk(graph)).toBe(`Risk hotspot: complexity ${(metrics.cognitiveComplexity ?? 0).toFixed(1)}, blast radius 0`);
    expect(risk(asOlderCache(graph))).toBe(`Risk hotspot: complexity ${metrics.cyclomaticComplexity.toFixed(1)}, blast radius 0`);
  });

  it("shows the cyclomatic complexity as the cognitive complexity of a symbol", () => {
    const older = computeLspSnapshot(asOlderCache(graph));

    const classify = older.hovers.find((hover) => hover.symbol === "classify");

    expect(classify?.markdown).toContain("- Cyclomatic: 13");
    expect(classify?.markdown).toContain("- Cognitive: 13");
  });
});

describe("computeLspSnapshot hover facts", () => {
  it("marks only symbols with a body as duplicate candidates", () => {
    const { hovers } = computeLspSnapshot(graph);
    const duplicateLine = (symbol: string): string | undefined =>
      hovers.find((hover) => hover.symbol === symbol)?.markdown.split("\n").find((line) => line.startsWith("- Duplicate"));

    expect(duplicateLine("area")).toBe("- Duplicate: yes");
    for (const symbol of ["Shape", "Id", "Box", "Kind"]) expect(duplicateLine(symbol)).toBe("- Duplicate: no");
  });

  it("lists the file hover before the symbol hovers of the same file", () => {
    const { hovers } = computeLspSnapshot(graph);

    const inShapes = hovers.filter((hover) => hover.file === "src/shapes.ts").map((hover) => hover.symbol);

    expect(inShapes[0]).toBeUndefined();
    expect(inShapes.slice(1)).toEqual([...inShapes.slice(1)].sort((left, right) => (left ?? "").localeCompare(right ?? "")));
    expect(inShapes).toHaveLength(6);
  });
});

describe("startLspServer message framing", () => {
  let written = "";

  function serve(): void {
    written = "";
    vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
      written += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
      return true;
    });
    startLspServer(graph);
  }

  function send(raw: string): void {
    process.stdin.emit("data", raw);
  }

  function shutdown(id: number): string {
    const body = JSON.stringify({ jsonrpc: "2.0", id, method: "shutdown" });
    return `Content-Length: ${String(Buffer.byteLength(body))}\r\n\r\n${body}`;
  }

  function repliedIds(): number[] {
    return [...written.matchAll(/"id":(\d+)/g)].map((match) => Number.parseInt(match[1], 10));
  }

  afterEach(() => {
    process.stdin.removeAllListeners("data");
    vi.restoreAllMocks();
  });

  it("waits for the rest of a body that has only partly arrived", () => {
    serve();
    const message = shutdown(11);

    send(message.slice(0, message.length - 5));
    expect(written).toBe("");
    send(message.slice(message.length - 5));

    expect(repliedIds()).toEqual([11]);
  });

  it("drops a body that is not a JSON object and keeps serving", () => {
    serve();

    send(`Content-Length: 4\r\n\r\nnull${shutdown(12)}`);
    send(`Content-Length: 1\r\n\r\n5${shutdown(13)}`);

    expect(repliedIds()).toEqual([12, 13]);
  });
});
