import { z } from "zod";
import { computeBoundaries } from "../boundaries/index.js";
import { computeForces } from "../core/forces.js";
import { computeClusters, computeGroups, computeModuleStructure } from "../core/structure.js";
import { loadConfig } from "../config/index.js";
import { computeHighways } from "../highways/index.js";
import { computeLspSnapshot, formatLspSnapshotText } from "../lsp/index.js";
import { computeArchitectureRecommendations, formatArchitectureRecommendationsText } from "../recommendations/index.js";
import {
  formatBoundariesText,
  formatClustersText,
  formatForcesText,
  formatGroupsText,
  formatHighwaysText,
  formatModuleStructureText,
} from "./structure-format.js";
import type { Operation, OperationContext } from "./types.js";
import type { BoundariesConfig, BoundaryPreset, CodebaseGraph } from "../types/index.js";

const boundaryPresets = ["bulletproof", "layered", "hexagonal", "feature-sliced"] as const satisfies readonly BoundaryPreset[];

const emptyInputShape = {} satisfies z.ZodRawShape;
const emptyInputSchema = z.object(emptyInputShape).strict();

const moduleStructureInputShape = {
  depth: z.number().int().positive().optional().describe("Module depth (default: 2)"),
} satisfies z.ZodRawShape;
const moduleStructureInputSchema = z.object(moduleStructureInputShape).strict();

const clustersInputShape = {
  minFiles: z.number().int().positive().optional().describe("Filter clusters with at least N files (default: 0)"),
} satisfies z.ZodRawShape;
const clustersInputSchema = z.object(clustersInputShape).strict();

const forcesInputShape = {
  cohesionThreshold: z.number().optional().describe("Min cohesion to be 'COHESIVE' (default: 0.6)"),
  tensionThreshold: z.number().optional().describe("Min tension to flag (default: 0.3)"),
  escapeThreshold: z.number().optional().describe("Min escape velocity to flag (default: 0.5)"),
} satisfies z.ZodRawShape;
const forcesInputSchema = z.object(forcesInputShape).strict();

const boundariesInputShape = {
  preset: z.enum(boundaryPresets).optional().describe("Boundary preset to use when config has no boundaries"),
  list: z.boolean().optional().describe("List resolved zones and rules"),
} satisfies z.ZodRawShape;
const boundariesInputSchema = z.object(boundariesInputShape).strict();

const highwaysInputShape = {
  operation: z.string().min(1).optional().describe("Operation verb to focus on, such as create, update, or validate"),
  shape: z.string().min(1).optional().describe("Type/DTO shape to focus on"),
  minRoutes: z.number().int().positive().optional().describe("Minimum routes reaching a sink before reporting (default: 2)"),
  propose: z.boolean().optional().describe("Include reroute proposal metadata (default: false)"),
  trace: z.string().min(1).optional().describe("Return route evidence for one highway opportunity id"),
} satisfies z.ZodRawShape;
const highwaysInputSchema = z.object(highwaysInputShape).strict();

type EmptyInput = Record<string, never>;

type ModuleStructureInput = z.infer<typeof moduleStructureInputSchema>;

type ClustersInput = z.infer<typeof clustersInputSchema>;

type ForcesInput = z.infer<typeof forcesInputSchema>;

type BoundariesInput = z.infer<typeof boundariesInputSchema>;

type HighwaysInput = z.infer<typeof highwaysInputSchema>;

function loadBoundariesConfig(context: OperationContext): BoundariesConfig | undefined {
  if (!context.rootDir && !context.configPath) return undefined;
  return loadConfig(context.rootDir ?? process.cwd(), { configPath: context.configPath }).config.boundaries;
}

