import type { z } from "zod";
import type { CodebaseGraph } from "../types/index.js";

export const operationNames = [
  "overview",
  "fileContext",
  "dependents",
  "hotspots",
  "moduleStructure",
  "forces",
  "deadExports",
  "opportunities",
  "duplication",
  "groups",
  "symbolContext",
  "search",
  "changes",
  "impact",
  "rename",
  "processes",
  "codebaseMap",
  "contentDrift",
  "health",
  "boundaries",
  "highways",
  "clusters",
  "ownership",
  "architectureRecommendations",
  "lspSnapshot",
  "workspaces",
] as const;

export type OperationName = typeof operationNames[number];

export interface OperationContext {
  rootDir?: string;
  configPath?: string;
}

export interface Operation<TInput extends object, TResult> {
  name: OperationName;
  cliCommand: string;
  mcpTool: string;
  description: string;
  inputShape: z.ZodRawShape;
  inputSchema: z.ZodType<TInput>;
  run: (graph: CodebaseGraph, input: TInput, context: OperationContext) => TResult;
  formatText: (result: TResult, input: TInput) => string;
}

export type OperationRunResult<TResult> =
  | { ok: true; data: TResult }
  | { ok: false; error: string; data?: TResult };
