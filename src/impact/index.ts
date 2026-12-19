import type { CodebaseGraph, CallConfidence, SymbolNode } from "../types/index.js";

export interface AffectedSymbol {
  file: string;
  symbol: string;
  confidence: CallConfidence;
}

export interface ImpactLevel {
  depth: number;
  risk: "WILL BREAK" | "LIKELY" | "MAY NEED TESTING";
  affected: AffectedSymbol[];
}

export interface ImpactResult {
  symbol: string;
  levels: ImpactLevel[];
  totalAffected: number;
  notFound?: boolean;
}

export interface RenameReference {
  file: string;
  symbol: string;
  confidence: CallConfidence;
}

export interface RenameResult {
  dryRun: boolean;
  oldName: string;
  newName: string;
  references: RenameReference[];
  totalReferences: number;
}

function riskForDepth(depth: number): ImpactLevel["risk"] {
  if (depth === 1) return "WILL BREAK";
  if (depth === 2) return "LIKELY";
  return "MAY NEED TESTING";
}

/** Deepest caller level that is still collected before the traversal stops. */
const MAX_IMPACT_DEPTH = 21;

type CallerEntry = { source: string; symbol: string; confidence: CallConfidence };

function matchesSymbolQuery(sym: SymbolNode, query: string): boolean {
  const fileStem = sym.file.slice(sym.file.lastIndexOf("/") + 1).replace(".ts", "");
  const classQualified = `${fileStem.charAt(0).toUpperCase()}${fileStem.slice(1)}.${sym.name}`;
  return (
    sym.id === query ||
    sym.name === query ||
    `${fileStem}::${sym.name}` === query ||
    classQualified === query
  );
}

/** Resolve a query to the ids of the symbol nodes it names; every call-edge endpoint has a symbol node. */
function resolveTargets(graph: CodebaseGraph, query: string): string[] {
  return graph.symbolNodes.filter((sym) => matchesSymbolQuery(sym, query)).map((sym) => sym.id);
}

function buildReverseEdges(graph: CodebaseGraph): Map<string, CallerEntry[]> {
  const reverseEdges = new Map<string, CallerEntry[]>();
  for (const edge of graph.callEdges) {
    const existing = reverseEdges.get(edge.target) ?? [];
    existing.push({ source: edge.source, symbol: edge.callerSymbol, confidence: edge.confidence });
    reverseEdges.set(edge.target, existing);
  }
  return reverseEdges;
}

/** The file part of a `file::symbol` call-graph node id (symbol names never contain `::`). */
function fileOfNodeId(id: string): string {
  return id.slice(0, id.lastIndexOf("::"));
}

export function impactAnalysis(graph: CodebaseGraph, symbolQuery: string): ImpactResult {
  const targetIds = resolveTargets(graph, symbolQuery);
  if (targetIds.length === 0) {
    return { symbol: symbolQuery, levels: [], totalAffected: 0, notFound: true };
  }

  const reverseEdges = buildReverseEdges(graph);
  const visited = new Set<string>(targetIds);
  let currentFrontier = [...targetIds];
  const levels: ImpactLevel[] = [];

  for (let depth = 1; currentFrontier.length > 0 && depth <= MAX_IMPACT_DEPTH; depth++) {
    const nextFrontier: string[] = [];
    const affected: AffectedSymbol[] = [];

    for (const nodeId of currentFrontier) {
      for (const caller of reverseEdges.get(nodeId) ?? []) {
        if (visited.has(caller.source)) continue;
        visited.add(caller.source);
        nextFrontier.push(caller.source);
        affected.push({ file: fileOfNodeId(caller.source), symbol: caller.symbol, confidence: caller.confidence });
      }
    }

    if (affected.length > 0) {
      levels.push({ depth, risk: riskForDepth(depth), affected });
    }
    currentFrontier = nextFrontier;
  }

  const totalAffected = levels.reduce((sum, l) => sum + l.affected.length, 0);
  return { symbol: symbolQuery, levels, totalAffected };
}

function collectSymbolReferences(graph: CodebaseGraph, oldName: string): RenameReference[] {
  return graph.symbolNodes
    .filter((sym) => sym.name === oldName)
    .map((sym) => ({ file: sym.file, symbol: sym.name, confidence: "type-resolved" }));
}

function addCallReferences(graph: CodebaseGraph, oldName: string, references: RenameReference[]): void {
  for (const edge of graph.callEdges) {
    if (edge.calleeSymbol !== oldName) continue;
    const file = fileOfNodeId(edge.source);
    if (!references.some((r) => r.file === file && r.symbol === oldName)) {
      references.push({ file, symbol: oldName, confidence: edge.confidence });
    }
  }
}

function addImportReferences(graph: CodebaseGraph, oldName: string, references: RenameReference[]): void {
  for (const edge of graph.edges) {
    if (edge.symbols.includes(oldName) && !references.some((r) => r.file === edge.source)) {
      references.push({ file: edge.source, symbol: oldName, confidence: "text-inferred" });
    }
  }
}

export function renameSymbol(
  graph: CodebaseGraph,
  oldName: string,
  newName: string,
  dryRun: boolean,
): RenameResult {
  const references = collectSymbolReferences(graph, oldName);
  addCallReferences(graph, oldName, references);
  addImportReferences(graph, oldName, references);

  return {
    dryRun,
    oldName,
    newName,
    references,
    totalReferences: references.length,
  };
}
