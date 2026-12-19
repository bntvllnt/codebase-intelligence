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

type CallerEntry = { source: string; confidence: CallConfidence };

function matchesSymbolQuery(sym: SymbolNode, query: string): boolean {
  const fileStem = sym.file.split("/").pop()?.replace(".ts", "") ?? "";
  const classQualified = `${fileStem.charAt(0).toUpperCase()}${fileStem.slice(1)}.${sym.name}`;
  return (
    sym.id === query ||
    sym.name === query ||
    `${fileStem}::${sym.name}` === query ||
    classQualified === query
  );
}

/** Resolve a query to symbol ids, falling back to call-edge targets when no symbol node matches. */
function resolveTargets(graph: CodebaseGraph, query: string): string[] {
  const targetIds = graph.symbolNodes.filter((sym) => matchesSymbolQuery(sym, query)).map((sym) => sym.id);
  if (targetIds.length > 0) return targetIds;

  for (const edge of graph.callEdges) {
    const matches = edge.calleeSymbol === query || edge.target.endsWith(`::${query}`);
    if (matches && !targetIds.includes(edge.target)) {
      targetIds.push(edge.target);
    }
  }
  return targetIds;
}

function buildReverseEdges(graph: CodebaseGraph): Map<string, CallerEntry[]> {
  const reverseEdges = new Map<string, CallerEntry[]>();
  for (const edge of graph.callEdges) {
    const existing = reverseEdges.get(edge.target) ?? [];
    existing.push({ source: edge.source, confidence: edge.confidence });
    reverseEdges.set(edge.target, existing);
  }
  return reverseEdges;
}

/** Locate a call-graph node id as a file and symbol name, using the id itself when it has no symbol node. */
function describeSymbol(graph: CodebaseGraph, id: string): { file: string; symbol: string } {
  const sym = graph.symbolNodes.find((s) => s.id === id);
  if (sym) return { file: sym.file, symbol: sym.name };
  const parts = id.split("::");
  return { file: parts[0], symbol: parts[1] ?? id };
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
        affected.push({ ...describeSymbol(graph, caller.source), confidence: caller.confidence });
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
    const { file } = describeSymbol(graph, edge.source);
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
