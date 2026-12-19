import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { loadCodebaseGraph } from "../../src/graph-loader/index.js";
import type { ProjectSession } from "../../src/types/index.js";
import { connectSession, createFixtureMcp } from "../helpers/mcp.js";
import { getFixturePipeline } from "../helpers/pipeline.js";
import { createGitRepo, createTempDir, git, headOf, removeTempDirs, writeFile } from "./git-repo.js";
import { registerTools } from "../../src/mcp/index.js";

afterEach(removeTempDirs);

const setupSchema = z.object({ totalFiles: z.number(), indexedHead: z.string() });
const changesSchema = z.object({ changedFiles: z.array(z.string()) });
const errorSchema = z.object({ error: z.string() });

function loadSession(repo: string): ProjectSession {
  return loadCodebaseGraph({ targetPath: repo, cliVersion: "test", force: true, persist: false }).session;
}

async function readText(client: Client, uri: string): Promise<string> {
  const result = await client.readResource({ uri });
  const first = result.contents[0];
  if (!first || !("text" in first) || typeof first.text !== "string") throw new Error(`resource ${uri} has no text`);
  return first.text;
}

async function callText(client: Client, name: string, args: Record<string, unknown>): Promise<{ text: string; isError: boolean }> {
  const result = await client.callTool({ name, arguments: args });
  const parsed = z.object({ content: z.array(z.object({ text: z.string() })).min(1) }).parse(result);
  return { text: parsed.content[0].text, isError: result.isError === true };
}

async function readSetup(client: Client): Promise<z.infer<typeof setupSchema>> {
  return setupSchema.parse(JSON.parse(await readText(client, "codebase://setup")));
}

async function changedFiles(client: Client, scope: string): Promise<string[]> {
  const { text } = await callText(client, "detect_changes", { scope });
  return changesSchema.parse(JSON.parse(text)).changedFiles;
}

describe("MCP project session", () => {
  it("serves each connection its own graph, indexed HEAD and git root", async () => {
    const single = createGitRepo("cbi-session-single-", { "index.ts": "export const a = 1;\n" });
    const pair = createGitRepo("cbi-session-pair-", {
      "index.ts": "import { b } from './util.js';\nexport const a = b;\n",
      "util.ts": "export const b = 2;\n",
    });
    const singleSession = loadSession(single);
    const pairSession = loadSession(pair);
    const [singleClient, pairClient] = await Promise.all([connectSession(singleSession, registerTools), connectSession(pairSession, registerTools)]);

    expect(await readSetup(singleClient)).toMatchObject({ totalFiles: 1, indexedHead: headOf(single) });
    expect(await readSetup(pairClient)).toMatchObject({ totalFiles: 2, indexedHead: headOf(pair) });
    expect(singleSession.indexedHead).not.toBe(pairSession.indexedHead);

    writeFile(single, "index.ts", "export const a = 99;\n");
    expect(await changedFiles(singleClient, "unstaged")).toEqual(["index.ts"]);
    expect(await changedFiles(pairClient, "unstaged")).toEqual([]);
  });

  it("keeps each session's indexed HEAD while change detection follows the live working tree", async () => {
    const repo = createGitRepo("cbi-session-pinned-", { "index.ts": "export const a = 1;\n" });
    const first = loadSession(repo);
    const firstHead = headOf(repo);

    writeFile(repo, "index.ts", "export const a = 2;\n");
    git(repo, ["add", "-A"]);
    git(repo, ["commit", "-m", "next", "--no-gpg-sign"]);
    const second = loadSession(repo);

    expect(first.indexedHead).toBe(firstHead);
    expect(second.indexedHead).toBe(headOf(repo));
    expect(second.indexedHead).not.toBe(first.indexedHead);
    expect((await readSetup(await connectSession(first, registerTools))).indexedHead).toBe(firstHead);
    expect((await readSetup(await connectSession(second, registerTools))).indexedHead).toBe(second.indexedHead);
    const firstClient = await connectSession(first, registerTools);
    const secondClient = await connectSession(second, registerTools);
    expect(await changedFiles(firstClient, "all")).toEqual([]);
    expect(await changedFiles(secondClient, "all")).toEqual([]);

    writeFile(repo, "index.ts", "export const a = 3;\n");
    expect(await changedFiles(firstClient, "all")).toEqual(["index.ts"]);
    expect(await changedFiles(secondClient, "all")).toEqual(["index.ts"]);
  });

  it("reports a rules-engine failure from the check tool as an error payload", async () => {
    const repo = createGitRepo("cbi-session-check-", { "index.ts": "export const a = 1;\n" });
    const badConfig = createTempDir("cbi-session-badconfig-");
    writeFile(badConfig, "codebase-intelligence.json", "{ not valid json");
    const session: ProjectSession = { ...loadSession(repo), root: badConfig };
    const client = await connectSession(session, registerTools);

    const result = await callText(client, "check", {});

    expect(result.isError).toBe(true);
    expect(errorSchema.parse(JSON.parse(result.text)).error.length).toBeGreaterThan(0);
  });
});

describe("derived map tools", () => {
  it("rejects invalid input with the standard error envelope", async () => {
    const mcp = await createFixtureMcp(registerTools);

    for (const tool of ["get_scope_graph", "get_context_pack"]) {
      const result = await mcp.callToolWithMeta(tool, { depth: "deep" });
      expect(result.isError).toBe(true);
      expect(typeof result.payload.error).toBe("string");
    }
  });

  it("returns a focused scope graph with evidence and next steps", async () => {
    const { codebaseGraph } = getFixturePipeline();
    const mcp = await createFixtureMcp(registerTools);
    const focusFile = [...codebaseGraph.fileMetrics.keys()][0];

    const result = await mcp.callToolWithMeta("get_scope_graph", { focus: focusFile, depth: 1 });

    expect(result.isError).toBe(false);
    expect(result.payload.focus).toBeTruthy();
    expect(Array.isArray(result.payload.nodes)).toBe(true);
    expect(Array.isArray(result.payload.evidence)).toBe(true);
    expect(Array.isArray(result.payload.nextSteps)).toBe(true);
  });
});
