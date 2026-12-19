import type { CodebaseGraph } from "../types/index.js";
import { buildContextPack } from "./context-pack.js";
import { addGraphEdges } from "./edges.js";
import { findFocus, type FocusMatch } from "./focus.js";
import {
  includeFileNeighborhood,
  includeOverviewFallback,
  includeRelatedTests,
  includeScope,
  includeSymbolNeighborhood,
} from "./neighborhood.js";
import { createMapState, type MapState } from "./state.js";
import type {
  CodebaseMapEdge,
  CodebaseMapEvidence,
  CodebaseMapFormat,
  CodebaseMapNode,
  CodebaseMapOptions,
  CodebaseMapResult,
} from "./types.js";

export { CODEBASE_MAP_FORMATS } from "./types.js";
export type {
  CodebaseContextPack,
  CodebaseMapEdge,
  CodebaseMapEdgeKind,
  CodebaseMapEvidence,
  CodebaseMapEvidenceKind,
  CodebaseMapFormat,
  CodebaseMapNode,
  CodebaseMapNodeKind,
  CodebaseMapOptions,
  CodebaseMapOverview,
  CodebaseMapResult,
  ContextPackFile,
  ContextPackSymbol,
  ContextPackTest,
} from "./types.js";

const DEFAULT_DEPTH = 1;
const DEFAULT_CONTEXT_BUDGET = 1200;

interface NormalizedMapOptions {
  focus?: string;
  scope?: string;
  depth: number;
  contextBudget: number;
  format: CodebaseMapFormat;
}

function nonEmpty(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed === "" ? undefined : trimmed;
}

function normalizeOptions(options: CodebaseMapOptions): NormalizedMapOptions {
  return {
    focus: nonEmpty(options.focus),
    scope: nonEmpty(options.scope),
    depth: options.depth ?? DEFAULT_DEPTH,
    contextBudget: options.contextBudget ?? DEFAULT_CONTEXT_BUDGET,
    format: options.format ?? "markdown",
  };
}

function includeFocus(state: MapState, match: FocusMatch | undefined, depth: number): CodebaseMapNode | undefined {
  switch (match?.kind) {
    case "symbol":
      return includeSymbolNeighborhood(state, match.symbol, depth);
    case "file":
      return includeFileNeighborhood(state, match.file, depth);
    case "scope":
      return includeScope(state, match.scope);
    default:
      return includeOverviewFallback(state);
  }
}

function sortedNodes(nodes: Iterable<CodebaseMapNode>): CodebaseMapNode[] {
  return [...nodes].sort((left, right) =>
    right.score - left.score
    || left.kind.localeCompare(right.kind)
    || left.label.localeCompare(right.label)
    || left.id.localeCompare(right.id),
  );
}

function sortedEdges(edges: Iterable<CodebaseMapEdge>): CodebaseMapEdge[] {
  return [...edges].sort((left, right) =>
    left.kind.localeCompare(right.kind)
    || left.from.localeCompare(right.from)
    || left.to.localeCompare(right.to)
    || left.label.localeCompare(right.label),
  );
}

function sortedEvidence(evidence: Iterable<CodebaseMapEvidence>): CodebaseMapEvidence[] {
  return [...evidence].sort((left, right) => left.id.localeCompare(right.id));
}

/**
 * Build a deterministic focused codebase map plus a token-bounded context pack for agents.
 */
export function computeCodebaseMap(graph: CodebaseGraph, options: CodebaseMapOptions = {}): CodebaseMapResult {
  const normalized = normalizeOptions(options);
  const state = createMapState(graph);

  const focusNode = includeFocus(state, findFocus(graph, normalized.focus, normalized.scope), normalized.depth);
  includeRelatedTests(state);
  addGraphEdges(state);

  const nodes = sortedNodes(state.nodes.values());
  const edges = sortedEdges(state.edges.values());
  const evidence = sortedEvidence(state.evidence.values());
  const contextPack = buildContextPack(nodes, evidence, graph, {
    focus: normalized.focus,
    contextBudget: normalized.contextBudget,
  });

  const summaryFocus = focusNode ? `${focusNode.kind} ${focusNode.label}` : "overview";
  return {
    overview: {
      focus: normalized.focus,
      scope: normalized.scope,
      depth: normalized.depth,
      contextBudget: normalized.contextBudget,
      totalNodes: nodes.length,
      totalEdges: edges.length,
      totalEvidence: evidence.length,
    },
    focus: focusNode,
    nodes,
    edges,
    evidence,
    contextPack,
    summary: `Map for ${summaryFocus}: ${nodes.length} nodes, ${edges.length} edges, ${contextPack.tokenEstimate}/${contextPack.tokenBudget} context tokens.`,
  };
}
