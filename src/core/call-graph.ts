import type { CodebaseGraph, SymbolMetrics, SymbolNode, SymbolTypeFacts } from "../types/index.js";

export interface SymbolContextResult {
  name: string; file: string; type: string; loc: number;
  isDefault: boolean; complexity: number;
  typeFacts?: SymbolTypeFacts;
  fanIn: number; fanOut: number; pageRank: number; betweenness: number;
  callers: Array<{ symbol: string; file: string; confidence: string }>;
  callees: Array<{ symbol: string; file: string; confidence: string }>;
}

export type SymbolContextError = { error: string };

function findSymbol(
  graph: CodebaseGraph,
  symbolName: string,
): { symNode: SymbolNode; sym: SymbolMetrics } | undefined {
  const symNode = graph.symbolNodes.find(
    (candidate) => candidate.name === symbolName || candidate.id.endsWith(`::${symbolName}`),
  );
  const sym = symNode && graph.symbolMetrics.get(symNode.id);
  return symNode && sym ? { symNode, sym } : undefined;
}

export function computeSymbolContext(
  graph: CodebaseGraph,
  symbolName: string,
): SymbolContextResult | SymbolContextError {
  const found = findSymbol(graph, symbolName);
  if (!found) {
    return { error: `Symbol not found: ${symbolName}` };
  }

  const { symNode, sym } = found;
  const callers = graph.callEdges
    .filter((e) => e.calleeSymbol === symbolName || e.target === sym.symbolId)
    .map((e) => ({ symbol: e.callerSymbol, file: e.source.split("::")[0], confidence: e.confidence }));

  const callees = graph.callEdges
    .filter((e) => e.callerSymbol === symbolName || e.source === sym.symbolId)
    .map((e) => ({ symbol: e.calleeSymbol, file: e.target.split("::")[0], confidence: e.confidence }));

  return {
    name: sym.name, file: sym.file,
    type: symNode.type, loc: symNode.loc,
    isDefault: symNode.isDefault, complexity: symNode.complexity,
    typeFacts: symNode.typeFacts,
    fanIn: sym.fanIn, fanOut: sym.fanOut,
    pageRank: Math.round(sym.pageRank * 10000) / 10000,
    betweenness: Math.round(sym.betweenness * 10000) / 10000,
    callers, callees,
  };
}

export interface ProcessesResult {
  processes: Array<{
    name: string; entryPoint: { file: string; symbol: string };
    steps: Array<{ step: number; file: string; symbol: string }>;
    depth: number; modulesTouched: string[];
  }>;
  totalProcesses: number;
}

export function computeProcesses(
  graph: CodebaseGraph,
  entryPoint?: string,
  limit?: number,
): ProcessesResult {
  let processes = graph.processes;
  if (entryPoint) {
    processes = processes.filter((p) =>
      p.entryPoint.symbol === entryPoint ||
      p.name.toLowerCase().includes(entryPoint.toLowerCase())
    );
  }
  if (limit) {
    processes = processes.slice(0, limit);
  }

  return {
    processes: processes.map((p) => ({
      name: p.name, entryPoint: p.entryPoint,
      steps: p.steps, depth: p.depth, modulesTouched: p.modulesTouched,
    })),
    totalProcesses: graph.processes.length,
  };
}
