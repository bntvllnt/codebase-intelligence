import type { CodebaseGraph, ProcessFlow, ProcessStep } from "../types/index.js";

interface EntryPoint {
  file: string;
  symbol: string;
  symbolId: string;
}

interface OutEdge {
  target: string;
  calleeSymbol: string;
}

interface QueuedSymbol {
  symbolId: string;
  file: string;
  symbol: string;
  step: number;
}

const SYMBOL_ID_SEPARATOR = "::";

/** Detect entry points: symbols with no inbound call edges in the call graph. */
export function detectEntryPoints(graph: CodebaseGraph): EntryPoint[] {
  const calledSymbolIds = new Set(graph.callEdges.map((e) => e.target));

  const entryPoints: EntryPoint[] = [];
  for (const sym of graph.symbolNodes) {
    if (sym.type !== "function" && sym.type !== "class") continue;
    if (!calledSymbolIds.has(sym.id)) {
      entryPoints.push({ file: sym.file, symbol: sym.name, symbolId: sym.id });
    }
  }

  return entryPoints;
}

function indexOutEdges(graph: CodebaseGraph): Map<string, OutEdge[]> {
  const outEdges = new Map<string, OutEdge[]>();
  for (const edge of graph.callEdges) {
    const existing = outEdges.get(edge.source) ?? [];
    existing.push({ target: edge.target, calleeSymbol: edge.calleeSymbol });
    outEdges.set(edge.source, existing);
  }
  return outEdges;
}

function queueCallee(edge: OutEdge, step: number): QueuedSymbol {
  const fileLength = edge.target.length - edge.calleeSymbol.length - SYMBOL_ID_SEPARATOR.length;
  return { symbolId: edge.target, file: edge.target.slice(0, fileLength), symbol: edge.calleeSymbol, step };
}

function traceFrom(entry: EntryPoint, outEdges: Map<string, OutEdge[]>): ProcessStep[] {
  const steps: ProcessStep[] = [];
  const visited = new Set<string>([entry.symbolId]);
  const queue: QueuedSymbol[] = [{ symbolId: entry.symbolId, file: entry.file, symbol: entry.symbol, step: 0 }];

  for (let head = 0; head < queue.length; head++) {
    const current = queue[head];
    steps.push({ step: current.step, file: current.file, symbol: current.symbol });

    for (const edge of outEdges.get(current.symbolId) ?? []) {
      if (visited.has(edge.target)) continue;
      visited.add(edge.target);
      queue.push(queueCallee(edge, current.step + 1));
    }
  }

  return steps;
}

function touchedModules(steps: ProcessStep[]): string[] {
  return [...new Set(steps.map((s) => {
    const parts = s.file.split("/");
    return parts.length >= 2 ? parts[parts.length - 2] : parts[0];
  }))];
}

function toProcessFlow(entry: EntryPoint, steps: ProcessStep[]): ProcessFlow {
  return {
    name: entry.symbol,
    entryPoint: { file: entry.file, symbol: entry.symbol },
    steps,
    depth: steps.reduce((max, s) => Math.max(max, s.step), 0),
    modulesTouched: touchedModules(steps),
  };
}

/** Trace execution processes from entry points through the call graph via BFS, deepest first. */
export function traceProcesses(graph: CodebaseGraph): ProcessFlow[] {
  const outEdges = indexOutEdges(graph);
  return detectEntryPoints(graph)
    .map((entry) => toProcessFlow(entry, traceFrom(entry, outEdges)))
    .sort((a, b) => b.depth - a.depth);
}
