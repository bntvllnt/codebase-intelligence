import { detectEntryPoints } from "../process/index.js";
import type { CallConfidence, CodebaseGraph, SymbolNode } from "../types/index.js";
import { symbolStep, type CallIndex } from "./call-index.js";
import { hashId, normalizedOptional, splitWords, symbolHasOperation } from "./text.js";
import type { HighwayRoute, HighwayStep, HighwaysOptions, RouteCandidate } from "./types.js";

const MAX_DEPTH = 8;

const KNOWN_OPERATION_VERBS = [
  "create",
  "update",
  "delete",
  "get",
  "list",
  "validate",
  "authenticate",
  "send",
  "publish",
  "save",
  "load",
  "fetch",
  "parse",
  "format",
  "render",
  "handle",
  "process",
  "normalize",
  "calculate",
  "build",
  "run",
  "write",
  "read",
] as const;

const PRIMITIVE_TYPES = new Set([
  "Array",
  "Boolean",
  "Date",
  "Error",
  "Map",
  "Number",
  "Promise",
  "Record",
  "Set",
  "String",
  "boolean",
  "never",
  "null",
  "number",
  "string",
  "undefined",
  "unknown",
  "void",
]);

interface RouteQuery {
  operation: string | undefined;
  shape: string | undefined;
}

function inferOperation(steps: readonly HighwayStep[], requested?: string): string {
  if (requested) return requested;
  for (const step of steps) {
    const words = splitWords(step.symbol);
    const verb = KNOWN_OPERATION_VERBS.find((candidate) => words.includes(candidate));
    if (verb) return verb;
  }
  return "unknown";
}

function collectTypeNames(symbols: readonly SymbolNode[]): string[] {
  const names = new Set<string>();
  for (const symbol of symbols) {
    const facts = symbol.typeFacts;
    if (!facts) continue;
    for (const name of [...facts.consumes, ...facts.produces]) {
      if (!PRIMITIVE_TYPES.has(name)) names.add(name);
    }
  }
  return [...names].sort();
}

function inferShape(symbols: readonly SymbolNode[], requested?: string): string | undefined {
  if (requested) return requested;
  return collectTypeNames(symbols)[0];
}

function routeMatchesShape(symbols: readonly SymbolNode[], requestedShape: string | undefined): boolean {
  if (!requestedShape) return true;
  return collectTypeNames(symbols).includes(requestedShape);
}

function maxConfidence(left: CallConfidence, right: CallConfidence): CallConfidence {
  return left === "type-resolved" || right === "type-resolved" ? "type-resolved" : "text-inferred";
}

export function routeId(steps: readonly HighwayStep[]): string {
  return `route-${hashId(steps.map((step) => `${step.file}::${step.symbol}`))}`;
}

export function toHighwayRoute(candidate: RouteCandidate, canonicalNode: HighwayStep): HighwayRoute {
  return {
    id: routeId(candidate.steps),
    operation: candidate.operation,
    shape: candidate.shape,
    entryPoint: candidate.entryPoint,
    sink: candidate.sink,
    steps: candidate.steps,
    includesCanonical: candidate.steps.some((step) => step.id === canonicalNode.id),
    confidence: candidate.confidence,
  };
}

/** The finished route for a call chain, or null when it misses the requested operation or shape. */
function finishRoute(chain: SymbolNode[], confidence: CallConfidence, query: RouteQuery): RouteCandidate | null {
  const steps = chain.map(symbolStep);
  const requestedOperation = query.operation;
  if (requestedOperation && !steps.some((step) => symbolHasOperation(step.symbol, requestedOperation))) return null;
  if (!routeMatchesShape(chain, query.shape)) return null;
  return {
    operation: inferOperation(steps, requestedOperation),
    shape: inferShape(chain, query.shape),
    entryPoint: steps[0],
    sink: steps[steps.length - 1],
    steps,
    confidence,
  };
}

function collectRoutesFrom(entrySymbol: SymbolNode, index: CallIndex, query: RouteQuery, out: RouteCandidate[]): void {
  const visit = (chain: SymbolNode[], visited: ReadonlySet<string>, confidence: CallConfidence): void => {
    const currentId = chain[chain.length - 1].id;
    const nextTargets = (index.outEdges.get(currentId) ?? [])
      .filter((target) => !visited.has(target.target) && index.symbolsById.has(target.target));

    if (nextTargets.length === 0 || chain.length >= MAX_DEPTH) {
      const route = finishRoute(chain, confidence, query);
      if (route) out.push(route);
      return;
    }

    for (const target of nextTargets) {
      const targetSymbol = index.symbolsById.get(target.target);
      if (!targetSymbol) continue;
      visit([...chain, targetSymbol], new Set([...visited, target.target]), maxConfidence(confidence, target.confidence));
    }
  };

  visit([entrySymbol], new Set([entrySymbol.id]), "text-inferred");
}

function compareRoutes(left: RouteCandidate, right: RouteCandidate): number {
  return left.sink.file.localeCompare(right.sink.file)
    || left.sink.symbol.localeCompare(right.sink.symbol)
    || left.entryPoint.symbol.localeCompare(right.entryPoint.symbol)
    || routeId(left.steps).localeCompare(routeId(right.steps));
}

/** Every entry-point-to-sink call chain (depth-capped, cycle-free), filtered by the requested operation and shape. */
export function enumerateRoutes(graph: CodebaseGraph, index: CallIndex, options: HighwaysOptions): RouteCandidate[] {
  const query: RouteQuery = {
    operation: normalizedOptional(options.operation),
    shape: options.shape?.trim(),
  };
  const routes: RouteCandidate[] = [];

  for (const entryPoint of detectEntryPoints(graph)) {
    const entrySymbol = index.symbolsById.get(entryPoint.symbolId);
    if (entrySymbol) collectRoutesFrom(entrySymbol, index, query, routes);
  }

  return routes.sort(compareRoutes);
}
