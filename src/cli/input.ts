import * as Effect from "effect/Effect";
import { parseOperationInput } from "../operations/run.js";
import type { Operation } from "../operations/types.js";
import type { OutputFormat } from "../types/index.js";
import { UsageError } from "./failures.js";

export interface CliCommandOptions {
  json?: boolean;
  force?: boolean;
}

export const PATH_ARGUMENT = ["<path>", "Path to TypeScript codebase"] as const;
export const REPO_ARGUMENT = ["[path]", "Repo root (default: current directory)", "."] as const;
export const JSON_OPTION = ["--json", "Output as JSON"] as const;
export const FORCE_OPTION = ["--force", "Re-index even if HEAD unchanged"] as const;

export const OUTPUT_FORMATS = [
  "text",
  "json",
  "sarif",
  "markdown",
  "annotations",
  "pr-comment-github",
  "pr-comment-gitlab",
  "badge",
  "codeclimate",
  "compact",
] as const satisfies readonly OutputFormat[];

export const FAIL_ON_VALUES = ["error", "warn", "never"] as const;
export const GATE_VALUES = ["all", "new-only"] as const;

/** Integer flags reach the operation schema as numbers; anything else is left for the schema to reject. */
export function optionalIntegerInput(value: string | undefined): unknown {
  if (value === undefined) return undefined;
  const parsed = Number(value);
  return Number.isInteger(parsed) ? parsed : value;
}

/** Numeric flags reach the operation schema as numbers; anything else is left for the schema to reject. */
export function optionalNumberInput(value: string | undefined): unknown {
  if (value === undefined) return undefined;
  const parsed = Number(value);
  return Number.isNaN(parsed) ? value : parsed;
}

/**
 * Forward a numeric flag to code that has no schema validation (`ci`, `watch`).
 * Non-numeric text is passed through unchanged, exactly as before the refactor.
 */
export function unvalidatedNumber(value: unknown): number | undefined {
  return value as number | undefined;
}

/** Treat an empty flag value as not provided. */
export function emptyToUndefined(value: string | undefined): string | undefined {
  return value === "" ? undefined : value;
}

/** Validate operation input, failing with a usage error (exit 2) when it is rejected. */
export function parseInput<TInput extends object, TResult>(
  operation: Operation<TInput, TResult>,
  raw: unknown,
): Effect.Effect<TInput, UsageError> {
  return Effect.suspend(() => {
    const parsed = parseOperationInput(operation, raw);
    return parsed.ok ? Effect.succeed(parsed.data) : Effect.fail(new UsageError({ message: parsed.error }));
  });
}

/** Accept only the listed values for a flag. */
export function parseChoice<TValue extends string>(
  flag: string,
  value: string,
  allowed: readonly TValue[],
): Effect.Effect<TValue, UsageError> {
  const match = allowed.find((candidate) => candidate === value);
  if (match === undefined) {
    return Effect.fail(new UsageError({ message: `${flag} must be one of: ${allowed.join(", ")}` }));
  }
  return Effect.succeed(match);
}

/** Like {@link parseChoice}, but `undefined` passes through as "not provided". */
export function parseOptionalChoice<TValue extends string>(
  flag: string,
  value: string | undefined,
  allowed: readonly TValue[],
): Effect.Effect<TValue | undefined, UsageError> {
  return value === undefined ? Effect.succeed(undefined) : parseChoice(flag, value, allowed);
}
