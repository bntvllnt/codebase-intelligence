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
  step: number;
}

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

function resolveStep(graph: CodebaseGraph, symbolId: string, step: number): ProcessStep {
  const sym = graph.symbolNodes.find((s) => s.id === symbolId);
  const file = sym ? sym.file : symbolId.split("::")[0];
  const symbol = sym ? sym.name : (symbolId.split("::")[1] ?? symbolId);
  return { step, file, symbol };
}

function traceFrom(graph: CodebaseGraph, entry: EntryPoint, outEdges: Map<string, OutEdge[]>): ProcessStep[] {
  const steps: ProcessStep[] = [];
  const visited = new Set<string>([entry.symbolId]);
  const queue: QueuedSymbol[] = [{ symbolId: entry.symbolId, step: 0 }];

  for (let head = 0; head < queue.length; head++) {
    const current = queue[head];
    steps.push(resolveStep(graph, current.symbolId, current.step));

    for (const edge of outEdges.get(current.symbolId) ?? []) {
      if (visited.has(edge.target)) continue;
      visited.add(edge.target);
      queue.push({ symbolId: edge.target, step: current.step + 1 });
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
    .map((entry) => toProcessFlow(entry, traceFrom(graph, entry, outEdges)))
    .sort((a, b) => b.depth - a.depth);
}
