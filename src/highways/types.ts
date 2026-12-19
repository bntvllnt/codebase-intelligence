import type { CallConfidence } from "../types/index.js";

export type HighwayOpportunityKind = "bypass" | "cowpath" | "synthesis";

export interface HighwayStep {
  id: string;
  file: string;
  symbol: string;
  proposed?: boolean;
}

export interface HighwayRoute {
  id: string;
  operation: string;
  shape?: string;
  entryPoint: HighwayStep;
  sink: HighwayStep;
  steps: HighwayStep[];
  includesCanonical: boolean;
  confidence: CallConfidence;
}

export interface HighwayContextPack {
  summary: string;
  affectedRoutes: string[];
  evidence: string[];
  blastRadius: number;
  proposedCanonicalNode: HighwayStep;
  nextSafeCommand: string;
}

export interface HighwayReroutePlan {
  entryPoint: string;
  replaceSteps: string[];
  call: string;
}

export interface HighwayCycleSafety {
  safe: boolean;
  checkedEdges: string[];
  reason: string;
}

export interface HighwayProposal {
  name: string;
  file: string;
  signature: string;
  skeleton: string;
  reroutePlan: HighwayReroutePlan[];
  cycleSafety: HighwayCycleSafety;
}

export interface HighwayOpportunity {
  id: string;
  kind: HighwayOpportunityKind;
  operation: string;
  shape?: string;
  sink: HighwayStep;
  canonicalNode: HighwayStep;
  routes: HighwayRoute[];
  bypassRoutes: HighwayRoute[];
  duplicatedCallees?: HighwayStep[];
  proposal?: HighwayProposal;
  evidence: string[];
  blastRadius: number;
  recommendation: string;
  contextPack: HighwayContextPack;
}

export interface HighwaysOptions {
  operation?: string;
  shape?: string;
  minRoutes?: number;
  propose?: boolean;
  trace?: string;
}

export interface HighwaysTrace {
  id: string;
  found: boolean;
  opportunity?: HighwayOpportunity;
}

export interface HighwaysResult {
  totalRoutes: number;
  totalSinks: number;
  totalOpportunities: number;
  operation?: string;
  shape?: string;
  minRoutes: number;
  opportunities: HighwayOpportunity[];
  trace?: HighwaysTrace;
  summary: string;
}

/** A call chain from an entry point to a sink, before a canonical node is chosen. */
export interface RouteCandidate {
  operation: string;
  shape?: string;
  entryPoint: HighwayStep;
  sink: HighwayStep;
  steps: HighwayStep[];
  confidence: CallConfidence;
}
