import { compareSteps, directCallees, type CallIndex } from "./call-index.js";
import { commonDirectCalleesForProposal, createProposal, createProposedStep } from "./proposals.js";
import { toHighwayRoute } from "./routes.js";
import { hashId, symbolHasOperation } from "./text.js";
import type {
  HighwayContextPack,
  HighwayOpportunity,
  HighwayOpportunityKind,
  HighwayProposal,
  HighwayRoute,
  HighwayStep,
  RouteCandidate,
} from "./types.js";

interface OpportunityInput {
  kind: HighwayOpportunityKind;
  operation: string;
  shape: string | undefined;
  sink: HighwayStep;
  canonicalNode: HighwayStep;
  routes: HighwayRoute[];
  bypassRoutes: HighwayRoute[];
  duplicatedCallees?: HighwayStep[];
  proposal?: HighwayProposal;
}

/** The mid-route step shared by the most routes (but not all), preferring one named for the operation. */
function selectCanonicalNode(routes: readonly RouteCandidate[], operation: string): HighwayStep | undefined {
  const candidates = new Map<string, { step: HighwayStep; routeCount: number; operationMatch: boolean }>();
  for (const route of routes) {
    for (const step of uniqueSteps(route.steps.slice(1, -1))) {
      const existing = candidates.get(step.id);
      const operationMatch = symbolHasOperation(step.symbol, operation);
      candidates.set(step.id, {
        step,
        routeCount: (existing?.routeCount ?? 0) + 1,
        operationMatch: (existing?.operationMatch ?? false) || operationMatch,
      });
    }
  }

  return [...candidates.values()]
    .filter((candidate) => candidate.routeCount < routes.length)
    .sort((left, right) =>
      Number(right.operationMatch) - Number(left.operationMatch)
      || right.routeCount - left.routeCount
      || compareSteps(left.step, right.step),
    )[0]?.step;
}

function uniqueSteps(steps: readonly HighwayStep[]): HighwayStep[] {
  const byId = new Map<string, HighwayStep>();
  for (const step of steps) byId.set(step.id, step);
  return [...byId.values()].sort(compareSteps);
}

function entrySymbols(routes: readonly HighwayRoute[]): string[] {
  return [...new Set(routes.map((route) => route.entryPoint.symbol))].sort();
}

function createContextPack(input: OpportunityInput, evidence: readonly string[], blastRadius: number): HighwayContextPack {
  const { kind, operation, sink, canonicalNode, bypassRoutes, proposal } = input;
  return {
    summary: `${kind} routes for ${operation} reach ${sink.symbol} without ${canonicalNode.symbol}.`,
    affectedRoutes: entrySymbols(bypassRoutes),
    evidence: [...evidence],
    blastRadius,
    proposedCanonicalNode: canonicalNode,
    nextSafeCommand: proposal
      ? `codebase-intelligence impact . ${sink.symbol}`
      : `codebase-intelligence impact . ${canonicalNode.symbol}`,
  };
}

function opportunityEvidence(input: OpportunityInput): string[] {
  const { operation, shape, sink, canonicalNode, routes, bypassRoutes, duplicatedCallees, proposal } = input;
  return [
    `operation=${operation}`,
    shape ? `shape=${shape}` : "",
    `sink=${sink.file}::${sink.symbol}`,
    `canonical=${canonicalNode.file}::${canonicalNode.symbol}`,
    `routes=${routes.length}`,
    `bypasses=${bypassRoutes.length}`,
    duplicatedCallees && duplicatedCallees.length > 0
      ? `duplicatedCallees=${duplicatedCallees.map((step) => step.symbol).join(",")}`
      : "",
    proposal ? `proposal=${proposal.file}::${proposal.name}` : "",
    proposal ? `cycleSafe=${String(proposal.cycleSafety.safe)}` : "",
  ].filter(Boolean);
}

function createOpportunity(input: OpportunityInput): HighwayOpportunity {
  const { kind, operation, shape, sink, canonicalNode, routes, bypassRoutes, duplicatedCallees, proposal } = input;
  const blastRadius = new Set(routes.flatMap((route) => route.steps.map((step) => step.file))).size;
  const evidence = opportunityEvidence(input);
  return {
    id: `hwy-${kind}-${hashId([kind, operation, shape ?? "", sink.id, canonicalNode.id])}`,
    kind,
    operation,
    shape,
    sink,
    canonicalNode,
    routes,
    bypassRoutes,
    duplicatedCallees,
    proposal,
    evidence,
    blastRadius,
    recommendation: `Route ${entrySymbols(bypassRoutes).join(", ")} through ${canonicalNode.symbol} before ${sink.symbol}.`,
    contextPack: createContextPack(input, evidence, blastRadius),
  };
}

