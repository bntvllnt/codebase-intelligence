import { z } from "zod";
import { computeDependents } from "../core/dependents.js";
import { computeFileContext } from "../core/file-context.js";
import { computeOverview } from "../core/overview.js";
import { computeSearch } from "../core/search.js";
import { formatDependentsText, formatFileContextText, formatOverviewText, formatSearchText } from "./file-format.js";
import type { Operation } from "./types.js";
import type { CodebaseGraph } from "../types/index.js";

const overviewInputShape = {
  depth: z.number().int().positive().optional().describe("Module depth (default: 1)"),
} satisfies z.ZodRawShape;
const overviewInputSchema = z.object(overviewInputShape).strict();

const fileContextInputShape = {
  filePath: z.string().min(1).describe("Relative path to the file"),
} satisfies z.ZodRawShape;
const fileContextInputSchema = z.object(fileContextInputShape).strict();

const dependentsInputShape = {
  filePath: z.string().min(1).describe("Relative path to the file"),
  depth: z.number().int().positive().optional().describe("Max traversal depth (default: 2)"),
} satisfies z.ZodRawShape;
const dependentsInputSchema = z.object(dependentsInputShape).strict();

const searchInputShape = {
  query: z.string().min(1).describe("Search query (supports camelCase, snake_case splitting)"),
  limit: z.number().int().positive().optional().describe("Max results (default: 20)"),
} satisfies z.ZodRawShape;
const searchInputSchema = z.object(searchInputShape).strict();

type OverviewInput = z.infer<typeof overviewInputSchema>;

type FileContextInput = z.infer<typeof fileContextInputSchema>;

type DependentsInput = z.infer<typeof dependentsInputSchema>;

type SearchInput = z.infer<typeof searchInputSchema>;

export const fileOperations = {

  overview: {
    name: "overview",
    cliCommand: "overview",
    mcpTool: "codebase_overview",
    description: "Get a high-level overview of the codebase: total files, modules, top-depended files, and key metrics. Use when: first exploring a codebase, 'what does this project look like'. Not for: module details (use get_module_structure) or data flow (use analyze_forces)",
    inputShape: overviewInputShape,
    inputSchema: overviewInputSchema,
    run: (graph: CodebaseGraph, _input: OverviewInput) => computeOverview(graph),
    formatText: formatOverviewText,
  } satisfies Operation<OverviewInput, ReturnType<typeof computeOverview>>,

  fileContext: {
    name: "fileContext",
    cliCommand: "file",
    mcpTool: "file_context",
    description: "Get detailed context for a specific file: exports, imports, dependents, and all metrics. Use when: 'tell me about this file', understanding a file before modifying it. Not for: symbol-level detail (use symbol_context)",
    inputShape: fileContextInputShape,
    inputSchema: fileContextInputSchema,
    run: (graph: CodebaseGraph, input: FileContextInput) => computeFileContext(graph, input.filePath),
    formatText: formatFileContextText,
  } satisfies Operation<FileContextInput, ReturnType<typeof computeFileContext>>,

  dependents: {
    name: "dependents",
    cliCommand: "dependents",
    mcpTool: "get_dependents",
    description: "Get all files that import a given file, with transitive dependents. File-level blast radius. Use when: 'what breaks if I change this file'. Not for: symbol-level impact (use impact_analysis)",
    inputShape: dependentsInputShape,
    inputSchema: dependentsInputSchema,
    run: (graph: CodebaseGraph, input: DependentsInput) => computeDependents(graph, input.filePath, input.depth),
    formatText: formatDependentsText,
  } satisfies Operation<DependentsInput, ReturnType<typeof computeDependents>>,

  search: {
    name: "search",
    cliCommand: "search",
    mcpTool: "search",
    description: "Search files and symbols by keyword. Returns ranked results with symbol locations. Use when: 'find files related to auth', 'where is getUserById defined'. Not for: structured call graph queries (use symbol_context)",
    inputShape: searchInputShape,
    inputSchema: searchInputSchema,
    run: (graph: CodebaseGraph, input: SearchInput) => computeSearch(graph, input.query, input.limit),
    formatText: formatSearchText,
  } satisfies Operation<SearchInput, ReturnType<typeof computeSearch>>,

} as const;
