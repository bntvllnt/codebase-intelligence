import type { CallEdge, SymbolNode } from "../types/index.js";
import {
  addEdge,
  addEvidence,
  addFileNode,
  addScopeNode,
  addSymbolNode,
  fileNodeId,
  type MapState,
} from "./state.js";
import type { CodebaseMapEvidenceKind, CodebaseMapNode } from "./types.js";

function symbolsForFile(state: MapState, file: string): SymbolNode[] {
  return state.graph.symbolNodes
    .filter((symbol) => symbol.file === file)
    .sort((left, right) =>
      Number(right.isExported === true) - Number(left.isExported === true)
      || left.name.localeCompare(right.name),
    );
}

function callEdgesForSymbol(state: MapState, symbolId: string): CallEdge[] {
  return state.graph.callEdges
    .filter((edge) => edge.source === symbolId || edge.target === symbolId)
    .sort((left, right) =>
      left.source.localeCompare(right.source)
      || left.target.localeCompare(right.target)
      || left.callerSymbol.localeCompare(right.callerSymbol)
      || left.calleeSymbol.localeCompare(right.calleeSymbol),
    );
}

function includeSymbol(state: MapState, symbol: SymbolNode, reason: CodebaseMapEvidenceKind, isFocus = false): CodebaseMapNode {
  const symbolEvidence = addEvidence(state, reason, `${symbol.name} in ${symbol.file}`, symbol.file, symbol.name);
  const fileEvidence = addEvidence(state, "metric", `${symbol.file} contains ${symbol.name}`, symbol.file, symbol.name);
  addFileNode(state, symbol.file, fileEvidence, isFocus);
  return addSymbolNode(state, symbol, symbolEvidence, isFocus);
}

function includeFile(state: MapState, file: string, reason: CodebaseMapEvidenceKind, isFocus = false): CodebaseMapNode {
  const evidenceId = addEvidence(state, reason, `${file} selected for map`, file);
  const node = addFileNode(state, file, evidenceId, isFocus);
  for (const symbol of symbolsForFile(state, file)) {
    includeSymbol(state, symbol, reason);
  }
  return node;
}

/** The focus symbol plus its callers and callees out to `depth` call hops (breadth-first). */
export function includeSymbolNeighborhood(state: MapState, focusSymbol: SymbolNode, depth: number): CodebaseMapNode {
  const focusNode = includeSymbol(state, focusSymbol, "focus", true);
  const symbolsById = new Map(state.graph.symbolNodes.map((symbol) => [symbol.id, symbol]));
  const queue: Array<{ symbolId: string; depth: number }> = [{ symbolId: focusSymbol.id, depth: 0 }];
  const visited = new Set<string>();

  while (queue.length > 0) {
    const current = queue.shift();
    if (!current || visited.has(current.symbolId)) continue;
    visited.add(current.symbolId);
    if (current.depth >= depth) continue;

    for (const edge of callEdgesForSymbol(state, current.symbolId)) {
      const nextId = edge.source === current.symbolId ? edge.target : edge.source;
      const nextSymbol = symbolsById.get(nextId);
      if (!nextSymbol) continue;
      includeSymbol(state, nextSymbol, "call");
      if (!visited.has(nextId)) queue.push({ symbolId: nextId, depth: current.depth + 1 });
    }
  }

  return focusNode;
}

function importNeighbors(state: MapState, file: string): string[] {
  return state.graph.edges
    .filter((edge) => edge.source === file || edge.target === file)
    .flatMap((edge) => [edge.source, edge.target])
    .filter((other) => other !== file && state.graph.fileMetrics.has(other))
    .sort();
}

/** The focus file and its importers/imports out to `depth` import hops (breadth-first). */
export function includeFileNeighborhood(state: MapState, focusFile: string, depth: number): CodebaseMapNode {
  const focusNode = includeFile(state, focusFile, "focus", true);
  const queue: Array<{ file: string; depth: number }> = [{ file: focusFile, depth: 0 }];
  const visited = new Set<string>();

  while (queue.length > 0) {
    const current = queue.shift();
    if (!current || visited.has(current.file)) continue;
    visited.add(current.file);
    if (current.depth >= depth) continue;
    for (const file of importNeighbors(state, current.file)) {
      includeFile(state, file, "import");
      if (!visited.has(file)) queue.push({ file, depth: current.depth + 1 });
    }
  }

  return focusNode;
}

/** A scope node plus every file under the scope prefix. */
export function includeScope(state: MapState, scope: string): CodebaseMapNode {
  const focusNode = addScopeNode(state, scope);
  const files = [...state.graph.fileMetrics.keys()]
    .filter((file) => file.startsWith(scope))
    .sort();
  for (const file of files) {
    includeFile(state, file, "scope");
  }
  return focusNode;
}

/** With no focus or scope: the eight highest-ranked non-test files. */
export function includeOverviewFallback(state: MapState): CodebaseMapNode | undefined {
  const topFiles = [...state.graph.fileMetrics.entries()]
    .filter(([, metrics]) => !metrics.isTestFile)
    .sort(([leftFile, left], [rightFile, right]) =>
      right.pageRank - left.pageRank
      || right.fanIn - left.fanIn
      || leftFile.localeCompare(rightFile),
    )
    .slice(0, 8);
  for (const [file] of topFiles) {
    includeFile(state, file, "metric");
  }
  return [...state.nodes.values()].find((node) => node.kind === "file");
}

/** Link each included implementation file to the test file that covers it. */
export function includeRelatedTests(state: MapState): void {
  const files = [...state.nodes.values()]
    .filter((node) => node.kind === "file" && node.file)
    .map((node) => node.file);
  for (const file of files) {
    if (!file) continue;
    const testFile = state.graph.fileMetrics.get(file)?.testFile;
    if (!testFile) continue;
    const evidenceId = addEvidence(state, "test", `${testFile} tests ${file}`, testFile);
    addFileNode(state, testFile, evidenceId);
    addEdge(state, "tests", fileNodeId(testFile), fileNodeId(file), "tests", 1, evidenceId);
  }
}
