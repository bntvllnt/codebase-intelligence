import fs from "fs";
import path from "path";
import type { Command } from "commander";
import * as Effect from "effect/Effect";
import { formatCiResult, runCi } from "../../ci/index.js";
import { ConfigError } from "../../config/index.js";
import { recordFindingHistory } from "../../history/index.js";
import { exitCodeFor, runCheck } from "../../rules/check.js";
import { formatResult, formatSummaryLine } from "../../rules/format.js";
import type { OutputFormat } from "../../types/index.js";
import { errorMessage } from "../../error-message.js";
import { AnalyzerFailure, ConfigFailure, UsageError } from "../failures.js";
import {
  FAIL_ON_VALUES,
  FORCE_OPTION,
  GATE_VALUES,
  OUTPUT_FORMATS,
  PATH_ARGUMENT,
  optionalIntegerInput,
  optionalNumberInput,
  parseChoice,
  parseOptionalChoice,
  unvalidatedNumber,
  type CliCommandOptions,
} from "../input.js";
import { writeLine } from "../output.js";
import { loadGraph, type QueryFailure } from "../query.js";
import { action, type CliRuntime } from "../runtime.js";

interface CheckOptions extends CliCommandOptions {
  config?: string;
  format?: string;
  failOn?: string;
  gate?: string;
  base?: string;
  changedSince?: string;
  diffFile?: string;
  production?: boolean;
  quiet?: boolean;
  summary?: boolean;
}

interface CiOptions extends CliCommandOptions {
  config?: string;
  format?: string;
  output?: string;
  failOn?: string;
  minScore?: string;
  maxNew?: string;
  base?: string;
  all?: boolean;
  baseline?: string;
  comment?: string;
  summary?: boolean;
  production?: boolean;
  changedSince?: string;
  diffFile?: string;
  history?: boolean;
  changedWorkspaces?: boolean;
}

function checkFormat(options: CheckOptions): Effect.Effect<OutputFormat, UsageError> {
  if (options.json) return Effect.succeed("json");
  if (!options.format) return Effect.succeed("text");
  return parseChoice("--format", options.format, OUTPUT_FORMATS);
}

function ciFormat(options: CiOptions): Effect.Effect<OutputFormat, UsageError> {
  const requested = options.json ? "json" : options.comment === "markdown" ? "pr-comment-github" : (options.format ?? "compact");
  return parseChoice("--format", requested, OUTPUT_FORMATS).pipe(
    Effect.mapError(() => new UsageError({ message: "unsupported --format" })),
  );
}

function configFailureOrDie(defect: unknown): Effect.Effect<never, ConfigFailure> {
  return defect instanceof ConfigError ? Effect.fail(new ConfigFailure({ message: defect.message })) : Effect.die(defect);
}

function configOrAnalyzerFailure(defect: unknown): Effect.Effect<never, ConfigFailure | AnalyzerFailure> {
  if (defect instanceof ConfigError) return Effect.fail(new ConfigFailure({ message: defect.message }));
  return Effect.fail(new AnalyzerFailure({ message: errorMessage(defect) }));
}

function checkCommand(
  runtime: CliRuntime,
  targetPath: string,
  options: CheckOptions,
): Effect.Effect<void, QueryFailure | ConfigFailure> {
  return Effect.gen(function* () {
    const format = yield* checkFormat(options);
    const failOn = yield* parseOptionalChoice("--fail-on", options.failOn, FAIL_ON_VALUES);
    const gate = yield* parseOptionalChoice("--gate", options.gate, GATE_VALUES);
    const graph = yield* loadGraph(runtime, targetPath, options);
    const result = runCheck(graph, path.resolve(targetPath), {
      configPath: options.config,
      format,
      failOn,
      gate,
      base: options.base,
      changedSince: options.changedSince,
      diffFile: options.diffFile,
      production: options.production,
      quiet: options.quiet,
      summary: options.summary,
    });
    const silent = options.quiet === true && result.verdict === "pass";
    if (!silent) writeLine(runtime, options.summary ? formatSummaryLine(result) : formatResult(result, format));
    runtime.exitCode = exitCodeFor(result);
  }).pipe(Effect.catchAllDefect(configFailureOrDie));
}

