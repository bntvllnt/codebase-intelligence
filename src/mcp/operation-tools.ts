import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { operations } from "../operations/index.js";
import { parseOperationInput, runOperation } from "../operations/run.js";
import type { Operation } from "../operations/types.js";
import type { ProjectSession } from "../types/index.js";
import { getHintsForOperation } from "./hints.js";
import { errorPayload, jsonToolResult } from "./tool-results.js";

interface OperationToolOptions<TResult> {
  toolName?: string;
  description?: string;
  successPayload?: (data: TResult) => object;
  errorNextSteps?: string[];
}

function withNextSteps<TInput extends object, TResult>(
  operation: Operation<TInput, TResult>,
  payload: object,
): object {
  return { ...payload, nextSteps: getHintsForOperation(operation.name) };
}

function mcpInputSchema<TInput extends object, TResult>(
  operation: Operation<TInput, TResult>,
): z.ZodType<Record<string, unknown>> {
  const shape: z.ZodRawShape = {};
  for (const [key, schema] of Object.entries(operation.inputShape)) {
    shape[key] = schema.catch((context: { input: unknown }) => context.input);
  }
  return z.object(shape).passthrough();
}

/**
 * Register one MCP tool that runs an operation and answers with its payload plus next steps.
 *
 * @param server - Server the tool is registered on.
 * @param session - Project session the operation runs against.
 * @param operation - Operation to expose.
 * @param options - Overrides for the tool name and description, the success payload, and the next steps on errors.
 */
export function registerOperationTool<TInput extends object, TResult extends object>(
  server: McpServer,
  session: ProjectSession,
  operation: Operation<TInput, TResult>,
  options: OperationToolOptions<TResult> = {},
): void {
  server.registerTool(
    options.toolName ?? operation.mcpTool,
    {
      description: options.description ?? operation.description,
      inputSchema: mcpInputSchema(operation),
    },
    async (rawInput) => {
      const parsed = parseOperationInput(operation, rawInput);
      if (!parsed.ok) {
        return jsonToolResult({ error: parsed.error }, true);
      }

      const result = runOperation(operation, session.graph, parsed.data, { rootDir: session.root });
      if (!result.ok) {
        return jsonToolResult(errorPayload(result, options.errorNextSteps), true);
      }

      const payload = options.successPayload ? options.successPayload(result.data) : result.data;
      return jsonToolResult(withNextSteps(operation, payload));
    },
  );
}

/** Register one MCP tool per registered operation, in registry order. */
export function registerOperationTools(server: McpServer, session: ProjectSession): void {
  registerOperationTool(server, session, operations.overview);
  registerOperationTool(server, session, operations.fileContext);
  registerOperationTool(server, session, operations.dependents);
  registerOperationTool(server, session, operations.hotspots);
  registerOperationTool(server, session, operations.moduleStructure);
  registerOperationTool(server, session, operations.forces);
  registerOperationTool(server, session, operations.deadExports);
  registerOperationTool(server, session, operations.opportunities);
  registerOperationTool(server, session, operations.duplication);
  registerOperationTool(server, session, operations.groups, {
    successPayload: (computed) => computed.groups.length === 0 ? { message: "No groups found." } : computed,
  });
  registerOperationTool(server, session, operations.symbolContext);
  registerOperationTool(server, session, operations.search);
  registerOperationTool(server, session, operations.changes, {
    errorNextSteps: ["Ensure you are in a git repository"],
  });
  registerOperationTool(server, session, operations.impact);
  registerOperationTool(server, session, operations.rename);
  registerOperationTool(server, session, operations.processes);
  registerOperationTool(server, session, operations.codebaseMap);
  registerOperationTool(server, session, operations.contentDrift);
  registerOperationTool(server, session, operations.health);
  registerOperationTool(server, session, operations.boundaries);
  registerOperationTool(server, session, operations.highways);
  registerOperationTool(server, session, operations.clusters);
  registerOperationTool(server, session, operations.ownership);
  registerOperationTool(server, session, operations.architectureRecommendations);
  registerOperationTool(server, session, operations.lspSnapshot);
  registerOperationTool(server, session, operations.workspaces);
}
