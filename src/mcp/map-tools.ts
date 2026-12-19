import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { projectOperations } from "../operations/project-ops.js";
import type { CodebaseMapEdge, CodebaseMapEvidence, CodebaseMapNode, CodebaseMapResult } from "../map/index.js";
import type { ProjectSession } from "../types/index.js";
import { registerOperationTool } from "./operation-tools.js";

export const extraMcpTools = ["get_scope_graph", "get_context_pack"] as const;

function evidenceForMapSubset(
  evidence: readonly CodebaseMapEvidence[],
  nodes: readonly CodebaseMapNode[],
  edges: readonly CodebaseMapEdge[],
): CodebaseMapEvidence[] {
  const evidenceIds = new Set<string>();
  for (const node of nodes) {
    for (const id of node.evidenceIds) evidenceIds.add(id);
  }
  for (const edge of edges) {
    for (const id of edge.evidenceIds) evidenceIds.add(id);
  }
  return evidence.filter((item) => evidenceIds.has(item.id));
}

function scopeGraphPayload(result: CodebaseMapResult): Record<string, unknown> {
  const nodes = result.nodes.filter((node) => node.kind === "file" || node.kind === "test" || node.kind === "scope");
  const nodeIds = new Set(nodes.map((node) => node.id));
  const edges = result.edges.filter((edge) =>
    (edge.kind === "imports" || edge.kind === "tests")
    && nodeIds.has(edge.from)
    && nodeIds.has(edge.to)
  );
  return {
    overview: result.overview,
    focus: result.focus,
    nodes,
    edges,
    evidence: evidenceForMapSubset(result.evidence, result.focus ? [...nodes, result.focus] : nodes, edges),
    summary: `Scope graph for ${result.overview.focus ?? result.overview.scope ?? "overview"}: ${nodes.length} nodes, ${edges.length} edges.`,
  };
}

/** Register the tools derived from the codebase map operation. */
export function registerMapTools(server: McpServer, session: ProjectSession): void {
  registerOperationTool(server, session, projectOperations.codebaseMap, {
    toolName: "get_scope_graph",
    description: "Return the file/scope view from a focused codebase map: nodes, imports/tests edges, evidence, and next steps. Use when an agent needs graph topology without symbol details.",
    successPayload: scopeGraphPayload,
  });
  registerOperationTool(server, session, projectOperations.codebaseMap, {
    toolName: "get_context_pack",
    description: "Return only the token-bounded context pack from a focused codebase map. Use before sending compact code context to an LLM.",
    successPayload: (result) => result.contextPack,
  });
}