export const structureOperations = {

  moduleStructure: {
    name: "moduleStructure",
    cliCommand: "modules",
    mcpTool: "get_module_structure",
    description: "Get module/directory structure with cross-module dependencies, cohesion scores, and circular deps. Use when: 'how are modules organized', 'what depends on what module'. Not for: emergent clusters (use get_clusters) or file-level metrics (use find_hotspots)",
    inputShape: moduleStructureInputShape,
    inputSchema: moduleStructureInputSchema,
    run: (graph: CodebaseGraph, _input: ModuleStructureInput) => computeModuleStructure(graph),
    formatText: formatModuleStructureText,
  } satisfies Operation<ModuleStructureInput, ReturnType<typeof computeModuleStructure>>,

  groups: {
    name: "groups",
    cliCommand: "groups",
    mcpTool: "get_groups",
    description: "Get top-level directory groups with aggregate metrics: files, LOC, importance (PageRank), coupling. Use when: 'what are the main areas of this codebase', high-level grouping overview. Not for: detailed module metrics (use get_module_structure)",
    inputShape: emptyInputShape,
    inputSchema: emptyInputSchema,
    run: (graph: CodebaseGraph, _input: EmptyInput) => computeGroups(graph),
    formatText: formatGroupsText,
  } satisfies Operation<EmptyInput, ReturnType<typeof computeGroups>>,

  clusters: {
    name: "clusters",
    cliCommand: "clusters",
    mcpTool: "get_clusters",
    description: "Get community-detected clusters of related files using Louvain algorithm. Discovers emergent groupings that may differ from directory structure. Use when: 'what files are related', 'find natural groupings', 'which files change together'. Not for: directory-based modules (use get_module_structure)",
    inputShape: clustersInputShape,
    inputSchema: clustersInputSchema,
    run: (graph: CodebaseGraph, input: ClustersInput) => computeClusters(graph, input.minFiles),
    formatText: formatClustersText,
  } satisfies Operation<ClustersInput, ReturnType<typeof computeClusters>>,

  forces: {
    name: "forces",
    cliCommand: "forces",
    mcpTool: "analyze_forces",
    description: "Analyze module health: find misplaced files (tension), bridge files connecting otherwise-disconnected modules, and extraction candidates. Use when: 'what is architecturally wrong', 'which modules are coupled', 'what files should be moved'. Not for: file-level metrics (use find_hotspots)",
    inputShape: forcesInputShape,
    inputSchema: forcesInputSchema,
    run: (graph: CodebaseGraph, input: ForcesInput) =>
      computeForces(graph, input.cohesionThreshold, input.tensionThreshold, input.escapeThreshold),
    formatText: formatForcesText,
  } satisfies Operation<ForcesInput, ReturnType<typeof computeForces>>,

  boundaries: {
    name: "boundaries",
    cliCommand: "boundaries",
    mcpTool: "check_boundaries",
    description: "Evaluate architecture boundary zones against import edges. Supports presets, custom zones, allow/forbid rules, and a list view. Use when: enforcing layering, ports/adapters, or feature-sliced import direction. Not for: circular dependencies (use check)",
    inputShape: boundariesInputShape,
    inputSchema: boundariesInputSchema,
    run: (graph: CodebaseGraph, input: BoundariesInput, context) =>
      computeBoundaries(graph, { preset: input.preset, list: input.list, config: loadBoundariesConfig(context) }),
    formatText: formatBoundariesText,
  } satisfies Operation<BoundariesInput, ReturnType<typeof computeBoundaries>>,

  highways: {
    name: "highways",
    cliCommand: "highways",
    mcpTool: "analyze_highways",
    description: "Detect repeated entry-to-sink routes that should converge on one canonical operation path. Finds bypass and cowpath routes with route chains, blast radius, evidence, and a safe reroute context pack. Use when: enforcing dataflow discipline, finding ad-hoc routes, or planning canonical shared paths. Not for: generic process traces (use get_processes)",
    inputShape: highwaysInputShape,
    inputSchema: highwaysInputSchema,
    run: (graph: CodebaseGraph, input: HighwaysInput) => computeHighways(graph, input),
    formatText: formatHighwaysText,
  } satisfies Operation<HighwaysInput, ReturnType<typeof computeHighways>>,

  architectureRecommendations: {
    name: "architectureRecommendations",
    cliCommand: "architecture",
    mcpTool: "get_architecture_recommendations",
    description: "Rank extraction, seam, tension, and locality recommendations with effort, evidence, affected files, and context commands. Use when: planning architecture cleanup from graph evidence.",
    inputShape: emptyInputShape,
    inputSchema: emptyInputSchema,
    run: (graph: CodebaseGraph, _input: EmptyInput) => computeArchitectureRecommendations(graph),
    formatText: formatArchitectureRecommendationsText,
  } satisfies Operation<EmptyInput, ReturnType<typeof computeArchitectureRecommendations>>,

  lspSnapshot: {
    name: "lspSnapshot",
    cliCommand: "lsp",
    mcpTool: "get_lsp_snapshot",
    description: "Return advisory editor diagnostics and hover facts derived from the same graph as batch analysis. Use when: comparing editor diagnostics with CLI output.",
    inputShape: emptyInputShape,
    inputSchema: emptyInputSchema,
    run: (graph: CodebaseGraph, _input: EmptyInput) => computeLspSnapshot(graph),
    formatText: formatLspSnapshotText,
  } satisfies Operation<EmptyInput, ReturnType<typeof computeLspSnapshot>>,

} as const;
