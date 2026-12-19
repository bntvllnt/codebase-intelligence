import { z } from "zod";
import { computeDeadExports } from "../core/dead-exports.js";
import { computeHotspots, HOTSPOT_METRICS } from "../core/hotspots.js";
import { computeOpportunities } from "../core/opportunities.js";
import { computeContentDrift } from "../drift/index.js";
import { computeDuplication, DUPLICATION_MODES } from "../duplication/index.js";
import { computeHealth } from "../health/index.js";
import {
  formatContentDriftText,
  formatDeadExportsText,
  formatDuplicationText,
  formatHealthText,
  formatHotspotsText,
  formatOpportunitiesText,
} from "./quality-format.js";
import type { Operation } from "./types.js";
import type { CodebaseGraph } from "../types/index.js";

const hotspotsInputShape = {
  metric: z.enum(HOTSPOT_METRICS).describe("Metric to rank by"),
  limit: z.number().int().positive().optional().describe("Number of results (default: 10)"),
} satisfies z.ZodRawShape;
const hotspotsInputSchema = z.object(hotspotsInputShape).strict();

const deadExportsInputShape = {
  module: z.string().min(1).optional().describe("Filter by module path (default: all modules)"),
  limit: z.number().int().positive().optional().describe("Max results (default: 20)"),
} satisfies z.ZodRawShape;
const deadExportsInputSchema = z.object(deadExportsInputShape).strict();

const opportunitiesInputShape = {
  limit: z.number().int().positive().optional().describe("Max opportunities (default: 20)"),
} satisfies z.ZodRawShape;
const opportunitiesInputSchema = z.object(opportunitiesInputShape).strict();

const duplicationInputShape = {
  mode: z.enum(DUPLICATION_MODES).optional().describe("Clone mode: strict, mild, or weak (default: mild)"),
  minTokens: z.number().int().positive().optional().describe("Minimum function body tokens to consider (default: 30)"),
  skipLocal: z.boolean().optional().describe("Ignore duplicate families confined to one file"),
  trace: z.string().min(1).optional().describe("Return token evidence for a duplicate family id"),
} satisfies z.ZodRawShape;
const duplicationInputSchema = z.object(duplicationInputShape).strict();

const healthInputShape = {
  minScore: z.number().min(0).max(100).optional().describe("Minimum health score before the result fails (default: 70)"),
  score: z.boolean().optional().describe("Request compact score output on the CLI"),
} satisfies z.ZodRawShape;
const healthInputSchema = z.object(healthInputShape).strict();

const contentDriftInputShape = {
  focus: z.string().min(1).optional().describe("File, scope, or symbol text to focus drift findings on"),
  scope: z.string().min(1).optional().describe("Directory/module scope to include"),
  minScore: z.number().min(0).max(100).optional().describe("Minimum drift score to report (default: 35)"),
} satisfies z.ZodRawShape;
const contentDriftInputSchema = z.object(contentDriftInputShape).strict();

type HotspotsInput = z.infer<typeof hotspotsInputSchema>;

type DeadExportsInput = z.infer<typeof deadExportsInputSchema>;

type OpportunitiesInput = z.infer<typeof opportunitiesInputSchema>;

type DuplicationInput = z.infer<typeof duplicationInputSchema>;

type HealthInput = z.infer<typeof healthInputSchema>;

type ContentDriftInput = z.infer<typeof contentDriftInputSchema>;

export const qualityOperations = {

  hotspots: {
    name: "hotspots",
    cliCommand: "hotspots",
    mcpTool: "find_hotspots",
    description: "Rank files by any metric: coupling, pagerank, fan_in, fan_out, betweenness, tension, escape_velocity, churn, complexity, blast_radius, coverage. Use when: 'what are the riskiest files', 'which files need tests', 'most complex files'. Not for: module-level analysis (use get_module_structure)",
    inputShape: hotspotsInputShape,
    inputSchema: hotspotsInputSchema,
    run: (graph: CodebaseGraph, input: HotspotsInput) => computeHotspots(graph, input.metric, input.limit),
    formatText: formatHotspotsText,
  } satisfies Operation<HotspotsInput, ReturnType<typeof computeHotspots>>,

  deadExports: {
    name: "deadExports",
    cliCommand: "dead-exports",
    mcpTool: "find_dead_exports",
    description: "Find unused exports across the codebase - exports that no other file imports. Use when: cleaning up dead code, reducing API surface. Not for: finding used exports (use file_context)",
    inputShape: deadExportsInputShape,
    inputSchema: deadExportsInputSchema,
    run: (graph: CodebaseGraph, input: DeadExportsInput) => computeDeadExports(graph, input.module, input.limit),
    formatText: formatDeadExportsText,
  } satisfies Operation<DeadExportsInput, ReturnType<typeof computeDeadExports>>,

  opportunities: {
    name: "opportunities",
    cliCommand: "opportunities",
    mcpTool: "find_opportunities",
    description: "Rank code quality and refactoring opportunities with evidence, confidence, and suggested follow-up commands. Use when: 'what should I improve', 'find refactoring opportunities', 'what needs tests'. Not for: raw metrics only (use find_hotspots or analyze_forces)",
    inputShape: opportunitiesInputShape,
    inputSchema: opportunitiesInputSchema,
    run: (graph: CodebaseGraph, input: OpportunitiesInput) => computeOpportunities(graph, input.limit),
    formatText: formatOpportunitiesText,
  } satisfies Operation<OpportunitiesInput, ReturnType<typeof computeOpportunities>>,

  duplication: {
    name: "duplication",
    cliCommand: "duplicates",
    mcpTool: "find_duplicates",
    description: "Detect duplicate function families with strict, mild, or weak clone modes. Use when: finding copy-paste logic, drift between similar functions, or refactor candidates. Not for: unused code (use find_dead_exports) or module-level cohesion (use analyze_forces)",
    inputShape: duplicationInputShape,
    inputSchema: duplicationInputSchema,
    run: (graph: CodebaseGraph, input: DuplicationInput) => computeDuplication(graph, input),
    formatText: formatDuplicationText,
  } satisfies Operation<DuplicationInput, ReturnType<typeof computeDuplication>>,

  health: {
    name: "health",
    cliCommand: "health",
    mcpTool: "get_health_score",
    description: "Compute a CI-gateable codebase health score with per-file maintainability, CRAP, coverage reachability, and risk hotspots. Use when: gating PR quality, finding files that combine complexity/churn/coupling/size, or tracking maintainability over time. Not for: route discipline (use analyze_highways) or naming drift (use detect_content_drift)",
    inputShape: healthInputShape,
    inputSchema: healthInputSchema,
    run: (graph: CodebaseGraph, input: HealthInput, context) => computeHealth(graph, input, context),
    formatText: formatHealthText,
  } satisfies Operation<HealthInput, ReturnType<typeof computeHealth>>,

  contentDrift: {
    name: "contentDrift",
    cliCommand: "drift",
    mcpTool: "detect_content_drift",
    description: "Detect deterministic file, folder, side-effect, shape, and test placement drift. Use when: checking whether names and scopes still match behavior before refactors or CI baselining. Not for: enforcing CI gates without a baseline (use check or future ci wrapper)",
    inputShape: contentDriftInputShape,
    inputSchema: contentDriftInputSchema,
    run: (graph: CodebaseGraph, input: ContentDriftInput) => computeContentDrift(graph, input),
    formatText: formatContentDriftText,
  } satisfies Operation<ContentDriftInput, ReturnType<typeof computeContentDrift>>,

} as const;
