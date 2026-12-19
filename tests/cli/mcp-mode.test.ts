import fs from "node:fs";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { registerTools } from "../../src/mcp/index.js";
import type { ProjectSession } from "../../src/types/index.js";
import { registerMcp, registerRootAction } from "../../src/cli/commands/mcp-mode.js";
import { cliRunner, createFixtureRepo, withoutProgress, type FixtureRepo } from "./harness.js";

const runCommand = cliRunner([registerMcp, registerRootAction]);

const repos: FixtureRepo[] = [];

function freshRepo(): FixtureRepo {
  const repo = createFixtureRepo();
  repos.push(repo);
  return repo;
}

afterEach(() => {
  for (const repo of repos.splice(0)) repo.cleanup();
});

const toolListSchema = z.object({ tools: z.array(z.object({ name: z.string() })) });

/** Serves the graph with the real MCP tool registration over an in-memory transport and lists what a client sees. */
async function listToolNames(session: ProjectSession): Promise<string[]> {
  const server = new McpServer({ name: "codebase-intelligence", version: "test" });
  registerTools(server, session);
  const client = new Client({ name: "cli-test", version: "1.0.0" });
  const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  const listed = toolListSchema.parse(await client.listTools());
  await client.close();
  return listed.tools.map((tool) => tool.name);
}

describe("MCP mode", () => {
  it.each([
    { label: "a bare path", args: (src: string) => [src] },
    { label: "--mcp", args: (src: string) => [src, "--mcp"] },
    { label: "the explicit mcp command", args: (src: string) => ["mcp", src] },
  ])("starts the MCP server with the loaded graph for $label", async ({ args }) => {
    const repo = freshRepo();
    const run = await runCommand(args(repo.src));
    expect(run.exitCode).toBe(0);
    expect(run.stdout).toBe("");
    expect(run.served.mcp).toHaveLength(1);
    const tools = await listToolNames(run.served.mcp[0]);
    expect(tools).toHaveLength(29);
    expect(tools).toContain("check");
  });

  it("does not persist an index unless --index is given", async () => {
    const repo = freshRepo();
    await runCommand([repo.src]);
    expect(fs.existsSync(path.join(repo.src, ".codebase-intelligence"))).toBe(false);
  });

  it("persists the index with --index on a bare path", async () => {
    const repo = freshRepo();
    const run = await runCommand([repo.src, "--index"]);
    expect(run.exitCode).toBe(0);
    expect(run.served.mcp).toHaveLength(1);
    expect(fs.existsSync(path.join(repo.src, ".codebase-intelligence", "meta.json"))).toBe(true);
  });

  it("--force re-indexes even when the index is current", async () => {
    const repo = freshRepo();
    await runCommand([repo.src, "--index"]);
    const forced = await runCommand([repo.src, "--index", "--force"]);
    expect(forced.exitCode).toBe(0);
    expect(withoutProgress(forced.stderr)).not.toContain("Using cached index");
    expect(forced.served.mcp).toHaveLength(1);
  });

  it("--status reports an index written before cache keys existed as legacy", async () => {
    const repo = freshRepo();
    await runCommand([repo.src, "--index"]);
    const metaPath = path.join(repo.src, ".codebase-intelligence", "meta.json");
    const meta = z.record(z.string(), z.unknown()).parse(JSON.parse(fs.readFileSync(metaPath, "utf-8")));
    delete meta["cacheKey"];
    fs.writeFileSync(metaPath, JSON.stringify(meta));
    const status = await runCommand([repo.src, "--status"]);
    expect(status.exitCode).toBe(0);
    expect(status.stderr).toContain("Cache key: legacy");
    expect(status.served.mcp).toHaveLength(0);
  });

  it("--status shows a shortened cache key for a current index", async () => {
    const repo = freshRepo();
    await runCommand([repo.src, "--index"]);
    const status = await runCommand([repo.src, "--status"]);
    expect(status.stderr).toMatch(/Cache key: [0-9a-f]{12}\n/);
  });
});
