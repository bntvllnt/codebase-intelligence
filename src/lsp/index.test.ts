import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { analyzeProject } from "../../tests/helpers/analyze-project.js";
import { createTempRepo, removeTempRepos } from "../../tests/helpers/temp-repo.js";
import { analyzeGraph } from "../analyzer/index.js";
import { buildGraph } from "../graph/index.js";
import type { CodebaseGraph } from "../types/index.js";
import { computeLspSnapshot, formatLspSnapshotText, startLspServer, type LspSnapshot } from "./index.js";

function branchy(): string {
  const branches = Array.from({ length: 12 }, (_, index) => `  if (n === ${String(index)}) { return "case-${String(index)}"; }`);
  return `export function classify(n: number): string {\n${branches.join("\n")}\n  return "other";\n}\n`;
}

function hubFiles(): Record<string, string> {
  const files: Record<string, string> = { "src/hub.ts": "export const hub = 1;\n" };
  for (let index = 0; index < 9; index += 1) {
    files[`src/user${String(index)}.ts`] = `import { hub } from "./hub.js";\nexport const user${String(index)} = hub;\n`;
  }
  return files;
}

let snapshot: LspSnapshot;
let graph: CodebaseGraph;

beforeAll(() => {
  const repo = createTempRepo(
    {
      ...hubFiles(),
      "src/cycle-a.ts": 'import { b } from "./cycle-b.js";\nexport const a = (): number => b();\n',
      "src/cycle-b.ts": 'import { a } from "./cycle-a.js";\nexport const b = (): number => a();\n',
      "src/dead.ts": "export const unusedThing = 1;\n",
      "src/complex.ts": branchy(),
    },
    { git: false },
  );
  graph = analyzeProject(repo.dir);
  snapshot = computeLspSnapshot(graph);
  removeTempRepos();
});

function codesFor(file: string): string[] {
  return snapshot.diagnostics.filter((diagnostic) => diagnostic.file === file).map((diagnostic) => diagnostic.code);
}

describe("computeLspSnapshot", () => {
  it("flags complex files as risk hotspots with the measured complexity", () => {
    const risk = snapshot.diagnostics.find((diagnostic) => diagnostic.file === "src/complex.ts" && diagnostic.code === "codebase-intelligence/risk");

    expect(risk).toMatchObject({
      severity: "warning",
      range: { startLine: 1, startColumn: 1, endLine: 1, endColumn: 1 },
    });
    expect(risk?.message).toMatch(/^Risk hotspot: complexity \d+\.\d, blast radius 0$/);
  });

  it("flags files with a large blast radius even when they are simple", () => {
    expect(codesFor("src/hub.ts")).toEqual(["codebase-intelligence/risk"]);
    expect(snapshot.diagnostics.find((diagnostic) => diagnostic.file === "src/hub.ts")?.message).toContain("blast radius 9");
  });

  it("reports circular dependency participants and dead exports", () => {
    expect(codesFor("src/cycle-a.ts")).toContain("codebase-intelligence/circular-dependency");
    expect(codesFor("src/cycle-b.ts")).toContain("codebase-intelligence/circular-dependency");
    const dead = snapshot.diagnostics.find((diagnostic) => diagnostic.file === "src/dead.ts");
    expect(dead).toMatchObject({ severity: "information", code: "codebase-intelligence/dead-export", message: "Dead exports: unusedThing" });
  });

  it("does not flag simple, well-used leaf files for risk", () => {
    expect(codesFor("src/user0.ts")).not.toContain("codebase-intelligence/risk");
  });

  it("adds a hover fact for every file and every symbol, sorted by file then symbol", () => {
    const fileHovers = snapshot.hovers.filter((hover) => hover.symbol === undefined);
    const symbolHovers = snapshot.hovers.filter((hover) => hover.symbol !== undefined);

    expect(fileHovers).toHaveLength(graph.fileMetrics.size);
    expect(symbolHovers).toHaveLength(graph.symbolNodes.length);
    const hub = fileHovers.find((hover) => hover.file === "src/hub.ts");
    expect(hub?.markdown).toContain("**src/hub.ts**");
    expect(hub?.markdown).toContain("- Fan-in: 9");
    expect(hub?.markdown).toContain("- Blast radius: 9");
    const classify = symbolHovers.find((hover) => hover.symbol === "classify");
    expect(classify).toMatchObject({ file: "src/complex.ts" });
    expect(classify?.markdown).toContain("- Type: function");
    expect(classify?.markdown).toContain("- Cyclomatic: 13");
    const keys = snapshot.hovers.map((hover) => `${hover.file}\u0000${hover.symbol ?? ""}`);
    expect(keys).toEqual([...keys].sort((left, right) => left.localeCompare(right)));
  });

  it("orders diagnostics by file and summarises counts", () => {
    const files = snapshot.diagnostics.map((diagnostic) => diagnostic.file);
    expect(files).toEqual([...files].sort((left, right) => left.localeCompare(right)));
    expect(snapshot.summary).toBe(`${String(snapshot.diagnostics.length)} diagnostic(s), ${String(snapshot.hovers.length)} hover fact(s).`);
  });
});

