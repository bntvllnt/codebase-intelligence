import { z } from "zod";
import { computeProcesses, computeSymbolContext } from "../core/call-graph.js";
import { impactAnalysis, renameSymbol } from "../impact/index.js";
import { formatImpactText, formatProcessesText, formatRenameText, formatSymbolContextText } from "./symbol-format.js";
import type { Operation } from "./types.js";
import type { CodebaseGraph } from "../types/index.js";

const symbolContextInputShape = {
  name: z.string().min(1).describe("Symbol name (e.g., 'AuthService', 'getUserById')"),
} satisfies z.ZodRawShape;
const symbolContextInputSchema = z.object(symbolContextInputShape).strict();

const impactInputShape = {
  symbol: z.string().min(1).describe("Symbol name or qualified name (e.g., 'getUserById' or 'UserService.getUserById')"),
} satisfies z.ZodRawShape;
const impactInputSchema = z.object(impactInputShape).strict();

const renameInputShape = {
  oldName: z.string().min(1).describe("Current symbol name"),
  newName: z.string().min(1).describe("New symbol name"),
  dryRun: z.boolean().optional().describe("If true, only report references without renaming (default: true)"),
} satisfies z.ZodRawShape;
const renameInputSchema = z.object(renameInputShape).strict();

const processesInputShape = {
  entryPoint: z.string().min(1).optional().describe("Filter by entry point symbol name"),
  limit: z.number().int().positive().optional().describe("Max processes to return (default: all)"),
} satisfies z.ZodRawShape;
const processesInputSchema = z.object(processesInputShape).strict();

type SymbolContextInput = z.infer<typeof symbolContextInputSchema>;

type ImpactInput = z.infer<typeof impactInputSchema>;

type RenameInput = z.infer<typeof renameInputSchema>;

type ProcessesInput = z.infer<typeof processesInputSchema>;

export const symbolOperations = {

  symbolContext: {
    name: "symbolContext",
    cliCommand: "symbol",
    mcpTool: "symbol_context",
    description: "Find all callers and callees of a function, class, or method with importance metrics. Use when: 'who calls X', 'trace this function', 'what depends on this symbol'. Not for: text search (use search) or file-level dependencies (use get_dependents)",
    inputShape: symbolContextInputShape,
    inputSchema: symbolContextInputSchema,
    run: (graph: CodebaseGraph, input: SymbolContextInput) => computeSymbolContext(graph, input.name),
    formatText: formatSymbolContextText,
  } satisfies Operation<SymbolContextInput, ReturnType<typeof computeSymbolContext>>,

  impact: {
    name: "impact",
    cliCommand: "impact",
    mcpTool: "impact_analysis",
    description: "Analyze blast radius of changing a specific function or class. Symbol-level, depth-grouped, with risk labels (WILL BREAK / LIKELY / MAY NEED TESTING). Use when: 'what breaks if I change getUserById'. Not for: file-level dependencies (use get_dependents)",
    inputShape: impactInputShape,
    inputSchema: impactInputSchema,
    run: (graph: CodebaseGraph, input: ImpactInput) => impactAnalysis(graph, input.symbol),
    formatText: formatImpactText,
  } satisfies Operation<ImpactInput, ReturnType<typeof impactAnalysis>>,

  rename: {
    name: "rename",
    cliCommand: "rename",
    mcpTool: "rename_symbol",
    description: "Read-only: find all reference locations for a symbol across the codebase, with confidence levels. Does not modify files. Use when: planning a rename, finding all usages. Not for: call graph analysis (use symbol_context)",
    inputShape: renameInputShape,
    inputSchema: renameInputSchema,
    run: (graph: CodebaseGraph, input: RenameInput) =>
      renameSymbol(graph, input.oldName, input.newName, input.dryRun ?? true),
    formatText: formatRenameText,
  } satisfies Operation<RenameInput, ReturnType<typeof renameSymbol>>,

  processes: {
    name: "processes",
    cliCommand: "processes",
    mcpTool: "get_processes",
    description: "Trace execution flows from entry points through the call graph. Returns step-by-step paths showing how requests flow through the codebase. Use when: 'how does this app start', 'trace request flow', 'what are the entry points'. Not for: static file dependencies (use get_dependents)",
    inputShape: processesInputShape,
    inputSchema: processesInputSchema,
    run: (graph: CodebaseGraph, input: ProcessesInput) => computeProcesses(graph, input.entryPoint, input.limit),
    formatText: formatProcessesText,
  } satisfies Operation<ProcessesInput, ReturnType<typeof computeProcesses>>,

} as const;
