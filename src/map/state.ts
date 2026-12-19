import { createHash } from "node:crypto";
import type { CodebaseGraph, FileMetrics, SymbolNode } from "../types/index.js";
import type {
  CodebaseMapEdge,
  CodebaseMapEdgeKind,
  CodebaseMapEvidence,
  CodebaseMapEvidenceKind,
  CodebaseMapNode,
} from "./types.js";

/** Mutable accumulator the map builders write nodes, edges and evidence into. */
export interface MapState {
  graph: CodebaseGraph;
  evidence: Map<string, CodebaseMapEvidence>;
  nodes: Map<string, CodebaseMapNode>;
  edges: Map<string, CodebaseMapEdge>;
}

export const FOCUS_FILE_BONUS = 10_000;
export const FOCUS_SYMBOL_BONUS = 9_000;
const SCOPE_NODE_SCORE = 8_000;

export function createMapState(graph: CodebaseGraph): MapState {
  return { graph, evidence: new Map(), nodes: new Map(), edges: new Map() };
}

function hashId(parts: readonly string[]): string {
  return createHash("sha1").update(parts.join("\0")).digest("hex").slice(0, 10);
}

export function addEvidence(
  state: MapState,
  kind: CodebaseMapEvidenceKind,
  summary: string,
  file?: string,
  symbol?: string,
): string {
  const id = `evidence-${hashId([kind, summary, file ?? "", symbol ?? ""])}`;
  if (!state.evidence.has(id)) {
    state.evidence.set(id, { id, kind, summary, file, symbol });
  }
  return id;
}

function addEvidenceId(ids: string[], id: string): string[] {
  return ids.includes(id) ? ids : [...ids, id];
}

export function fileNodeId(file: string): string {
  return `file:${file}`;
}

export function symbolNodeId(symbol: SymbolNode): string {
  return `symbol:${symbol.id}`;
}

function scopeNodeId(scope: string): string {
  return `scope:${scope}`;
}

export function graphFileNode(graph: CodebaseGraph, file: string): CodebaseGraph["nodes"][number] | undefined {
  return graph.nodes.find((node) => node.type === "file" && node.id === file);
}

function fileScore(metrics: FileMetrics | undefined, isFocus: boolean): number {
  const base = metrics
    ? (metrics.pageRank * 1000) + (metrics.fanIn * 20) + (metrics.fanOut * 10) + metrics.blastRadius
    : 0;
  return isFocus ? base + FOCUS_FILE_BONUS : base;
}

function symbolScore(symbol: SymbolNode, graph: CodebaseGraph, isFocus: boolean): number {
  const metrics = graph.symbolMetrics.get(symbol.id);
  const base = metrics
    ? (metrics.pageRank * 1000) + (metrics.fanIn * 20) + (metrics.fanOut * 10) + metrics.betweenness
    : symbol.loc;
  return isFocus ? base + FOCUS_SYMBOL_BONUS : base;
}

export function addFileNode(state: MapState, file: string, evidenceId: string, isFocus = false): CodebaseMapNode {
  const id = fileNodeId(file);
  const existing = state.nodes.get(id);
  const metrics = state.graph.fileMetrics.get(file);
  if (existing) {
    existing.evidenceIds = addEvidenceId(existing.evidenceIds, evidenceId);
    existing.score = Math.max(existing.score, fileScore(metrics, isFocus));
    return existing;
  }

  const graphNode = graphFileNode(state.graph, file);
  const node: CodebaseMapNode = {
    id,
    kind: metrics?.isTestFile ? "test" : "file",
    label: file,
    file,
    loc: graphNode?.loc,
    module: graphNode?.module,
    score: fileScore(metrics, isFocus),
    evidenceIds: [evidenceId],
  };
  state.nodes.set(id, node);
  return node;
}

export function addSymbolNode(state: MapState, symbol: SymbolNode, evidenceId: string, isFocus = false): CodebaseMapNode {
  const id = symbolNodeId(symbol);
  const existing = state.nodes.get(id);
  if (existing) {
    existing.evidenceIds = addEvidenceId(existing.evidenceIds, evidenceId);
    existing.score = Math.max(existing.score, symbolScore(symbol, state.graph, isFocus));
    return existing;
  }

  const node: CodebaseMapNode = {
    id,
    kind: "symbol",
    label: symbol.name,
    file: symbol.file,
    symbol: symbol.name,
    type: symbol.type,
    loc: symbol.loc,
    score: symbolScore(symbol, state.graph, isFocus),
    evidenceIds: [evidenceId],
  };
  state.nodes.set(id, node);
  return node;
}

export function addScopeNode(state: MapState, scope: string): CodebaseMapNode {
  const id = scopeNodeId(scope);
  const evidenceId = addEvidence(state, "scope", `Scope filter ${scope}`, scope);
  const existing = state.nodes.get(id);
  if (existing) {
    existing.evidenceIds = addEvidenceId(existing.evidenceIds, evidenceId);
    return existing;
  }
  const node: CodebaseMapNode = {
    id,
    kind: "scope",
    label: scope,
    file: scope,
    score: SCOPE_NODE_SCORE,
    evidenceIds: [evidenceId],
  };
  state.nodes.set(id, node);
  return node;
}

export function addEdge(
  state: MapState,
  kind: CodebaseMapEdgeKind,
  from: string,
  to: string,
  label: string,
  weight: number,
  evidenceId: string,
): void {
  const id = `edge-${hashId([kind, from, to, label])}`;
  const existing = state.edges.get(id);
  if (existing) {
    existing.evidenceIds = addEvidenceId(existing.evidenceIds, evidenceId);
    existing.weight = Math.max(existing.weight, weight);
    return;
  }
  state.edges.set(id, { id, kind, from, to, label, weight, evidenceIds: [evidenceId] });
}
