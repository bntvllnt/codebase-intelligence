import fs from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { startMcpServer } from "../../src/mcp/index.js";
import type { ProjectSession } from "../../src/types/index.js";
import { connectSession, createFixtureMcp, firstTextContent, parsePayload } from "../helpers/mcp.js";
import { getFixtureSrcPath } from "../helpers/fixture-paths.js";
import { getFixturePipeline } from "../helpers/pipeline.js";
import { buildRepoGraph } from "../helpers/repo-graph.js";
import { createTempRepo, removeTempRepos } from "../helpers/temp-repo.js";
import { emptyGraph } from "./coverage-projects.js";
import { registerTools } from "../../src/mcp/index.js";

afterEach(removeTempRepos);

const packageJsonSchema = z.object({ version: z.string() });
const rpcResultSchema = z.object({ id: z.number(), result: z.record(z.string(), z.unknown()) });
const toolListSchema = z.object({ tools: z.array(z.object({ name: z.string() })) });
const serverInfoSchema = z.object({ serverInfo: z.object({ name: z.string(), version: z.string() }) });

function fixtureSession(): ProjectSession {
  return { graph: getFixturePipeline().codebaseGraph, root: getFixtureSrcPath(), indexedHead: "abc123-test" };
}

function throwValue(value: unknown): never {
  throw value;
}

/** Drive a server started through the stdio entry point with in-process streams. */
async function openStdioServer(session: ProjectSession): Promise<{
  request(id: number, method: string, params: object): Promise<Record<string, unknown>>;
  close(): void;
}> {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const lines = createInterface({ input: stdout })[Symbol.asyncIterator]();
  await startMcpServer(session, { stdin, stdout });
  return {
    async request(id, method, params) {
      stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      const next = await lines.next();
      if (next.done) throw new Error("the server closed its output before answering");
      const reply = rpcResultSchema.parse(JSON.parse(next.value));
      expect(reply.id).toBe(id);
      return reply.result;
    },
    close() {
      stdin.end();
    },
  };
}

describe("startMcpServer over in-process streams", () => {
  it("answers initialize with the package name and version", async () => {
    const server = await openStdioServer(fixtureSession());
    const expected = packageJsonSchema.parse(
      JSON.parse(fs.readFileSync(path.resolve(__dirname, "../../package.json"), "utf-8")),
    );

    const result = await server.request(1, "initialize", {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "coverage-test", version: "0.0.0" },
    });
    server.close();

    expect(serverInfoSchema.parse(result).serverInfo).toEqual({
      name: "codebase-intelligence",
      version: expected.version,
    });
  });

  it("serves the same tools as the in-memory registration", async () => {
    const server = await openStdioServer(fixtureSession());
    const inMemory = await (await createFixtureMcp(registerTools)).listTools();

    const listed = toolListSchema.parse(await server.request(1, "tools/list", {}));
    server.close();

    expect(listed.tools.map((tool) => tool.name).sort()).toEqual([...inMemory].sort());
  });

  it("runs a tool call against the session graph", async () => {
    const server = await openStdioServer(fixtureSession());

    const result = await server.request(1, "tools/call", { name: "check", arguments: {} });
    server.close();

    const text = firstTextContent(result);
    expect(Object.keys(parsePayload(text))).toEqual(expect.arrayContaining(["verdict", "summary", "findings"]));
  });
});

describe("check tool failures", () => {
  it("reports a broken config file as a tool error with the message", async () => {
    const repo = createTempRepo({ "src/a.ts": "export const a = 1;\n" });
    const graph = buildRepoGraph(repo.dir);
    repo.write("codebase-intelligence.json", "{ not json");
    const client = await connectSession({ graph, root: repo.dir, indexedHead: repo.git("rev-parse", "HEAD") }, registerTools);

    const result = await client.callTool({ name: "check", arguments: {} });

    expect(result.isError).toBe(true);
    expect(parsePayload(firstTextContent(result)).error).toMatch(/Invalid JSON in config file/);
  });

  it("stringifies a thrown value that is not an Error", async () => {
    const base = fixtureSession();
    let armed = false;
    const hostile: ProjectSession = {
      root: base.root,
      indexedHead: base.indexedHead,
      get graph() {
        if (armed) throwValue("graph store unavailable");
        return base.graph;
      },
    };
    const client = await connectSession(hostile, registerTools);
    armed = true;

    const result = await client.callTool({ name: "check", arguments: {} });

    expect(result.isError).toBe(true);
    expect(parsePayload(firstTextContent(result))).toEqual({ error: "graph store unavailable" });
  });
});

