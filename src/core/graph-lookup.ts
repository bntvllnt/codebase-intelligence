import type { CodebaseGraph, GraphNode } from "../types/index.js";

/** Index graph nodes by id for repeated lookups. */
export function buildNodeById(graph: CodebaseGraph): Map<string, GraphNode> {
  return new Map(graph.nodes.map((node) => [node.id, node]));
}
