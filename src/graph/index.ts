import type Graph from "graphology";
import type { CallEdge, GraphEdge, GraphNode, ParsedFile, SymbolNode } from "../types/index.js";
import { buildCallGraph } from "./call-graph.js";
import { buildFileGraph } from "./file-graph.js";

export interface BuiltGraph {
  graph: Graph;
  callGraph: Graph;
  nodes: GraphNode[];
  edges: GraphEdge[];
  callEdges: CallEdge[];
  symbolNodes: SymbolNode[];
}

/** Build the file dependency graph and the symbol call graph from parsed files. */
export function buildGraph(files: ParsedFile[]): BuiltGraph {
  const { graph, nodes, edges } = buildFileGraph(files);
  const { callGraph, callEdges, symbolNodes } = buildCallGraph(files);
  return { graph, callGraph, nodes, edges, callEdges, symbolNodes };
}
