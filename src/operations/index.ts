import type { z } from "zod";
import type { CodebaseGraph } from "../types/index.js";
import { fileOperations } from "./file-ops.js";
import { projectOperations } from "./project-ops.js";
import { qualityOperations } from "./quality-ops.js";
import { structureOperations } from "./structure-ops.js";
import { symbolOperations } from "./symbol-ops.js";
import {
  operationNames,
  type Operation,
  type OperationContext,
  type OperationName,
  type OperationRunResult,
} from "./types.js";

export type { Operation, OperationRunResult };

export const operations = {
  ...fileOperations,
  ...symbolOperations,
  ...structureOperations,
  ...qualityOperations,
  ...projectOperations,
} as const;

export type RegisteredOperation = typeof operations[OperationName];

export const operationList: readonly RegisteredOperation[] = operationNames.map((name) => operations[name]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function errorMessageForData(data: unknown): string | undefined {
  if (!isRecord(data)) return undefined;
  if (typeof data.error === "string") return data.error;
  if (data.notFound === true && typeof data.symbol === "string") return `Symbol not found: ${data.symbol}`;
  if (data.notFound === true) return "Result not found";
  return undefined;
}

function validationErrorMessage(error: z.ZodError): string {
  return error.issues
    .map((issue) => {
      const issuePath = issue.path.join(".");
      return issuePath ? `${issuePath}: ${issue.message}` : issue.message;
    })
    .join("; ");
}

export function getOperation(name: OperationName): RegisteredOperation {
  return operations[name];
}

export function getOperationByCliCommand(command: string): RegisteredOperation | undefined {
  return operationList.find((operation) => operation.cliCommand === command);
}

export function getOperationByMcpTool(toolName: string): RegisteredOperation | undefined {
  return operationList.find((operation) => operation.mcpTool === toolName);
}

export function parseOperationInput<TInput extends object, TResult>(
  operation: Operation<TInput, TResult>,
  input: unknown,
): OperationRunResult<TInput> {
  const parsed = operation.inputSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: validationErrorMessage(parsed.error) };
  }
  return { ok: true, data: parsed.data };
}

export function runOperation<TInput extends object, TResult>(
  operation: Operation<TInput, TResult>,
  graph: CodebaseGraph,
  input: TInput,
  context: OperationContext = {},
): OperationRunResult<TResult> {
  try {
    const data = operation.run(graph, input, context);
    const error = errorMessageForData(data);
    if (error) return { ok: false, error, data };
    return { ok: true, data };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    return { ok: false, error };
  }
}
