export type OpportunityKind =
  | "add-tests"
  | "split-file"
  | "stabilize-hotspot"
  | "extract-seam"
  | "move-file"
  | "split-module"
  | "reduce-api-surface";

export type OpportunityPriority = "critical" | "high" | "medium" | "low";
export type OpportunityConfidence = "high" | "medium" | "low";

export interface OpportunityEntry {
  rank: number;
  kind: OpportunityKind;
  target: string;
  title: string;
  priority: OpportunityPriority;
  score: number;
  confidence: OpportunityConfidence;
  why: string;
  evidence: string[];
  suggestedCommands: string[];
}

export interface OpportunitiesResult {
  totalOpportunities: number;
  opportunities: OpportunityEntry[];
  summary: string;
}

/** An opportunity before ranking assigns `rank` and `priority`. */
export type OpportunityDraft = Omit<OpportunityEntry, "rank" | "priority">;
