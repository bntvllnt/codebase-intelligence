import type { CodebaseGraph, SymbolTypeFacts } from "../types/index.js";

function normalizeFilePath(filePath: string): string {
  return filePath.replace(/\\/g, "/");
}

function stripCommonFilePrefix(normalizedPath: string): string {
  return normalizedPath.replace(/^(src|lib|app)\//, "");
}

function resolveFilePath(normalizedPath: string, graph: CodebaseGraph): string | undefined {
  if (graph.fileMetrics.has(normalizedPath)) return normalizedPath;
  const stripped = stripCommonFilePrefix(normalizedPath);
  if (stripped !== normalizedPath && graph.fileMetrics.has(stripped)) return stripped;
  return undefined;
}

function suggestSimilarPaths(queryPath: string, graph: CodebaseGraph): string[] {
  const allPaths = [...graph.fileMetrics.keys()];
  const queryLower = queryPath.toLowerCase();
  const queryBasename = queryPath.split("/").pop() ?? queryPath;
  const queryBasenameLower = queryBasename.toLowerCase();

  const scored = allPaths.map((p) => {
    const pLower = p.toLowerCase();
    const pBasename = (p.split("/").pop() ?? p).toLowerCase();
    let score = 0;
    if (pLower.includes(queryLower)) score += 10;
    if (pBasename === queryBasenameLower) score += 5;
    if (pLower.includes(queryBasenameLower)) score += 3;

    const shorter = queryLower.length < pLower.length ? queryLower : pLower;
    const longer = queryLower.length < pLower.length ? pLower : queryLower;
    let commonPrefix = 0;
    for (let i = 0; i < shorter.length; i++) {
      if (shorter[i] === longer[i]) commonPrefix++;
      else break;
    }
    score += commonPrefix * 0.1;

    return { path: p, score };
  });

  const matches = scored
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3)
    .map((s) => s.path);

  if (matches.length > 0) return matches;
  return allPaths.slice(0, 3);
}

export interface FileContextResult {
  path: string;
  loc: number;
  exports: Array<{ name: string; type: string; loc: number; typeFacts?: SymbolTypeFacts }>;
  imports: Array<{ from: string; symbols: string[]; isTypeOnly: boolean; weight: number }>;
  dependents: Array<{ path: string; symbols: string[]; isTypeOnly: boolean; weight: number }>;
  metrics: {
    pageRank: number;
    betweenness: number;
    fanIn: number;
    fanOut: number;
    coupling: number;
    tension: number;
    isBridge: boolean;
    churn: number;
    cyclomaticComplexity: number;
    cognitiveComplexity: number;
    blastRadius: number;
    deadExports: string[];
    totalExports: number;
    isPackageEntrypoint: boolean;
    packageEntrypointReason: string;
    hasTests: boolean;
    testFile: string;
    isTestFile: boolean;
  };
}

export type FileContextError = { error: string; suggestions: string[] };

export function computeFileContext(
  graph: CodebaseGraph,
  rawFilePath: string,
): FileContextResult | FileContextError {
  const normalizedPath = normalizeFilePath(rawFilePath);
  const filePath = resolveFilePath(normalizedPath, graph);
  if (!filePath) {
    const lookupPath = stripCommonFilePrefix(normalizedPath);
    return { error: `File not found in graph: ${lookupPath}`, suggestions: suggestSimilarPaths(lookupPath, graph) };
  }

  const metrics = graph.fileMetrics.get(filePath);
  if (!metrics) {
    return { error: `File not found in graph: ${filePath}`, suggestions: suggestSimilarPaths(filePath, graph) };
  }

  const node = graph.nodes.find((candidate) => candidate.id === filePath);
  const fileExports = graph.symbolNodes
    .filter((symbol) => symbol.file === filePath && symbol.isExported !== false)
    .map((symbol) => ({ name: symbol.name, type: symbol.type, loc: symbol.loc, typeFacts: symbol.typeFacts }));

  const imports = graph.edges
    .filter((e) => e.source === filePath)
    .map((e) => ({ from: e.target, symbols: e.symbols, isTypeOnly: e.isTypeOnly, weight: e.weight }));

  const dependents = graph.edges
    .filter((e) => e.target === filePath)
    .map((e) => ({ path: e.source, symbols: e.symbols, isTypeOnly: e.isTypeOnly, weight: e.weight }));

  return {
    path: filePath,
    loc: node?.loc ?? 0,
    exports: fileExports,
    imports,
    dependents,
    metrics: {
      pageRank: Math.round(metrics.pageRank * 1000) / 1000,
      betweenness: Math.round(metrics.betweenness * 100) / 100,
      fanIn: metrics.fanIn,
      fanOut: metrics.fanOut,
      coupling: Math.round(metrics.coupling * 100) / 100,
      tension: metrics.tension,
      isBridge: metrics.isBridge,
      churn: metrics.churn,
      cyclomaticComplexity: metrics.cyclomaticComplexity,
      cognitiveComplexity: metrics.cognitiveComplexity ?? metrics.cyclomaticComplexity,
      blastRadius: metrics.blastRadius,
      deadExports: metrics.deadExports,
      totalExports: metrics.totalExports,
      isPackageEntrypoint: metrics.isPackageEntrypoint,
      packageEntrypointReason: metrics.packageEntrypointReason,
      hasTests: metrics.hasTests,
      testFile: metrics.testFile,
      isTestFile: metrics.isTestFile,
    },
  };
}