describe("formatLspSnapshotText", () => {
  it("prints the summary and at most ten diagnostics", () => {
    const lines = formatLspSnapshotText(snapshot).split("\n");

    expect(lines.slice(0, 3)).toEqual(["LSP diagnostics snapshot", snapshot.summary, ""]);
    expect(snapshot.diagnostics.length).toBeGreaterThan(10);
    expect(lines).toHaveLength(13);
    const first = snapshot.diagnostics[0];
    expect(lines[3]).toBe(`${first.file}:1 ${first.code} — ${first.message}`);
  });
});

interface Frame {
  id?: number | null;
  method?: string;
  result?: unknown;
  params?: unknown;
}

function frame(payload: object): string {
  const body = JSON.stringify({ jsonrpc: "2.0", ...payload });
  return `Content-Length: ${String(Buffer.byteLength(body))}\r\n\r\n${body}`;
}

function decode(written: string): Frame[] {
  const frames: Frame[] = [];
  let rest = written;
  while (rest.length > 0) {
    const headerEnd = rest.indexOf("\r\n\r\n");
    const length = Number.parseInt(/Content-Length: (\d+)/.exec(rest.slice(0, headerEnd))?.[1] ?? "0", 10);
    frames.push(JSON.parse(rest.slice(headerEnd + 4, headerEnd + 4 + length)));
    rest = rest.slice(headerEnd + 4 + length);
  }
  return frames;
}

describe("startLspServer", () => {
  let written = "";

  function serve(serverGraph: CodebaseGraph = graph): ReturnType<typeof startLspServer> {
    written = "";
    vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
      written += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
      return true;
    });
    return startLspServer(serverGraph);
  }

  function send(raw: string): void {
    process.stdin.emit("data", raw);
  }

  afterEach(() => {
    process.stdin.removeAllListeners("data");
    vi.restoreAllMocks();
  });

  it("answers initialize with its capabilities", () => {
    serve();

    send(frame({ id: 1, method: "initialize", params: {} }));

    expect(decode(written)).toEqual([
      {
        jsonrpc: "2.0",
        id: 1,
        result: {
          capabilities: {
            textDocumentSync: 1,
            hoverProvider: true,
            diagnosticProvider: { interFileDependencies: true, workspaceDiagnostics: false },
          },
          serverInfo: { name: "codebase-intelligence-lsp" },
        },
      },
    ]);
  });

  it("publishes the snapshot diagnostics on didOpen and the first hover fact on hover", () => {
    serve();

    send(frame({ method: "textDocument/didOpen", params: {} }));
    send(frame({ id: 2, method: "textDocument/hover", params: {} }));

    const [published, hover] = decode(written);
    expect(published).toMatchObject({ method: "textDocument/publishDiagnostics", params: { diagnostics: snapshot.diagnostics } });
    expect(hover).toEqual({ jsonrpc: "2.0", id: 2, result: { contents: snapshot.hovers[0].markdown } });
  });

  it("replies to shutdown with null and emits exit on exit", () => {
    const server = serve();
    const exited = vi.fn();
    server.on("exit", exited);

    send(frame({ id: 3, method: "shutdown" }));
    expect(decode(written)).toEqual([{ jsonrpc: "2.0", id: 3, result: null }]);
    expect(exited).not.toHaveBeenCalled();

    send(frame({ method: "exit" }));
    expect(exited).toHaveBeenCalledTimes(1);
  });

  it("reassembles a message split across chunks and handles several messages in one chunk", () => {
    serve();
    const message = frame({ id: 4, method: "shutdown" });

    send(message.slice(0, 10));
    expect(written).toBe("");
    send(message.slice(10));
    expect(decode(written)).toHaveLength(1);

    written = "";
    send(frame({ id: 5, method: "shutdown" }) + frame({ id: 6, method: "shutdown" }));
    expect(decode(written).map((reply) => reply.id)).toEqual([5, 6]);
  });

  it("skips a header block without Content-Length and keeps serving", () => {
    serve();

    send(`X-Junk: 1\r\n\r\n${frame({ id: 7, method: "shutdown" })}`);

    expect(decode(written).map((reply) => reply.id)).toEqual([7]);
  });

  it("ignores unknown methods and says there are no facts for an empty graph", () => {
    serve(analyzeGraph(buildGraph([]), []));

    send(frame({ id: 8, method: "workspace/unknown" }));
    expect(written).toBe("");

    send(frame({ id: 9, method: "textDocument/hover" }));
    expect(decode(written)).toEqual([{ jsonrpc: "2.0", id: 9, result: { contents: "No facts." } }]);
  });
});
