import { createRequire } from "module";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { runCheck } from "../rules/check.js";
import { formatJson } from "../rules/format.js";
import type { ProjectSession } from "../types/index.js";
import { registerMapTools } from "./map-tools.js";
import { registerOperationTools } from "./operation-tools.js";
import { registerPrompts } from "./prompts.js";
import { registerResources } from "./resources.js";

const require = createRequire(import.meta.url);
const pkg = require("../../package.json") as { version: string };

/** Run the configured rules engine as an MCP tool. */
function registerCheckTool(server: McpServer, session: ProjectSession): void {
  server.tool(
    "check",
    "Run the configured rules engine and return findings with a pass/warn/fail verdict (rules + severities come from codebase-intelligence.json). Use when: linting a codebase or enforcing CI gates. Not for: architecture metrics (use analyze_forces)",
    {},
    async () => {
      try {
        const result = runCheck(session.graph, session.root);
        return { content: [{ type: "text" as const, text: formatJson(result) }] };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return {
          content: [{ type: "text" as const, text: JSON.stringify({ error: message }) }],
          isError: true,
        };
      }
    }
  );
}

/** Register all MCP tools on a server instance. Shared by stdio and HTTP transports. */
export function registerTools(server: McpServer, session: ProjectSession): void {
  registerOperationTools(server, session);
  registerMapTools(server, session);
  registerPrompts(server);
  registerResources(server, session);
  registerCheckTool(server, session);
}

export async function startMcpServer(session: ProjectSession): Promise<void> {
  const server = new McpServer({
    name: "codebase-intelligence",
    version: pkg.version,
  });

  registerTools(server, session);

  const transport = new StdioServerTransport();
  await server.connect(transport);
}