function ciCommand(
  runtime: CliRuntime,
  targetPath: string,
  options: CiOptions,
): Effect.Effect<void, QueryFailure | ConfigFailure | AnalyzerFailure> {
  return Effect.gen(function* () {
    const format = yield* ciFormat(options);
    const failOn = yield* parseOptionalChoice("--fail-on", options.failOn, FAIL_ON_VALUES);
    const rootDir = path.resolve(targetPath);
    const graph = yield* loadGraph(runtime, targetPath, options);
    const result = runCi(graph, rootDir, {
      configPath: options.config,
      base: options.base,
      newOnly: options.all !== true,
      failOn,
      minScore: unvalidatedNumber(optionalNumberInput(options.minScore)),
      maxNew: unvalidatedNumber(optionalIntegerInput(options.maxNew)),
      baseline: options.baseline,
      format,
      output: options.output,
      summary: options.summary,
      production: options.production,
      changedSince: options.changedSince,
      diffFile: options.diffFile,
      changedWorkspaces: options.changedWorkspaces,
    });
    if (options.history) recordFindingHistory(rootDir, result.check);
    const rendered = formatCiResult(result, format, options.summary);
    if (options.output) fs.writeFileSync(path.resolve(rootDir, options.output), `${rendered}\n`);
    else writeLine(runtime, rendered);
    runtime.exitCode = result.exitCode;
  }).pipe(Effect.catchAllDefect(configOrAnalyzerFailure));
}

export function registerCi(program: Command, runtime: CliRuntime): void {
  program
    .command("ci")
    .description("Run one PR-friendly quality gate around check, changes, health, and architecture signals")
    .argument(...PATH_ARGUMENT)
    .option("--config <path>", "Config file path (overrides discovery)")
    .option("--base <ref>", "Base git ref for new-only gating (default: origin/main)")
    .option("--new-only", "Gate only new findings (default)")
    .option("--all", "Gate all findings")
    .option("--fail-on <severity>", "Severity that fails the gate: error, warn, never")
    .option("--min-score <n>", "Minimum health score before exit 1")
    .option("--max-new <n>", "Maximum new findings allowed")
    .option("--baseline <path>", "Existing findings baseline JSON")
    .option(
      "--format <fmt>",
      "text, json, sarif, markdown, annotations, pr-comment-github, pr-comment-gitlab, badge, codeclimate, compact",
    )
    .option("--output <path>", "Write formatted output to file")
    .option("--comment <mode>", "PR comment mode: markdown")
    .option("--summary", "Print compact summary")
    .option("--production", "Exclude test/dev files from production risk")
    .option("--changed-since <ref>", "Line-level filter from git diff against ref")
    .option("--diff-file <path>", "Line-level filter from a unified diff file")
    .option("--history", "Record local finding history under .codebase-intelligence/")
    .option("--changed-workspaces", "Include changed workspace summary in JSON output")
    .option("--json", "Shortcut for --format json")
    .option(...FORCE_OPTION)
    .action(action(runtime, (targetPath: string, options: CiOptions) => ciCommand(runtime, targetPath, options)));
}

export function registerCheck(program: Command, runtime: CliRuntime): void {
  program
    .command("check")
    .description("Run the rules engine and gate on findings")
    .argument(...PATH_ARGUMENT)
    .option("--config <path>", "Config file path (overrides discovery)")
    .option(
      "--format <fmt>",
      "Output: text, json, sarif, markdown, annotations, pr-comment-github, pr-comment-gitlab, badge, codeclimate, or compact",
    )
    .option("--fail-on <severity>", "Severity that fails the gate: error, warn, never")
    .option("--gate <mode>", "Gate mode: all or new-only")
    .option("--base <ref>", "Base git ref for new-only gating")
    .option("--changed-since <ref>", "Line-level filter from git diff against ref")
    .option("--diff-file <path>", "Line-level filter from a unified diff file")
    .option("--production", "Exclude test/dev files from production risk")
    .option("--quiet", "Suppress output when the result passes")
    .option("--summary", "Print summary counts only")
    .option("--json", "Shortcut for --format json")
    .option(...FORCE_OPTION)
    .action(action(runtime, (targetPath: string, options: CheckOptions) => checkCommand(runtime, targetPath, options)));
}
