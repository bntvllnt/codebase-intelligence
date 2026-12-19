import type { z } from "zod";
import type { CodebaseGraph } from "../types/index.js";
import type { Operation, OperationContext, OperationRunResult } from "./types.js";
import { errorMessage } from "../error-message.js";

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
    const error = errorMessage(err);
    return { ok: false, error };
  }
}
