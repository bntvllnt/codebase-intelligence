import { z } from "zod";
import { CHANGE_SCOPES, computeChanges } from "../core/changes.js";
import { CODEBASE_MAP_FORMATS, computeCodebaseMap } from "../map/index.js";
import { computeOwnership, formatOwnershipText } from "../ownership/index.js";
import { computeWorkspaces, formatWorkspacesText } from "../workspaces/index.js";
import { formatChangesText, formatCodebaseMapText } from "./project-format.js";
import type { Operation, OperationContext } from "./types.js";
import type { CodebaseGraph } from "../types/index.js";

const changesInputShape = {
  scope: z.enum(CHANGE_SCOPES).optional().describe("Git diff scope (default: all)"),
} satisfies z.ZodRawShape;
const changesInputSchema = z.object(changesInputShape).strict();

const codebaseMapInputShape = {
  focus: z.string().min(1).optional().describe("Symbol, file, or scope to focus the map on"),
  scope: z.string().min(1).optional().describe("Directory/module scope to include"),
  depth: z.number().int().positive().optional().describe("Graph traversal depth (default: 1)"),
  format: z.enum(CODEBASE_MAP_FORMATS).optional().describe("Export format: json, markdown, dot, or graphml"),
  contextBudget: z.number().int().positive().optional().describe("Approximate token budget for the context pack (default: 1200)"),
} satisfies z.ZodRawShape;
const codebaseMapInputSchema = z.object(codebaseMapInputShape).strict();

const ownershipInputShape = {
  groupBy: z.enum(["owner", "package", "directory"]).optional().describe("Group by owner, package, or directory"),
  effort: z.number().optional().describe("Minimum risk/effort score to include"),
} satisfies z.ZodRawShape;
const ownershipInputSchema = z.object(ownershipInputShape).strict();

const workspacesInputShape = {
  base: z.string().min(1).optional().describe("Base git ref for changed workspace detection"),
  changedOnly: z.boolean().optional().describe("Return only workspaces changed since base"),
} satisfies z.ZodRawShape;
const workspacesInputSchema = z.object(workspacesInputShape).strict();

type ChangesInput = z.infer<typeof changesInputSchema>;

type CodebaseMapInput = z.infer<typeof codebaseMapInputSchema>;

type OwnershipInput = z.infer<typeof ownershipInputSchema>;

type WorkspacesInput = z.infer<typeof workspacesInputSchema>;

export const projectOperations = {

  changes: {
    name: "changes",
    cliCommand: "changes",
    mcpTool: "detect_changes",
    description: "Detect changed files from git diff with risk metrics per file. Use when: starting a review, triaging changes, 'what changed'. Not for: symbol-level impact (use impact_analysis)",
    inputShape: changesInputShape,
    inputSchema: changesInputSchema,
    run: (graph: CodebaseGraph, input: ChangesInput, context: OperationContext) =>
      computeChanges(graph, input.scope, context.rootDir),
    formatText: formatChangesText,
  } satisfies Operation<ChangesInput, ReturnType<typeof computeChanges>>,

  codebaseMap: {
    name: "codebaseMap",
    cliCommand: "map",
    mcpTool: "get_codebase_map",
    description: "Build a deterministic focused graph plus a token-bounded context pack for AI agents. Use when: preparing a code context bundle, visualizing scope/symbol neighborhoods, or giving an LLM the smallest useful map. Not for: raw execution traces (use get_processes) or route convergence analysis (use analyze_highways)",
    inputShape: codebaseMapInputShape,
    inputSchema: codebaseMapInputSchema,
    run: (graph: CodebaseGraph, input: CodebaseMapInput) => computeCodebaseMap(graph, input),
    formatText: formatCodebaseMapText,
  } satisfies Operation<CodebaseMapInput, ReturnType<typeof computeCodebaseMap>>,

  ownership: {
    name: "ownership",
    cliCommand: "owners",
    mcpTool: "get_ownership",
    description: "Group files by CODEOWNERS/git ownership, package, or directory with bus-factor and risk signals. Use when: finding owner concentration, orphaned critical paths, or handoff risk.",
    inputShape: ownershipInputShape,
    inputSchema: ownershipInputSchema,
    run: (graph: CodebaseGraph, input: OwnershipInput, context) => computeOwnership(graph, context.rootDir ?? process.cwd(), input),
    formatText: formatOwnershipText,
  } satisfies Operation<OwnershipInput, ReturnType<typeof computeOwnership>>,

  workspaces: {
    name: "workspaces",
    cliCommand: "workspaces",
    mcpTool: "get_workspaces",
    description: "Detect package/workspace scopes, changed workspaces, and cross-package circular dependency evidence. Use when: scoping CI to changed packages in a monorepo.",
    inputShape: workspacesInputShape,
    inputSchema: workspacesInputSchema,
    run: (graph: CodebaseGraph, input: WorkspacesInput, context) => computeWorkspaces(graph, context.rootDir ?? process.cwd(), input),
    formatText: formatWorkspacesText,
  } satisfies Operation<WorkspacesInput, ReturnType<typeof computeWorkspaces>>,

} as const;
