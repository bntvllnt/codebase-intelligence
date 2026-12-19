import type { CodebaseGraph } from "../types/index.js";
import { buildNodeById } from "./graph-lookup.js";
import { detectFileOpportunities, detectGraphOpportunities } from "./opportunity-detectors.js";
import type {
  OpportunitiesResult,
  OpportunityDraft,
  OpportunityEntry,
  OpportunityPriority,
} from "./opportunity-types.js";

const MAX_OPPORTUNITIES_PER_TARGET = 2;

function roundScore(score: number): number {
  return Math.round(score * 10) / 10;
}

function priorityForScore(score: number): OpportunityPriority {
  if (score >= 80) return "critical";
  if (score >= 45) return "high";
  if (score >= 20) return "medium";
  return "low";
}

function addOpportunity(
  opportunities: Map<string, OpportunityDraft>,
  opportunity: OpportunityDraft,
): void {
  const key = `${opportunity.kind}\0${opportunity.target}`;
  const existing = opportunities.get(key);
  if (!existing || opportunity.score > existing.score) {
    opportunities.set(key, {
      ...opportunity,
      score: roundScore(opportunity.score),
    });
  }
}

function selectDiverseOpportunities(sorted: OpportunityDraft[], maxResults: number): OpportunityDraft[] {
  const selected: OpportunityDraft[] = [];
  const overflow: OpportunityDraft[] = [];
  const targetCounts = new Map<string, number>();

  for (const opportunity of sorted) {
    const targetCount = targetCounts.get(opportunity.target) ?? 0;
    if (targetCount < MAX_OPPORTUNITIES_PER_TARGET) {
      selected.push(opportunity);
      targetCounts.set(opportunity.target, targetCount + 1);
      if (selected.length === maxResults) return selected;
    } else {
      overflow.push(opportunity);
    }
  }

  for (const opportunity of overflow) {
    if (selected.length === maxResults) break;
    selected.push(opportunity);
  }

  return selected.sort((left, right) => right.score - left.score);
}

function collectOpportunities(graph: CodebaseGraph): Map<string, OpportunityDraft> {
  const nodeById = buildNodeById(graph);
  const opportunities = new Map<string, OpportunityDraft>();

  for (const [filePath, metrics] of graph.fileMetrics) {
    if (metrics.isTestFile) continue;
    const loc = nodeById.get(filePath)?.loc ?? 0;
    for (const draft of detectFileOpportunities(filePath, metrics, loc)) {
      addOpportunity(opportunities, draft);
    }
  }
  for (const draft of detectGraphOpportunities(graph)) {
    addOpportunity(opportunities, draft);
  }
  return opportunities;
}

/**
 * Rank code-quality and refactoring opportunities with evidence and follow-up commands.
 *
 * @param graph - Analyzed codebase graph.
 * @param limit - Maximum opportunities to return (default 20).
 * @returns Ranked opportunities (at most two per target before overflow) and a summary.
 */
export function computeOpportunities(graph: CodebaseGraph, limit?: number): OpportunitiesResult {
  const opportunities = collectOpportunities(graph);
  const sorted = [...opportunities.values()].sort((left, right) => right.score - left.score);
  const ranked = selectDiverseOpportunities(sorted, limit ?? 20)
    .map((opportunity, index): OpportunityEntry => ({
      rank: index + 1,
      priority: priorityForScore(opportunity.score),
      ...opportunity,
    }));

  return {
    totalOpportunities: opportunities.size,
    opportunities: ranked,
    summary: ranked.length > 0
      ? `${ranked.length} ranked opportunities. Top: ${ranked[0].title} (${ranked[0].target}).`
      : "No high-signal opportunities found.",
  };
}
