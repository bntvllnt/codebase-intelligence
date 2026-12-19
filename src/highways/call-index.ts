import type { CallConfidence, CodebaseGraph, SymbolNode } from "../types/index.js";
import type { HighwayStep } from "./types.js";

export interface EdgeTarget {
  target: string;
  confidence: CallConfidence;
}

/** Symbol lookup plus caller-sorted outgoing call edges, built once per analysis. */
export interface CallIndex {
  symbolsById: Map<string, SymbolNode>;
  outEdges: Map<string, EdgeTarget[]>;
}

export function symbolStep(symbol: SymbolNode): HighwayStep {
  return { id: symbol.id, file: symbol.file, symbol: symbol.name };
}

export function compareSteps(left: HighwayStep, right: HighwayStep): number {
  return left.file.localeCompare(right.file) || left.symbol.localeCompare(right.symbol);
}

function buildOutEdges(graph: CodebaseGraph): Map<string, EdgeTarget[]> {
  const outEdges = new Map<string, EdgeTarget[]>();
  for (const edge of graph.callEdges) {
    const targets = outEdges.get(edge.source) ?? [];
    targets.push({ target: edge.target, confidence: edge.confidence });
    outEdges.set(edge.source, targets);
  }
  for (const targets of outEdges.values()) {
    targets.sort((left, right) => left.target.localeCompare(right.target));
  }
  return outEdges;
}

export function buildCallIndex(graph: CodebaseGraph): CallIndex {
  return {
    symbolsById: new Map(graph.symbolNodes.map((symbol) => [symbol.id, symbol])),
    outEdges: buildOutEdges(graph),
  };
}

/** Symbols a symbol calls directly, as steps sorted by file then name. */
export function directCallees(index: CallIndex, symbolId: string): HighwayStep[] {
  return (index.outEdges.get(symbolId) ?? [])
    .map((edge) => index.symbolsById.get(edge.target))
    .filter((symbol): symbol is SymbolNode => Boolean(symbol))
    .map(symbolStep)
    .sort(compareSteps);
}

export function reachableFrom(startId: string, targetId: string, index: CallIndex): boolean {
  const queue = [startId];
  const visited = new Set<string>();
  while (queue.length > 0) {
    const current = queue.shift();
    if (!current || visited.has(current)) continue;
    if (current === targetId) return true;
    visited.add(current);
    for (const edge of index.outEdges.get(current) ?? []) {
      if (!visited.has(edge.target)) queue.push(edge.target);
    }
  }
  return false;
}
