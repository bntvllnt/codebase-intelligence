import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { operationList } from "../operations/index.js";
import type { ProjectSession } from "../types/index.js";
import { extraMcpTools } from "./map-tools.js";

/** Register the MCP resources backed by the project session. */
export function registerResources(server: McpServer, session: ProjectSession): void {
  const { graph } = session;
  server.resource(
    "clusters",
    "codebase://clusters",
    { description: "Community-detected clusters of related files" },
    async () => ({
      contents: [{
        uri: "codebase://clusters",
        text: JSON.stringify(graph.clusters, null, 2),
        mimeType: "application/json",
      }],
    })
  );

  server.resource(
    "processes",
    "codebase://processes",
    { description: "Execution flow traces from entry points through call graph" },
    async () => ({
      contents: [{
        uri: "codebase://processes",
        text: JSON.stringify(graph.processes, null, 2),
        mimeType: "application/json",
      }],
    })
  );

  server.resource(
    "setup",
    "codebase://setup",
    { description: "Onboarding guide for AI agents connecting to this codebase" },
    async () => {
            const setup = {
        project: "codebase-intelligence",
        totalFiles: graph.stats.totalFiles,
        totalFunctions: graph.stats.totalFunctions,
        modules: [...graph.moduleMetrics.keys()],
        availableTools: [...operationList.map((operation) => operation.mcpTool), ...extraMcpTools, "check"],
        indexedHead: session.indexedHead,
        gettingStarted: [
          "Call codebase_overview for a high-level map",
          "Use find_opportunities for a ranked improvement plan",
          "Use search to find specific files or symbols",
          "Use symbol_context to understand function call chains",
          "Use detect_changes to see what's changed since last index",
        ],
      };
      return {
        contents: [{
          uri: "codebase://setup",
          text: JSON.stringify(setup, null, 2),
          mimeType: "application/json",
        }],
      };
    }
  );
}
