export const CODEBASE_MAP_FORMATS = ["json", "markdown", "dot", "graphml"] as const;

export type CodebaseMapFormat = typeof CODEBASE_MAP_FORMATS[number];
export type CodebaseMapNodeKind = "file" | "symbol" | "test" | "scope";
export type CodebaseMapEdgeKind = "calls" | "contains" | "imports" | "tests";
export type CodebaseMapEvidenceKind = "focus" | "metric" | "call" | "contains" | "import" | "test" | "scope";

export interface CodebaseMapOptions {
  focus?: string;
  scope?: string;
  depth?: number;
  format?: CodebaseMapFormat;
  contextBudget?: number;
}

export interface CodebaseMapEvidence {
  id: string;
  kind: CodebaseMapEvidenceKind;
  summary: string;
  file?: string;
  symbol?: string;
}

export interface CodebaseMapNode {
  id: string;
  kind: CodebaseMapNodeKind;
  label: string;
  file?: string;
  symbol?: string;
  type?: string;
  loc?: number;
  module?: string;
  score: number;
  evidenceIds: string[];
}

export interface CodebaseMapEdge {
  id: string;
  kind: CodebaseMapEdgeKind;
  from: string;
  to: string;
  label: string;
  weight: number;
  evidenceIds: string[];
}

export interface CodebaseMapOverview {
  focus?: string;
  scope?: string;
  depth: number;
  contextBudget: number;
  totalNodes: number;
  totalEdges: number;
  totalEvidence: number;
}

export interface ContextPackFile {
  path: string;
  rank: number;
  reason: string;
  tokenEstimate: number;
  evidenceIds: string[];
}

export interface ContextPackSymbol {
  file: string;
  symbol: string;
  rank: number;
  reason: string;
  tokenEstimate: number;
  evidenceIds: string[];
}

export interface ContextPackTest {
  path: string;
  covers: string;
  rank: number;
  reason: string;
  tokenEstimate: number;
  evidenceIds: string[];
}

export interface CodebaseContextPack {
  tokenBudget: number;
  tokenEstimate: number;
  rankedFiles: ContextPackFile[];
  rankedSymbols: ContextPackSymbol[];
  tests: ContextPackTest[];
  evidenceIds: string[];
  nextCommands: string[];
}

export interface CodebaseMapResult {
  overview: CodebaseMapOverview;
  focus?: CodebaseMapNode;
  nodes: CodebaseMapNode[];
  edges: CodebaseMapEdge[];
  evidence: CodebaseMapEvidence[];
  contextPack: CodebaseContextPack;
  summary: string;
}
