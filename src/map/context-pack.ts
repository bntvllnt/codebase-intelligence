import type { CodebaseGraph } from "../types/index.js";
import { FOCUS_FILE_BONUS, FOCUS_SYMBOL_BONUS, graphFileNode } from "./state.js";
import type {
  CodebaseContextPack,
  CodebaseMapEvidence,
  CodebaseMapNode,
  ContextPackFile,
  ContextPackSymbol,
  ContextPackTest,
} from "./types.js";

const TEST_PRIORITY_BONUS = 8_500;

interface CandidateBase {
  priority: number;
  tokenEstimate: number;
  evidenceIds: string[];
  reason: string;
  file: string;
  /** Symbol name; empty for file and test candidates. */
  symbol: string;
}

interface FileCandidate extends CandidateBase {
  category: "file";
}

interface SymbolCandidate extends CandidateBase {
  category: "symbol";
}

interface TestCandidate extends CandidateBase {
  category: "test";
  covers: string;
}

type ContextCandidate = FileCandidate | SymbolCandidate | TestCandidate;

/** Options the context pack depends on. */
export interface ContextPackOptions {
  focus?: string;
  contextBudget: number;
}

function fileTokenEstimate(graph: CodebaseGraph, file: string): number {
  const loc = graphFileNode(graph, file)?.loc ?? 20;
  return Math.min(160, 80 + Math.ceil(loc / 2));
}

function symbolTokenEstimate(loc: number): number {
  return Math.min(120, 50 + loc * 5);
}

function candidatePriority(node: CodebaseMapNode): number {
  return node.kind === "test" ? node.score + TEST_PRIORITY_BONUS : node.score;
}

function evidenceIdsForNode(node: CodebaseMapNode): string[] {
  return [...node.evidenceIds].sort();
}

function coveredFileFor(graph: CodebaseGraph, testFile: string): string {
  const testEdge = graph.edges.find((edge) => edge.source === testFile && edge.symbols.includes("tests"));
  return testEdge?.target
    ?? [...graph.fileMetrics.entries()].find(([, metrics]) => metrics.testFile === testFile)?.[0]
    ?? "";
}

function fileCandidate(node: CodebaseMapNode, file: string, graph: CodebaseGraph): FileCandidate {
  return {
    category: "file",
    priority: candidatePriority(node),
    tokenEstimate: fileTokenEstimate(graph, file),
    evidenceIds: evidenceIdsForNode(node),
    file,
    symbol: "",
    reason: node.score >= FOCUS_FILE_BONUS ? "focus file" : "related file from focused graph",
  };
}

function symbolCandidate(node: CodebaseMapNode, file: string, symbolName: string, loc: number): SymbolCandidate {
  return {
    category: "symbol",
    priority: candidatePriority(node),
    tokenEstimate: symbolTokenEstimate(loc),
    evidenceIds: evidenceIdsForNode(node),
    file,
    symbol: symbolName,
    reason: node.score >= FOCUS_SYMBOL_BONUS ? "focus symbol" : "caller/callee symbol from focused graph",
  };
}

function testCandidate(node: CodebaseMapNode, file: string, graph: CodebaseGraph): TestCandidate {
  const covers = coveredFileFor(graph, file);
  return {
    category: "test",
    priority: candidatePriority(node),
    tokenEstimate: fileTokenEstimate(graph, file),
    evidenceIds: evidenceIdsForNode(node),
    file,
    symbol: "",
    covers,
    reason: covers ? `tests ${covers}` : "test file near focus",
  };
}

function candidateForNode(node: CodebaseMapNode, graph: CodebaseGraph): ContextCandidate | undefined {
  const { file, symbol, loc } = node;
  if (node.kind === "file" && file) return fileCandidate(node, file, graph);
  if (node.kind === "symbol" && file && symbol && loc !== undefined) return symbolCandidate(node, file, symbol, loc);
  if (node.kind === "test" && file) return testCandidate(node, file, graph);
  return undefined;
}

function compareCandidates(left: ContextCandidate, right: ContextCandidate): number {
  return right.priority - left.priority
    || left.category.localeCompare(right.category)
    || left.file.localeCompare(right.file)
    || left.symbol.localeCompare(right.symbol);
}

function contextCandidates(nodes: readonly CodebaseMapNode[], graph: CodebaseGraph): ContextCandidate[] {
  const candidates: ContextCandidate[] = [];
  for (const node of nodes) {
    const candidate = candidateForNode(node, graph);
    if (candidate) candidates.push(candidate);
  }
  return candidates.sort(compareCandidates);
}

function withinBudget(candidates: readonly ContextCandidate[], budget: number): ContextCandidate[] {
  const selected: ContextCandidate[] = [];
  let used = 0;
  for (const candidate of candidates) {
    if (used + candidate.tokenEstimate > budget) continue;
    used += candidate.tokenEstimate;
    selected.push(candidate);
  }
  return selected;
}

function nextCommands(focus: string | undefined, files: readonly ContextPackFile[], symbols: readonly ContextPackSymbol[]): string[] {
  const commands = [
    focus ? `codebase-intelligence map . --focus ${JSON.stringify(focus)} --json` : "codebase-intelligence map . --json",
  ];
  const topSymbol = symbols.at(0);
  if (topSymbol) commands.push(`codebase-intelligence symbol . ${JSON.stringify(topSymbol.symbol)} --json`);
  const topFile = files.at(0);
  if (topFile) commands.push(`codebase-intelligence file . ${JSON.stringify(topFile.path)} --json`);
  return commands;
}

/** Rank the map's nodes into the files, symbols and tests that fit the token budget, best first. */
export function buildContextPack(
  nodes: readonly CodebaseMapNode[],
  evidence: readonly CodebaseMapEvidence[],
  graph: CodebaseGraph,
  options: ContextPackOptions,
): CodebaseContextPack {
  const selected = withinBudget(contextCandidates(nodes, graph), options.contextBudget);
  const knownEvidence = new Set(evidence.map((item) => item.id));

  const rankedFiles: ContextPackFile[] = selected
    .filter((candidate): candidate is FileCandidate => candidate.category === "file")
    .map((candidate, index) => ({
      path: candidate.file,
      rank: index + 1,
      reason: candidate.reason,
      tokenEstimate: candidate.tokenEstimate,
      evidenceIds: candidate.evidenceIds,
    }));
  const rankedSymbols: ContextPackSymbol[] = selected
    .filter((candidate): candidate is SymbolCandidate => candidate.category === "symbol")
    .map((candidate, index) => ({
      file: candidate.file,
      symbol: candidate.symbol,
      rank: index + 1,
      reason: candidate.reason,
      tokenEstimate: candidate.tokenEstimate,
      evidenceIds: candidate.evidenceIds,
    }));
  const tests: ContextPackTest[] = selected
    .filter((candidate): candidate is TestCandidate => candidate.category === "test")
    .map((candidate, index) => ({
      path: candidate.file,
      covers: candidate.covers,
      rank: index + 1,
      reason: candidate.reason,
      tokenEstimate: candidate.tokenEstimate,
      evidenceIds: candidate.evidenceIds,
    }));

  const evidenceIds = new Set(selected.flatMap((candidate) => candidate.evidenceIds));
  return {
    tokenBudget: options.contextBudget,
    tokenEstimate: selected.reduce((total, candidate) => total + candidate.tokenEstimate, 0),
    rankedFiles,
    rankedSymbols,
    tests,
    evidenceIds: [...evidenceIds].filter((id) => knownEvidence.has(id)).sort(),
    nextCommands: nextCommands(options.focus, rankedFiles, rankedSymbols),
  };
}
