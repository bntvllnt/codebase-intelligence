import type { GraphEdge } from "../types/index.js";
import { addEdge, addEvidence, fileNodeId, symbolNodeId, type MapState } from "./state.js";
import type { CodebaseMapEdgeKind, CodebaseMapEvidenceKind } from "./types.js";

function addContainsEdges(state: MapState): void {
  for (const symbol of state.graph.symbolNodes) {
    const from = fileNodeId(symbol.file);
    const to = symbolNodeId(symbol);
    if (!state.nodes.has(from) || !state.nodes.has(to)) continue;
    const evidenceId = addEvidence(state, "contains", `${symbol.file} contains ${symbol.name}`, symbol.file, symbol.name);
    addEdge(state, "contains", from, to, "contains", 1, evidenceId);
  }
}

function addCallEdges(state: MapState): void {
  const { symbolNodes, callEdges } = state.graph;
  for (const edge of callEdges) {
    const sourceSymbol = symbolNodes.find((symbol) => symbol.id === edge.source);
    const targetSymbol = symbolNodes.find((symbol) => symbol.id === edge.target);
    if (!sourceSymbol || !targetSymbol) continue;
    const from = symbolNodeId(sourceSymbol);
    const to = symbolNodeId(targetSymbol);
    if (!state.nodes.has(from) || !state.nodes.has(to)) continue;
    const evidenceId = addEvidence(
      state,
      "call",
      `${edge.callerSymbol} calls ${edge.calleeSymbol}`,
      sourceSymbol.file,
      edge.callerSymbol,
    );
    addEdge(state, "calls", from, to, edge.confidence, 1, evidenceId);
  }
}

interface ImportEdgeFacts {
  kind: CodebaseMapEdgeKind;
  evidenceKind: CodebaseMapEvidenceKind;
  summary: string;
  label: string;
}

function importEdgeFacts(edge: GraphEdge): ImportEdgeFacts {
  const label = edge.symbols.length > 0 ? edge.symbols.join(",") : "imports";
  if (edge.symbols.includes("tests")) {
    return { kind: "tests", evidenceKind: "test", summary: `${edge.source} tests ${edge.target}`, label };
  }
  return { kind: "imports", evidenceKind: "import", summary: `${edge.source} imports ${edge.target}`, label };
}

function addImportEdges(state: MapState): void {
  for (const edge of state.graph.edges) {
    const from = fileNodeId(edge.source);
    const to = fileNodeId(edge.target);
    if (!state.nodes.has(from) || !state.nodes.has(to)) continue;
    const facts = importEdgeFacts(edge);
    const evidenceId = addEvidence(state, facts.evidenceKind, facts.summary, edge.source);
    addEdge(state, facts.kind, from, to, facts.label, edge.weight, evidenceId);
  }
}

/** Add contains, call and import/test edges between the nodes already selected into the map. */
export function addGraphEdges(state: MapState): void {
  addContainsEdges(state);
  addCallEdges(state);
  addImportEdges(state);
}