function routeGroupKey(route: RouteCandidate): string {
  return [route.sink.id, route.operation, route.shape ?? ""].join("\0");
}

function groupRoutes(routes: readonly RouteCandidate[]): RouteCandidate[][] {
  const groups = new Map<string, RouteCandidate[]>();
  for (const route of routes) {
    const group = groups.get(routeGroupKey(route)) ?? [];
    group.push(route);
    groups.set(routeGroupKey(route), group);
  }
  return [...groups.values()];
}

/** No existing node is shared by the routes: propose a new canonical function they could converge on. */
function synthesisOpportunity(sinkRoutes: RouteCandidate[], operation: string, index: CallIndex): HighwayOpportunity {
  const sink = sinkRoutes[0].sink;
  const shape = sinkRoutes.find((route) => route.shape)?.shape;
  const proposedNode = createProposedStep(operation, shape, sink, sinkRoutes);
  const routes = sinkRoutes.map((route) => toHighwayRoute(route, proposedNode));
  return createOpportunity({
    kind: "synthesis",
    operation,
    shape,
    sink,
    canonicalNode: proposedNode,
    routes,
    bypassRoutes: routes,
    duplicatedCallees: commonDirectCalleesForProposal(routes, sink, index),
    proposal: createProposal(operation, shape, sink, routes, index),
  });
}

/**
 * Routes that skip the canonical node (bypass), plus a cowpath when they duplicate its direct callees.
 *
 * `canonicalNode` is a mid-route step of some but not all of `sinkRoutes`. A called symbol is never an entry point
 * and every route here ends at the same sink, so at least one route skips it.
 */
function bypassOpportunities(
  sinkRoutes: RouteCandidate[],
  operation: string,
  canonicalNode: HighwayStep,
  index: CallIndex,
): HighwayOpportunity[] {
  const routes = sinkRoutes.map((route) => toHighwayRoute(route, canonicalNode));
  const bypassRoutes = routes.filter((route) => !route.includesCanonical);

  const sink = routes[0].sink;
  const shape = sinkRoutes.find((route) => route.shape)?.shape;
  const base = { operation, shape, sink, canonicalNode, routes, bypassRoutes };
  const opportunities = [createOpportunity({ kind: "bypass", ...base })];

  const canonicalCalleeIds = new Set(directCallees(index, canonicalNode.id).map((step) => step.id));
  const duplicated = uniqueSteps(
    bypassRoutes
      .flatMap((route) => directCallees(index, route.entryPoint.id))
      .filter((step) => canonicalCalleeIds.has(step.id)),
  );
  if (duplicated.length >= 2) {
    opportunities.push(createOpportunity({ kind: "cowpath", ...base, duplicatedCallees: duplicated }));
  }
  return opportunities;
}

function compareOpportunities(left: HighwayOpportunity, right: HighwayOpportunity): number {
  return right.bypassRoutes.length - left.bypassRoutes.length
    || right.blastRadius - left.blastRadius
    || left.sink.file.localeCompare(right.sink.file)
    || left.sink.symbol.localeCompare(right.sink.symbol)
    || left.kind.localeCompare(right.kind);
}

/** Group routes by sink, operation and shape, then report bypass, cowpath and (with `propose`) synthesis opportunities. */
export function createOpportunities(
  routes: readonly RouteCandidate[],
  minRoutes: number,
  propose: boolean,
  index: CallIndex,
): HighwayOpportunity[] {
  const opportunities: HighwayOpportunity[] = [];

  for (const sinkRoutes of groupRoutes(routes)) {
    if (sinkRoutes.length < minRoutes) continue;
    const operation = sinkRoutes[0].operation;
    const canonicalNode = selectCanonicalNode(sinkRoutes, operation);
    if (canonicalNode) opportunities.push(...bypassOpportunities(sinkRoutes, operation, canonicalNode, index));
    else if (propose) opportunities.push(synthesisOpportunity(sinkRoutes, operation, index));
  }

  return opportunities.sort(compareOpportunities);
}
