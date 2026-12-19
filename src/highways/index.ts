import type { CodebaseGraph } from "../types/index.js";
import { buildCallIndex } from "./call-index.js";
import { createOpportunities } from "./opportunities.js";
import { enumerateRoutes } from "./routes.js";
import { normalizedOptional } from "./text.js";
import type { HighwayOpportunity, HighwaysOptions, HighwaysResult, HighwaysTrace } from "./types.js";

export type {
  HighwayOpportunity,
  HighwayOpportunityKind,
  HighwayProposal,
  HighwayRoute,
  HighwayStep,
  HighwaysOptions,
  HighwaysResult,
  HighwaysTrace,
} from "./types.js";

function traceFor(id: string | undefined, opportunities: readonly HighwayOpportunity[]): HighwaysTrace | undefined {
  if (!id) return undefined;
  const opportunity = opportunities.find((candidate) => candidate.id === id);
  return { id, found: opportunities.some((candidate) => candidate.id === id), opportunity };
}

/**
 * Analyze repeated call routes that should converge on one canonical operation path.
 */
export function computeHighways(graph: CodebaseGraph, options: HighwaysOptions = {}): HighwaysResult {
  const minRoutes = options.minRoutes ?? 2;
  const operation = normalizedOptional(options.operation);
  const shape = options.shape?.trim();
  const index = buildCallIndex(graph);
  const routes = enumerateRoutes(graph, index, { ...options, operation, shape });
  const opportunities = createOpportunities(routes, minRoutes, Boolean(options.propose), index);
  const sinks = new Set(routes.map((route) => route.sink.id));
  const trace = traceFor(options.trace, opportunities);
  const visibleOpportunities = trace?.found && trace.opportunity ? [trace.opportunity] : opportunities;

  return {
    totalRoutes: routes.length,
    totalSinks: sinks.size,
    totalOpportunities: opportunities.length,
    operation,
    shape,
    minRoutes,
    opportunities: visibleOpportunities,
    trace,
    summary: opportunities.length > 0
      ? `${opportunities.length} highway opportunities across ${sinks.size} sinks.`
      : "No highway opportunities found.",
  };
}