describe("operation tool results", () => {
  it("answers get_groups with a message when the project has no files", async () => {
    const client = await connectSession({ graph: emptyGraph(), root: "/nonexistent-empty-root", indexedHead: "none" }, registerTools);

    const result = await client.callTool({ name: "get_groups", arguments: {} });

    expect(result.isError).toBeUndefined();
    const payload = parsePayload(firstTextContent(result));
    expect(payload.message).toBe("No groups found.");
    expect(payload).not.toHaveProperty("groups");
    expect(Array.isArray(payload.nextSteps)).toBe(true);
  });

  it("answers get_groups with the groups when the project has files", async () => {
    const mcp = await createFixtureMcp(registerTools);

    const payload = await mcp.callTool("get_groups");

    expect(Array.isArray(payload.groups)).toBe(true);
    expect(payload).not.toHaveProperty("message");
  });

  it("returns the input validation error for a missing required argument", async () => {
    const mcp = await createFixtureMcp(registerTools);

    const { payload, isError } = await mcp.callToolWithMeta("get_dependents", {});

    expect(isError).toBe(true);
    expect(payload.error).toBe("filePath: Required");
  });

  it("adds the git hint to a failed detect_changes outside a repository", async () => {
    const repo = createTempRepo({ "src/a.ts": "export const a = 1;\n" }, { git: false });
    const graph = buildRepoGraph(repo.dir);
    const client = await connectSession({ graph, root: repo.dir, indexedHead: "none" }, registerTools);

    const result = await client.callTool({ name: "detect_changes", arguments: {} });

    expect(result.isError).toBe(true);
    expect(parsePayload(firstTextContent(result)).nextSteps).toEqual(["Ensure you are in a git repository"]);
  });
});

describe("map-derived tools", () => {
  it("returns the scope graph of a focused map without symbol nodes", async () => {
    const mcp = await createFixtureMcp(registerTools);

    const payload = await mcp.callTool("get_scope_graph", { focus: "index.ts" });

    expect(typeof payload.summary).toBe("string");
    expect(String(payload.summary)).toContain("Scope graph for index.ts");
    const nodes = z.array(z.object({ kind: z.string() })).parse(payload.nodes);
    expect(nodes.every((node) => ["file", "test", "scope"].includes(node.kind))).toBe(true);
    expect(Array.isArray(payload.nextSteps)).toBe(true);
  });

  it("names the scope graph after the scope when no focus is given", async () => {
    const mcp = await createFixtureMcp(registerTools);

    const payload = await mcp.callTool("get_scope_graph", { scope: "utils" });

    expect(String(payload.summary)).toContain("Scope graph for utils");
  });

  it("labels the scope graph of a project without files as the overview", async () => {
    const client = await connectSession({ graph: emptyGraph(), root: "/nonexistent-empty-root", indexedHead: "none" }, registerTools);

    const result = await client.callTool({ name: "get_scope_graph", arguments: {} });

    const payload = parsePayload(firstTextContent(result));
    expect(payload.summary).toBe("Scope graph for overview: 0 nodes, 0 edges.");
    expect(payload.nodes).toEqual([]);
    expect(payload.edges).toEqual([]);
    expect(payload.evidence).toEqual([]);
  });

  it("labels the scope graph of an unfocused whole-project map as the overview and still returns its focus node", async () => {
    const mcp = await createFixtureMcp(registerTools);

    const payload = await mcp.callTool("get_scope_graph");

    expect(String(payload.summary)).toMatch(/^Scope graph for overview: \d+ nodes, \d+ edges\.$/);
    expect(payload.focus).toBeDefined();
  });

  it("returns only the context pack from get_context_pack", async () => {
    const mcp = await createFixtureMcp(registerTools);

    const payload = await mcp.callTool("get_context_pack", { focus: "index.ts", contextBudget: 400 });

    expect(Object.keys(payload)).toEqual(expect.arrayContaining(["tokenBudget", "rankedFiles", "nextSteps"]));
    expect(payload).not.toHaveProperty("nodes");
  });
});

describe("test helper failure paths", () => {
  it("rejects a tool result without text content", () => {
    expect(() => firstTextContent({})).toThrow("MCP tool result did not include text content");
    expect(() => firstTextContent({ content: [] })).toThrow("did not include text content");
    expect(() => firstTextContent({ content: [{ type: "image", data: "" }] })).toThrow("did not include text content");
    expect(() => firstTextContent(null)).toThrow("did not include text content");
  });

  it("returns the first text block of a tool result", () => {
    expect(firstTextContent({ content: [{ type: "text", text: "hello" }, { type: "text", text: "later" }] })).toBe("hello");
  });

  it("rejects payload text that is not a JSON object", () => {
    expect(() => parsePayload("[1, 2]")).toThrow("MCP tool result was not a JSON object");
    expect(() => parsePayload("null")).toThrow("not a JSON object");
    expect(parsePayload('{"a":1}')).toEqual({ a: 1 });
  });
});
