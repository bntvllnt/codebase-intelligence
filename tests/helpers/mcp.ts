import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ProjectSession } from "../../src/types/index.js";
import { getFixturePipeline } from "./pipeline.js";
import { getFixtureSrcPath } from "./fixture-paths.js";

interface ToolPayload {
  payload: Record<string, unknown>;
  isError: boolean;
}

/** Function properties, not methods, so callers may destructure them. */
export interface FixtureMcp {
  readonly listTools: () => Promise<string[]>;
  readonly listToolMetadata: () => Promise<Array<{ name: string; inputSchema: unknown }>>;
  readonly callTool: (name: string, args?: Record<string, unknown>) => Promise<Record<string, unknown>>;
  readonly callToolWithMeta: (name: string, args?: Record<string, unknown>) => Promise<ToolPayload>;
}

function hasText(value: unknown): value is { text: string } {
  return typeof value === "object" && value !== null && "text" in value && typeof value.text === "string";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The text of the first content block of an MCP tool result; throws when there is none. */
export function firstTextContent(result: unknown): string {
  if (!isRecord(result) || !Array.isArray(result.content) || !hasText(result.content[0])) {
    throw new Error("MCP tool result did not include text content");
  }
  return result.content[0].text;
}

/** Parse tool result text as a JSON object; throws for any other JSON value. */
export function parsePayload(text: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(text);
  if (!isRecord(parsed)) {
    throw new Error("MCP tool result was not a JSON object");
  }
  return parsed;
}

/**
 * Registers tools on a server for a session: `registerTools` for the whole published server, or a narrower
 * registrar such as `registerOperationTools` when a suite only calls operation tools.
 */
export type ToolRegistrar = (server: McpServer, session: ProjectSession) => void;

/** Connect an in-memory MCP client to a server that serves the given project session. */
export async function connectSession(session: ProjectSession, register: ToolRegistrar): Promise<Client> {
  const server = new McpServer({ name: "test", version: "0.1.0" });
  register(server, session);

  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);

  const client = new Client({ name: "test-client", version: "0.1.0" });
  await client.connect(clientTransport);
  return client;
}

/** An MCP client over the fixture project's graph, served with the tools `register` adds. */
export async function createFixtureMcp(register: ToolRegistrar, rootDir = getFixtureSrcPath()): Promise<FixtureMcp> {
  const { codebaseGraph } = getFixturePipeline();
  const client = await connectSession({ graph: codebaseGraph, root: rootDir, indexedHead: "abc123-test" }, register);

  return {
    listTools: async (): Promise<string[]> => {
      const result = await client.listTools();
      return result.tools.map((tool) => tool.name);
    },
    listToolMetadata: async (): Promise<Array<{ name: string; inputSchema: unknown }>> => {
      const result = await client.listTools();
      return result.tools.map((tool) => ({
        name: tool.name,
        inputSchema: tool.inputSchema,
      }));
    },
    callTool: async (name: string, args: Record<string, unknown> = {}): Promise<Record<string, unknown>> => {
      const result = await client.callTool({ name, arguments: args });
      return parsePayload(firstTextContent(result));
    },
    callToolWithMeta: async (name: string, args: Record<string, unknown> = {}): Promise<ToolPayload> => {
      const result = await client.callTool({ name, arguments: args });
      return {
        payload: parsePayload(firstTextContent(result)),
        isError: result.isError === true,
      };
    },
  };
}
