#!/usr/bin/env node

process.on("SIGINT", () => {
  process.exit(0);
});

process.on("uncaughtException", (err) => {
  process.stderr.write(`Fatal: ${err.stack ?? err.message}\n`);
  process.exit(1);
});

import fs from "fs";
import os from "os";
import path from "path";
import { createRequire } from "module";
import { Argument, Command } from "commander";

const require = createRequire(import.meta.url);
const pkg = require("../package.json") as { version: string };
import { startMcpServer } from "./mcp/index.js";
import { runCi, formatCiResult, type CiFormat } from "./ci/index.js";
import { parseCountFlag, parseScoreFlag, type FlagParse } from "./cli-args.js";
import { runDoctor, formatDoctorText, type DoctorAgent, type DoctorProfile } from "./doctor/index.js";
import { explainRule, formatRuleExplanationText } from "./explain/index.js";
import { installHooks, formatHooksText } from "./hooks/index.js";
import { readFindingHistory, recordFindingHistory, formatFindingHistoryText } from "./history/index.js";
import { startLspServer } from "./lsp/index.js";
import { migrateConfig, formatConfigMigrationText } from "./migration/index.js";
import { computeWatchSnapshot, formatWatchSnapshotText, startWatch } from "./watch/index.js";
import { importGraph } from "./persistence/index.js";
import {
  cleanIndexDirectories,
  getCacheFactsForTarget,
} from "./persistence/index-dir.js";
import {
  GraphLoadError,
  loadCodebaseGraph,
  prepareGraphCache,
  type GraphLoadProgress,
} from "./graph-loader/index.js";
import {
  operations,
  parseOperationInput,
  runOperation,
  type Operation,
  type OperationRunResult,
} from "./operations/index.js";
import {
  installRepoFiles,
  installGlobalSkill,
  installGitignoreEntry,
  resolveInitPlan,
  ALL_AGENT_IDS,
} from "./install/index.js";
import { promptSelection } from "./install/prompt.js";
import {
  SKILL_AGENT_IDS,
  applySkills,
  describeSkillEntry,
  findRepoRoot,
  isSkillAgentId,
  isSkillScope,
  loadShippedSkill,
  skillsCliResync,
  skillsStatus,
} from "./install/skills.js";
import { runCheck, exitCodeFor } from "./rules/check.js";
import { formatResult, formatSummaryLine } from "./rules/format.js";
import { ConfigError } from "./config/index.js";
import type {
  CacheFacts,
  CodebaseGraph,
  GlobalSkillResult,
  OutputFormat,
  SkillAgentId,
  SkillScope,
  SkillsApplyReport,
  SkillsStatusReport,
  SkillTargetResult,
  SkillTargetStatus,
} from "./types/index.js";

// ── Helpers ─────────────────────────────────────────────────

let activeCacheFacts: CacheFacts | null = null;

function progress(msg: string): void {
  process.stderr.write(`${msg}\n`);
}

function output(data: string): void {
  process.stdout.write(`${data}\n`);
}

function isJsonObject(data: unknown): data is Record<string, unknown> {
  return typeof data === "object" && data !== null && !Array.isArray(data);
}

function outputJson(data: unknown): void {
  const payload = activeCacheFacts && isJsonObject(data) ? { ...data, cache: activeCacheFacts } : data;
  process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
}

function optionalIntegerInput(value: string | undefined): unknown {
  if (value === undefined) return undefined;
  const parsed = Number(value);
  return Number.isInteger(parsed) ? parsed : value;
}

function optionalNumberInput(value: string | undefined): unknown {
  if (value === undefined) return undefined;
  const parsed = Number(value);
  return Number.isNaN(parsed) ? value : parsed;
}

function validatedFlag(parsed: FlagParse): number | undefined {
  if (parsed.ok) return parsed.value;
  process.stderr.write(`Error: ${parsed.error}\n`);
  return process.exit(2);
}

function printOperationError(result: { error: string; data?: unknown }): never {
  process.stderr.write(`Error: ${result.error}\n`);
  if (isJsonObject(result.data) && Array.isArray(result.data.suggestions) && result.data.suggestions.length > 0) {
    process.stderr.write(`\nDid you mean:\n`);
    for (const suggestion of result.data.suggestions) {
      process.stderr.write(`  ${suggestion}\n`);
    }
  }
  process.exit(1);
}

function parseCliOperationInput<TInput extends object, TResult>(
  operation: Operation<TInput, TResult>,
  input: unknown,
): TInput {
  const parsed = parseOperationInput(operation, input);
  if (!parsed.ok) {
    process.stderr.write(`Error: ${parsed.error}\n`);
    process.exit(2);
  }
  return parsed.data;
}

function runCliOperation<TInput extends object, TResult>(
  operation: Operation<TInput, TResult>,
  graph: CodebaseGraph,
  input: TInput,
  context = {},
): TResult {
  const result: OperationRunResult<TResult> = runOperation(operation, graph, input, context);
  if (!result.ok) printOperationError(result);
  return result.data;
}

function outputOperationText<TInput extends object, TResult>(
  operation: Operation<TInput, TResult>,
  result: TResult,
  input: TInput,
): void {
  output(operation.formatText(result, input));
}

function reportGraphLoadProgress(event: GraphLoadProgress): void {
  progress(event.message);
}

function printGraphLoadError(err: unknown): never {
  if (err instanceof GraphLoadError) {
    process.stderr.write(`Error: ${err.message}\n`);
    process.exit(1);
  }
  throw err;
}

function loadGraph(targetPath: string, force = false): { graph: CodebaseGraph; headHash: string } {
  try {
    const result = loadCodebaseGraph({
      targetPath,
      force,
      persist: true,
      cliVersion: pkg.version,
      onProgress: reportGraphLoadProgress,
    });
    activeCacheFacts = result.cacheFacts;
    return { graph: result.graph, headHash: result.headHash };
  } catch (err) {
    printGraphLoadError(err);
  }
}

// ── CLI Program ─────────────────────────────────────────────

interface CliCommandOptions {
  json?: boolean;
  force?: boolean;
}

interface HotspotOptions extends CliCommandOptions {
  metric?: string;
  limit?: string;
}

interface SearchOptions extends CliCommandOptions {
  limit?: string;
}

interface ChangesOptions extends CliCommandOptions {
  scope?: string;
}

interface DependentsOptions extends CliCommandOptions {
  depth?: string;
}

interface ForcesOptions extends CliCommandOptions {
  cohesion?: string;
  tension?: string;
  escape?: string;
}

interface DeadExportsOptions extends CliCommandOptions {
  module?: string;
  limit?: string;
}

interface OpportunitiesOptions extends CliCommandOptions {
  limit?: string;
}

interface DuplicationOptions extends CliCommandOptions {
  mode?: string;
  minTokens?: string;
  skipLocal?: boolean;
  trace?: string;
}

interface ProcessesOptions extends CliCommandOptions {
  entry?: string;
  limit?: string;
}

interface CodebaseMapOptions extends CliCommandOptions {
  focus?: string;
  scope?: string;
  depth?: string;
  format?: string;
  contextBudget?: string;
}

interface ContentDriftOptions extends CliCommandOptions {
  focus?: string;
  scope?: string;
  minScore?: string;
}

interface HealthOptions extends CliCommandOptions {
  minScore?: string;
  score?: boolean;
}

interface BoundariesOptions extends CliCommandOptions {
  config?: string;
  preset?: string;
  list?: boolean;
}

interface HighwaysOptions extends CliCommandOptions {
  operation?: string;
  shape?: string;
  minRoutes?: string;
  propose?: boolean;
  trace?: string;
}

interface ClustersOptions extends CliCommandOptions {
  minFiles?: string;
}

interface OwnersOptions extends CliCommandOptions {
  groupBy?: string;
  effort?: string;
}

interface WorkspacesOptions extends CliCommandOptions {
  base?: string;
  changed?: boolean;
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

interface DoctorOptions {
  profile?: string;
  agent?: string;
  json?: boolean;
}

interface LspOptions extends CliCommandOptions {
  diagnostics?: boolean;
}

interface WatchOptions extends CliCommandOptions {
  once?: boolean;
  debounce?: string;
}

interface MigrateConfigOptions {
  source?: string;
  write?: boolean;
  json?: boolean;
}

interface HooksOptions {
  dryRun?: boolean;
  apply?: boolean;
  uninstall?: boolean;
  command?: string;
  json?: boolean;
}

interface HistoryOptions {
  json?: boolean;
}

interface RenameOptions extends CliCommandOptions {
  dryRun?: boolean;
}

interface McpOptions {
  index?: boolean;
  force?: boolean;
  status?: boolean;
  clean?: boolean;
}

interface InitOptions {
  agents?: string;
  all?: boolean;
  skill?: boolean;
  gitignore?: boolean;
  yes?: boolean;
  json?: boolean;
}

const program = new Command();

function forceOption(options: CliCommandOptions): boolean {
  return options.force === true || program.opts<{ force?: boolean }>().force === true;
}

program
  .name("codebase-intelligence")
  .description("Analyze TypeScript codebases — architecture, dependencies, metrics.")
  .version(pkg.version)
  // Commander 13 rejects extra positional arguments by default; earlier releases ignored
  // them. Subcommands inherit this setting, so the CLI keeps accepting them.
  .allowExcessArguments();

// Commander auto-generates the command list; only the extras it can't express
// (MCP mode, a starter hint) are appended after it. A second, hand-maintained
// command list would drift out of sync — keep commander as the single source.
program.addHelpText(
  "after",
  "\nMCP mode:\n" +
    "  codebase-intelligence <path>  Start MCP stdio server\n\n" +
    "Try: codebase-intelligence overview ./src",
);

// ── Subcommand: overview ────────────────────────────────────

program
  .command("overview")
  .description("High-level codebase snapshot: files, functions, modules, dependencies")
  .argument("<path>", "Path to TypeScript codebase")
  .option("--json", "Output as JSON")
  .option("--force", "Re-index even if HEAD unchanged")
  .action((targetPath: string, options: CliCommandOptions) => {
    const input = parseCliOperationInput(operations.overview, {});
    const { graph } = loadGraph(targetPath, forceOption(options));
    const result = runCliOperation(operations.overview, graph, input);

    if (options.json) {
      outputJson(result);
      return;
    }

    outputOperationText(operations.overview, result, input);
  });

// ── Subcommand: hotspots ────────────────────────────────────

program
  .command("hotspots")
  .description("Rank files by metric (coupling, pagerank, churn, complexity, blast_radius, ...)")
  .argument("<path>", "Path to TypeScript codebase")
  .option("--metric <metric>", "Metric to rank by (default: coupling)")
  .option("--limit <n>", "Number of results (default: 10)")
  .option("--json", "Output as JSON")
  .option("--force", "Re-index even if HEAD unchanged")
  .action((targetPath: string, options: HotspotOptions) => {
    const input = parseCliOperationInput(operations.hotspots, {
      metric: options.metric ?? "coupling",
      limit: optionalIntegerInput(options.limit),
    });
    const { graph } = loadGraph(targetPath, forceOption(options));
    const result = runCliOperation(operations.hotspots, graph, input);

    if (options.json) {
      outputJson(result);
      return;
    }

    if (!options.metric) {
      progress(`Showing coupling (default). Use --metric to change.`);
    }

    outputOperationText(operations.hotspots, result, input);
  });

// ── Subcommand: file ────────────────────────────────────────

program
  .command("file")
  .description("Detailed file context: exports, imports, dependents, metrics")
  .argument("<path>", "Path to TypeScript codebase")
  .argument("<file>", "File to inspect (relative to codebase root)")
  .option("--json", "Output as JSON")
  .option("--force", "Re-index even if HEAD unchanged")
  .action((targetPath: string, filePath: string, options: CliCommandOptions) => {
    const input = parseCliOperationInput(operations.fileContext, { filePath });
    const { graph } = loadGraph(targetPath, forceOption(options));
    const result = runCliOperation(operations.fileContext, graph, input);
    if ("error" in result) printOperationError({ error: result.error, data: result });

    if (options.json) {
      outputJson(result);
      return;
    }

    outputOperationText(operations.fileContext, result, input);
  });

// ── Subcommand: search ──────────────────────────────────────

program
  .command("search")
  .description("Keyword search across files and symbols (BM25)")
  .argument("<path>", "Path to TypeScript codebase")
  .argument("<query>", "Search query")
  .option("--limit <n>", "Number of results (default: 20)")
  .option("--json", "Output as JSON")
  .option("--force", "Re-index even if HEAD unchanged")
  .action((targetPath: string, query: string, options: SearchOptions) => {
    const input = parseCliOperationInput(operations.search, {
      query,
      limit: options.limit === undefined ? 20 : optionalIntegerInput(options.limit),
    });
    const { graph } = loadGraph(targetPath, forceOption(options));
    const result = runCliOperation(operations.search, graph, input);

    if (options.json) {
      outputJson(result);
      return;
    }

    outputOperationText(operations.search, result, input);
  });

// ── Subcommand: changes ─────────────────────────────────────

program
  .command("changes")
  .description("Analyze git changes: affected files, symbols, risk metrics")
  .argument("<path>", "Path to TypeScript codebase")
  .option("--scope <scope>", "Diff scope: staged, unstaged, or all (default: all)")
  .option("--json", "Output as JSON")
  .option("--force", "Re-index even if HEAD unchanged")
  .action((targetPath: string, options: ChangesOptions) => {
    const input = parseCliOperationInput(operations.changes, { scope: options.scope });
    const { graph } = loadGraph(targetPath, forceOption(options));
    const result = runCliOperation(operations.changes, graph, input, { rootDir: path.resolve(targetPath) });
    if ("error" in result) printOperationError({ error: result.error, data: result });

    if (options.json) {
      outputJson(result);
      return;
    }

    outputOperationText(operations.changes, result, input);
  });

// ── Subcommand: dependents ──────────────────────────────────

program
  .command("dependents")
  .description("File-level blast radius: direct + transitive dependents")
  .argument("<path>", "Path to TypeScript codebase")
  .argument("<file>", "File to inspect (relative to codebase root)")
  .option("--depth <n>", "Max traversal depth (default: 2)")
  .option("--json", "Output as JSON")
  .option("--force", "Re-index even if HEAD unchanged")
  .action((targetPath: string, filePath: string, options: DependentsOptions) => {
    const input = parseCliOperationInput(operations.dependents, {
      filePath,
      depth: optionalIntegerInput(options.depth),
    });
    const { graph } = loadGraph(targetPath, forceOption(options));
    const result = runCliOperation(operations.dependents, graph, input);
    if ("error" in result) printOperationError({ error: result.error, data: result });

    if (options.json) {
      outputJson(result);
      return;
    }

    outputOperationText(operations.dependents, result, input);
  });

// ── Subcommand: modules ────────────────────────────────────

program
  .command("modules")
  .description("Module architecture: cohesion, cross-module deps, circular deps")
  .argument("<path>", "Path to TypeScript codebase")
  .option("--json", "Output as JSON")
  .option("--force", "Re-index even if HEAD unchanged")
  .action((targetPath: string, options: CliCommandOptions) => {
    const input = parseCliOperationInput(operations.moduleStructure, {});
    const { graph } = loadGraph(targetPath, forceOption(options));
    const result = runCliOperation(operations.moduleStructure, graph, input);

    if (options.json) {
      outputJson(result);
      return;
    }

    outputOperationText(operations.moduleStructure, result, input);
  });

// ── Subcommand: forces ─────────────────────────────────────

program
  .command("forces")
  .description("Architectural force analysis: tension, bridges, extraction candidates")
  .argument("<path>", "Path to TypeScript codebase")
  .option("--cohesion <n>", "Min cohesion threshold (default: 0.6)")
  .option("--tension <n>", "Min tension threshold (default: 0.3)")
  .option("--escape <n>", "Min escape velocity threshold (default: 0.5)")
  .option("--json", "Output as JSON")
  .option("--force", "Re-index even if HEAD unchanged")
  .action((targetPath: string, options: ForcesOptions) => {
    const input = parseCliOperationInput(operations.forces, {
      cohesionThreshold: optionalNumberInput(options.cohesion),
      tensionThreshold: optionalNumberInput(options.tension),
      escapeThreshold: optionalNumberInput(options.escape),
    });
    const { graph } = loadGraph(targetPath, forceOption(options));
    const result = runCliOperation(operations.forces, graph, input);

    if (options.json) {
      outputJson(result);
      return;
    }

    outputOperationText(operations.forces, result, input);
  });

// ── Subcommand: dead-exports ───────────────────────────────

program
  .command("dead-exports")
  .description("Find unused exports across the codebase")
  .argument("<path>", "Path to TypeScript codebase")
  .option("--module <module>", "Filter by module path")
  .option("--limit <n>", "Max files (default: 20)")
  .option("--json", "Output as JSON")
  .option("--force", "Re-index even if HEAD unchanged")
  .action((targetPath: string, options: DeadExportsOptions) => {
    const input = parseCliOperationInput(operations.deadExports, {
      module: options.module,
      limit: optionalIntegerInput(options.limit),
    });
    const { graph } = loadGraph(targetPath, forceOption(options));
    const result = runCliOperation(operations.deadExports, graph, input);

    if (options.json) {
      outputJson(result);
      return;
    }

    outputOperationText(operations.deadExports, result, input);
  });

// ── Subcommand: opportunities ──────────────────────────────

program
  .command("opportunities")
  .description("Rank code quality and refactoring opportunities for AI agents")
  .argument("<path>", "Path to TypeScript codebase")
  .option("--limit <n>", "Max opportunities (default: 20)")
  .option("--json", "Output as JSON")
  .option("--force", "Re-index even if HEAD unchanged")
  .action((targetPath: string, options: OpportunitiesOptions) => {
    const input = parseCliOperationInput(operations.opportunities, {
      limit: optionalIntegerInput(options.limit),
    });
    const { graph } = loadGraph(targetPath, forceOption(options));
    const result = runCliOperation(operations.opportunities, graph, input);

    if (options.json) {
      outputJson(result);
      return;
    }

    outputOperationText(operations.opportunities, result, input);
  });

// ── Subcommand: duplicates ─────────────────────────────────

program
  .command("duplicates")
  .description("Detect duplicate function families (strict, mild, weak)")
  .argument("<path>", "Path to TypeScript codebase")
  .option("--mode <mode>", "Clone mode: strict, mild, or weak (default: mild)")
  .option("--min-tokens <n>", "Minimum tokens to consider (default: 30)")
  .option("--skip-local", "Ignore duplicate families confined to one file")
  .option("--trace <id>", "Return token evidence for a duplicate family id")
  .option("--json", "Output as JSON")
  .option("--force", "Re-index even if HEAD unchanged")
  .action((targetPath: string, options: DuplicationOptions) => {
    const input = parseCliOperationInput(operations.duplication, {
      mode: options.mode,
      minTokens: optionalIntegerInput(options.minTokens),
      skipLocal: options.skipLocal,
      trace: options.trace,
    });
    const { graph } = loadGraph(targetPath, forceOption(options));
    const result = runCliOperation(operations.duplication, graph, input);

    if (options.json) {
      outputJson(result);
      return;
    }

    outputOperationText(operations.duplication, result, input);
  });

// ── Subcommand: groups ─────────────────────────────────────

program
  .command("groups")
  .description("Top-level directory groups with aggregate metrics")
  .argument("<path>", "Path to TypeScript codebase")
  .option("--json", "Output as JSON")
  .option("--force", "Re-index even if HEAD unchanged")
  .action((targetPath: string, options: CliCommandOptions) => {
    const input = parseCliOperationInput(operations.groups, {});
    const { graph } = loadGraph(targetPath, forceOption(options));
    const result = runCliOperation(operations.groups, graph, input);

    if (options.json) {
      outputJson(result);
      return;
    }

    outputOperationText(operations.groups, result, input);
  });

// ── Subcommand: symbol ─────────────────────────────────────

program
  .command("symbol")
  .description("Function/class context: callers, callees, metrics")
  .argument("<path>", "Path to TypeScript codebase")
  .argument("<name>", "Symbol name (e.g., 'AuthService', 'getUserById')")
  .option("--json", "Output as JSON")
  .option("--force", "Re-index even if HEAD unchanged")
  .action((targetPath: string, symbolName: string, options: CliCommandOptions) => {
    const input = parseCliOperationInput(operations.symbolContext, { name: symbolName });
    const { graph } = loadGraph(targetPath, forceOption(options));
    const result = runCliOperation(operations.symbolContext, graph, input);
    if ("error" in result) printOperationError({ error: result.error, data: result });

    if (options.json) {
      outputJson(result);
      return;
    }

    outputOperationText(operations.symbolContext, result, input);
  });

// ── Subcommand: impact ─────────────────────────────────────

program
  .command("impact")
  .description("Symbol-level blast radius with depth-grouped impact levels")
  .argument("<path>", "Path to TypeScript codebase")
  .argument("<symbol>", "Symbol name (e.g., 'getUserById')")
  .option("--json", "Output as JSON")
  .option("--force", "Re-index even if HEAD unchanged")
  .action((targetPath: string, symbol: string, options: CliCommandOptions) => {
    const input = parseCliOperationInput(operations.impact, { symbol });
    const { graph } = loadGraph(targetPath, forceOption(options));
    const result = runCliOperation(operations.impact, graph, input);

    if (options.json) {
      outputJson(result);
      return;
    }

    outputOperationText(operations.impact, result, input);
  });

// ── Subcommand: rename ─────────────────────────────────────

program
  .command("rename")
  .description("Find all references for rename planning (read-only)")
  .argument("<path>", "Path to TypeScript codebase")
  .argument("<oldName>", "Current symbol name")
  .argument("<newName>", "New symbol name")
  .option("--no-dry-run", "Actually perform the rename (default: dry run)")
  .option("--json", "Output as JSON")
  .option("--force", "Re-index even if HEAD unchanged")
  .action((targetPath: string, oldName: string, newName: string, options: RenameOptions) => {
    const dryRun = options.dryRun !== false;
    const input = parseCliOperationInput(operations.rename, { oldName, newName, dryRun });
    const { graph } = loadGraph(targetPath, forceOption(options));
    const result = runCliOperation(operations.rename, graph, input);

    if (options.json) {
      outputJson(result);
      return;
    }

    outputOperationText(operations.rename, result, input);
  });

// ── Subcommand: processes ──────────────────────────────────

program
  .command("processes")
  .description("Entry point execution flows through the call graph")
  .argument("<path>", "Path to TypeScript codebase")
  .option("--entry <name>", "Filter by entry point name")
  .option("--limit <n>", "Max processes to return")
  .option("--json", "Output as JSON")
  .option("--force", "Re-index even if HEAD unchanged")
  .action((targetPath: string, options: ProcessesOptions) => {
    const input = parseCliOperationInput(operations.processes, {
      entryPoint: options.entry,
      limit: optionalIntegerInput(options.limit),
    });
    const { graph } = loadGraph(targetPath, forceOption(options));
    const result = runCliOperation(operations.processes, graph, input);

    if (options.json) {
      outputJson(result);
      return;
    }

    outputOperationText(operations.processes, result, input);
  });

// ── Subcommand: map ────────────────────────────────────────

program
  .command("map")
  .description("Focused codebase graph plus token-bounded context pack")
  .argument("<path>", "Path to TypeScript codebase")
  .option("--focus <symbolOrFile>", "Symbol, file, or scope to focus on")
  .option("--scope <scope>", "Directory/module scope to include")
  .option("--depth <n>", "Graph traversal depth (default: 1)")
  .option("--format <format>", "Output format: markdown, json, dot, or graphml")
  .option("--context-budget <n>", "Approximate context pack token budget (default: 1200)")
  .option("--json", "Output as JSON")
  .option("--force", "Re-index even if HEAD unchanged")
  .action((targetPath: string, options: CodebaseMapOptions) => {
    const input = parseCliOperationInput(operations.codebaseMap, {
      focus: options.focus,
      scope: options.scope,
      depth: optionalIntegerInput(options.depth),
      format: options.format,
      contextBudget: optionalIntegerInput(options.contextBudget),
    });
    const { graph } = loadGraph(targetPath, forceOption(options));
    const result = runCliOperation(operations.codebaseMap, graph, input);

    if (options.json || input.format === "json") {
      outputJson(result);
      return;
    }

    outputOperationText(operations.codebaseMap, result, input);
  });

// ── Subcommand: drift ──────────────────────────────────────

program
  .command("drift")
  .description("Detect file, folder, side-effect, shape, and test placement drift")
  .argument("<path>", "Path to TypeScript codebase")
  .option("--focus <fileOrSymbol>", "File, scope, or symbol text to focus on")
  .option("--scope <scope>", "Directory/module scope to include")
  .option("--min-score <n>", "Minimum drift score to report (default: 35)")
  .option("--json", "Output as JSON")
  .option("--force", "Re-index even if HEAD unchanged")
  .action((targetPath: string, options: ContentDriftOptions) => {
    const input = parseCliOperationInput(operations.contentDrift, {
      focus: options.focus,
      scope: options.scope,
      minScore: optionalNumberInput(options.minScore),
    });
    const { graph } = loadGraph(targetPath, forceOption(options));
    const result = runCliOperation(operations.contentDrift, graph, input);

    if (options.json) {
      outputJson(result);
      return;
    }

    outputOperationText(operations.contentDrift, result, input);
  });

// ── Subcommand: health ─────────────────────────────────────

program
  .command("health")
  .description("Compute a CI-gateable health score with maintainability, CRAP, coverage, and risk hotspots")
  .argument("<path>", "Path to TypeScript codebase")
  .option("--score", "Print compact health score text")
  .option("--min-score <n>", "Minimum health score before exit 1 (default: 70)")
  .option("--json", "Output as JSON")
  .option("--force", "Re-index even if HEAD unchanged")
  .action((targetPath: string, options: HealthOptions) => {
    const input = parseCliOperationInput(operations.health, {
      minScore: validatedFlag(parseScoreFlag("--min-score", options.minScore)),
      score: options.score,
    });
    const { graph } = loadGraph(targetPath, forceOption(options));
    const result = runCliOperation(operations.health, graph, input, { rootDir: path.resolve(targetPath) });

    if (options.json) {
      outputJson(result);
    } else {
      outputOperationText(operations.health, result, input);
    }

    if (result.verdict === "fail") {
      process.exitCode = 1;
    }
  });

// ── Subcommand: boundaries ─────────────────────────────────

program
  .command("boundaries")
  .description("Evaluate architecture boundary zones and import rules")
  .argument("<path>", "Path to TypeScript codebase")
  .option("--config <path>", "Config file path (overrides discovery)")
  .option("--preset <preset>", "Preset: bulletproof, layered, hexagonal, or feature-sliced")
  .option("--list", "List resolved zones and rules")
  .option("--json", "Output as JSON")
  .option("--force", "Re-index even if HEAD unchanged")
  .action((targetPath: string, options: BoundariesOptions) => {
    const input = parseCliOperationInput(operations.boundaries, {
      preset: options.preset,
      list: options.list,
    });
    const { graph } = loadGraph(targetPath, forceOption(options));
    const result = runCliOperation(operations.boundaries, graph, input, {
      rootDir: path.resolve(targetPath),
      configPath: options.config,
    });

    if (options.json) {
      outputJson(result);
    } else {
      outputOperationText(operations.boundaries, result, input);
    }

    if (result.verdict === "fail") {
      process.exitCode = 1;
    }
  });

// ── Subcommand: highways ───────────────────────────────────

program
  .command("highways")
  .description("Find repeated routes that should converge on one canonical path")
  .argument("<path>", "Path to TypeScript codebase")
  .option("--operation <verb>", "Operation verb to focus on, such as create or update")
  .option("--shape <name>", "Type/DTO shape to focus on")
  .option("--min-routes <n>", "Minimum routes reaching a sink before reporting (default: 2)")
  .option("--propose", "Include reroute proposal metadata")
  .option("--trace <id>", "Return route evidence for one highway opportunity id")
  .option("--json", "Output as JSON")
  .option("--force", "Re-index even if HEAD unchanged")
  .action((targetPath: string, options: HighwaysOptions) => {
    const input = parseCliOperationInput(operations.highways, {
      operation: options.operation,
      shape: options.shape,
      minRoutes: optionalIntegerInput(options.minRoutes),
      propose: options.propose,
      trace: options.trace,
    });
    const { graph } = loadGraph(targetPath, forceOption(options));
    const result = runCliOperation(operations.highways, graph, input);

    if (options.json) {
      outputJson(result);
      return;
    }

    outputOperationText(operations.highways, result, input);
  });

// ── Subcommand: clusters ───────────────────────────────────

program
  .command("clusters")
  .description("Community-detected file clusters (Louvain algorithm)")
  .argument("<path>", "Path to TypeScript codebase")
  .option("--min-files <n>", "Min files per cluster (default: 0)")
  .option("--json", "Output as JSON")
  .option("--force", "Re-index even if HEAD unchanged")
  .action((targetPath: string, options: ClustersOptions) => {
    const input = parseCliOperationInput(operations.clusters, {
      minFiles: optionalIntegerInput(options.minFiles),
    });
    const { graph } = loadGraph(targetPath, forceOption(options));
    const result = runCliOperation(operations.clusters, graph, input);

    if (options.json) {
      outputJson(result);
      return;
    }

    outputOperationText(operations.clusters, result, input);
  });

// ── Subcommand: owners ─────────────────────────────────────

program
  .command("owners")
  .description("Group ownership, bus-factor, and risk by owner, package, or directory")
  .argument("<path>", "Path to TypeScript codebase")
  .option("--group-by <mode>", "owner, package, or directory (default: owner)")
  .option("--effort <n>", "Minimum risk/effort score to include")
  .option("--json", "Output as JSON")
  .option("--force", "Re-index even if HEAD unchanged")
  .action((targetPath: string, options: OwnersOptions) => {
    const input = parseCliOperationInput(operations.ownership, {
      groupBy: options.groupBy,
      effort: optionalNumberInput(options.effort),
    });
    const { graph } = loadGraph(targetPath, forceOption(options));
    const result = runCliOperation(operations.ownership, graph, input, { rootDir: path.resolve(targetPath) });

    if (options.json) {
      outputJson(result);
      return;
    }

    outputOperationText(operations.ownership, result, input);
  });

// ── Subcommand: architecture ────────────────────────────────

program
  .command("architecture")
  .description("Rank extraction, seam, tension, and locality recommendations")
  .argument("<path>", "Path to TypeScript codebase")
  .option("--json", "Output as JSON")
  .option("--force", "Re-index even if HEAD unchanged")
  .action((targetPath: string, options: CliCommandOptions) => {
    const input = parseCliOperationInput(operations.architectureRecommendations, {});
    const { graph } = loadGraph(targetPath, forceOption(options));
    const result = runCliOperation(operations.architectureRecommendations, graph, input);

    if (options.json) {
      outputJson(result);
      return;
    }

    outputOperationText(operations.architectureRecommendations, result, input);
  });

// ── Subcommand: workspaces ──────────────────────────────────

program
  .command("workspaces")
  .description("Detect package workspaces, changed scopes, and cross-package cycles")
  .argument("<path>", "Path to TypeScript codebase")
  .option("--base <ref>", "Base git ref for changed workspace detection (default: origin/main)")
  .option("--changed", "Return only changed workspaces")
  .option("--json", "Output as JSON")
  .option("--force", "Re-index even if HEAD unchanged")
  .action((targetPath: string, options: WorkspacesOptions) => {
    const input = parseCliOperationInput(operations.workspaces, {
      base: options.base,
      changedOnly: options.changed,
    });
    const { graph } = loadGraph(targetPath, forceOption(options));
    const result = runCliOperation(operations.workspaces, graph, input, { rootDir: path.resolve(targetPath) });

    if (options.json) {
      outputJson(result);
      return;
    }

    outputOperationText(operations.workspaces, result, input);
  });

// ── Subcommand: lsp ─────────────────────────────────────────

program
  .command("lsp")
  .description("Start advisory LSP server or print a diagnostics snapshot")
  .argument("<path>", "Path to TypeScript codebase")
  .option("--diagnostics", "Print diagnostics/hover snapshot and exit")
  .option("--json", "Output snapshot as JSON")
  .option("--force", "Re-index even if HEAD unchanged")
  .action((targetPath: string, options: LspOptions) => {
    const input = parseCliOperationInput(operations.lspSnapshot, {});
    const { graph } = loadGraph(targetPath, forceOption(options));
    const result = runCliOperation(operations.lspSnapshot, graph, input);

    if (options.diagnostics || options.json) {
      if (options.json) outputJson(result);
      else outputOperationText(operations.lspSnapshot, result, input);
      return;
    }

    startLspServer(graph);
  });

// ── Subcommand: watch ───────────────────────────────────────

program
  .command("watch")
  .description("Keep analysis warm while editing; use --once for CI-safe snapshot")
  .argument("<path>", "Path to TypeScript codebase")
  .option("--once", "Print a watch readiness snapshot and exit")
  .option("--debounce <ms>", "Debounce interval in milliseconds (default: 250)")
  .option("--json", "Output as JSON")
  .option("--force", "Re-index even if HEAD unchanged")
  .action((targetPath: string, options: WatchOptions) => {
    const { graph } = loadGraph(targetPath, forceOption(options));
    const snapshot = computeWatchSnapshot(graph, { debounceMs: optionalIntegerInput(options.debounce) as number | undefined });
    if (options.once || options.json) {
      if (options.json) outputJson(snapshot);
      else output(formatWatchSnapshotText(snapshot));
      return;
    }

    output(formatWatchSnapshotText(snapshot));
    const stop = startWatch(path.resolve(targetPath), (file) => {
      output(JSON.stringify({ event: "change", file }));
    }, {
      debounceMs: snapshot.debounceMs,
    });
    process.on("SIGTERM", () => {
      stop();
      process.exit(0);
    });
  });

// ── Subcommand: migrate-config ──────────────────────────────

program
  .command("migrate-config")
  .description("Generate codebase-intelligence config from supported local analyzer settings")
  .argument("<path>", "Repo root")
  .option("--source <name>", "Source profile label (default: auto)")
  .option("--write", "Write codebase-intelligence.json (default: dry-run)")
  .option("--json", "Output as JSON")
  .action((targetPath: string, options: MigrateConfigOptions) => {
    const result = migrateConfig(targetPath, { source: options.source, write: options.write });
    if (options.json) outputJson(result);
    else output(formatConfigMigrationText(result));
  });

// ── Subcommand: hooks ───────────────────────────────────────

program
  .command("hooks")
  .description("Plan or install local hooks that run the same CI gate")
  .argument("<action>", "install or uninstall")
  .argument("[path]", "Repo root (default: current directory)", ".")
  .option("--dry-run", "Plan only (default)")
  .option("--apply", "Write hook changes")
  .option("--command <cmd>", "Hook command")
  .option("--json", "Output as JSON")
  .action((action: string, targetPath: string, options: HooksOptions) => {
    if (action !== "install" && action !== "uninstall") {
      process.stderr.write("Error: hooks action must be install or uninstall\n");
      process.exit(2);
    }
    const result = installHooks(targetPath, {
      dryRun: options.apply !== true,
      uninstall: action === "uninstall",
      command: options.command,
    });
    if (options.json) outputJson(result);
    else output(formatHooksText(result));
  });

// ── Subcommand: history ─────────────────────────────────────

program
  .command("history")
  .description("Read local finding history stored under .codebase-intelligence/")
  .argument("[path]", "Repo root (default: current directory)", ".")
  .option("--json", "Output as JSON")
  .action((targetPath: string, options: HistoryOptions) => {
    const result = readFindingHistory(path.resolve(targetPath));
    if (options.json) outputJson(result);
    else output(formatFindingHistoryText(result));
  });

// ── Subcommand: explain ─────────────────────────────────────

program
  .command("explain")
  .description("Explain a codebase-intelligence rule and how to act on it")
  .argument("<rule>", "Rule id")
  .option("--json", "Output as JSON")
  .action((ruleId: string, options: CliCommandOptions) => {
    const result = explainRule(ruleId);
    if (options.json) outputJson(result);
    else output(formatRuleExplanationText(result));
    if (!result.found) process.exitCode = 2;
  });

// ── Subcommand: doctor ──────────────────────────────────────

const doctorProfileValues: Partial<Record<string, DoctorProfile>> = {
  local: "local",
  ci: "ci",
  agent: "agent",
  mcp: "mcp",
};

const doctorAgentValues: Partial<Record<string, DoctorAgent>> = {
  codex: "codex",
  claude: "claude",
  cursor: "cursor",
  generic: "generic",
};

function parseDoctorOption<TValue extends string>(
  value: string | undefined,
  values: Partial<Record<string, TValue>>,
): TValue | undefined {
  return value === undefined ? undefined : values[value];
}

function parseDoctorProfile(value: string | undefined): DoctorProfile | undefined {
  return parseDoctorOption(value, doctorProfileValues);
}

function parseDoctorAgent(value: string | undefined): DoctorAgent | undefined {
  return parseDoctorOption(value, doctorAgentValues);
}

program
  .command("doctor")
  .description("Read-only setup auditor for local, CI, MCP, and coding-agent workflows")
  .argument("[path]", "Repo root (default: current directory)", ".")
  .option("--profile <profile>", "local, ci, agent, or mcp")
  .option("--agent <agent>", "codex, claude, cursor, or generic")
  .option("--json", "Output as JSON")
  .action((targetPath: string, options: DoctorOptions) => {
    const profile = parseDoctorProfile(options.profile);
    const agent = parseDoctorAgent(options.agent);
    if (options.profile && !profile) {
      process.stderr.write("Error: --profile must be one of: local, ci, agent, mcp\n");
      process.exit(2);
    }
    if (options.agent && !agent) {
      process.stderr.write("Error: --agent must be one of: codex, claude, cursor, generic\n");
      process.exit(2);
    }
    const result = runDoctor(targetPath, {
      profile,
      agent,
      homeDir: os.homedir(),
      cwd: process.cwd(),
      xdgStateHome: process.env.XDG_STATE_HOME,
    });
    if (options.json) outputJson(result);
    else output(formatDoctorText(result));
    if (result.status === "fail") process.exitCode = 1;
  });

// ── Subcommand: ci ──────────────────────────────────────────

function resolveCiFormat(options: CiOptions): CiFormat | null {
  const value = options.json ? "json" : options.comment === "markdown" ? "pr-comment-github" : options.format ?? "compact";
  const allowed: readonly CiFormat[] = ["text", "json", "sarif", "markdown", "annotations", "pr-comment-github", "pr-comment-gitlab", "badge", "codeclimate", "compact"];
  return allowed.includes(value as CiFormat) ? value as CiFormat : null;
}

program
  .command("ci")
  .description("Run one PR-friendly quality gate around check, changes, health, and architecture signals")
  .argument("<path>", "Path to TypeScript codebase")
  .option("--config <path>", "Config file path (overrides discovery)")
  .option("--base <ref>", "Base git ref for new-only gating (default: origin/main)")
  .option("--new-only", "Gate only new findings (default)")
  .option("--all", "Gate all findings")
  .option("--fail-on <severity>", "Severity that fails the gate: error, warn, never")
  .option("--min-score <n>", "Minimum health score before exit 1")
  .option("--max-new <n>", "Maximum new findings allowed")
  .option("--baseline <path>", "Existing findings baseline JSON")
  .option("--format <fmt>", "text, json, sarif, markdown, annotations, pr-comment-github, pr-comment-gitlab, badge, codeclimate, compact")
  .option("--output <path>", "Write formatted output to file")
  .option("--comment <mode>", "PR comment mode: markdown")
  .option("--summary", "Print compact summary")
  .option("--production", "Exclude test/dev files from production risk")
  .option("--changed-since <ref>", "Line-level filter from git diff against ref")
  .option("--diff-file <path>", "Line-level filter from a unified diff file")
  .option("--history", "Record local finding history under .codebase-intelligence/")
  .option("--changed-workspaces", "Include changed workspace summary in JSON output")
  .option("--json", "Shortcut for --format json")
  .option("--force", "Re-index even if HEAD unchanged")
  .action((targetPath: string, options: CiOptions) => {
    const format = resolveCiFormat(options);
    if (!format) {
      process.stderr.write("Error: unsupported --format\n");
      process.exit(2);
    }
    const failOn = parseFailOn(options.failOn);
    if (failOn === false) {
      process.stderr.write("Error: --fail-on must be one of: error, warn, never\n");
      process.exit(2);
    }
    const minScore = validatedFlag(parseScoreFlag("--min-score", options.minScore));
    const maxNew = validatedFlag(parseCountFlag("--max-new", options.maxNew));

    try {
      const rootDir = path.resolve(targetPath);
      const { graph } = loadGraph(targetPath, forceOption(options));
      const result = runCi(graph, rootDir, {
        configPath: options.config,
        base: options.base,
        newOnly: options.all === true ? false : true,
        failOn,
        minScore,
        maxNew,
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
      else output(rendered);
      process.exitCode = result.exitCode;
    } catch (err) {
      if (err instanceof ConfigError) {
        process.stderr.write(`Config error: ${err.message}\n`);
        process.exit(2);
      }
      const message = err instanceof Error ? err.message : String(err);
      process.stderr.write(`Analyzer error: ${message}\n`);
      process.exit(3);
    }
  });

// ── Subcommand: skills ─────────────────────────────────────

interface SkillsCommandOptions extends CliCommandOptions {
  scope?: string;
  agents?: string[];
}

function collectRepeated(value: string, previous: string[] | undefined): string[] {
  return [...(previous ?? []), value];
}

type SkillsAction = "status" | "install" | "upgrade";

function isSkillsAction(value: string): value is SkillsAction {
  return value === "status" || value === "install" || value === "upgrade";
}

function skillsUsageError(message: string): never {
  process.stderr.write(`Error: ${message}\n`);
  process.exit(2);
}

/**
 * `--agents` may be repeated and each value may be a comma list; the result is
 * their union. An occurrence with no agent in it is an error, never ignored.
 */
function parseSkillAgents(values: readonly string[] | undefined): SkillAgentId[] {
  if (values === undefined) return [...SKILL_AGENT_IDS];
  const requested = values.flatMap((value) => {
    const ids = value
      .split(",")
      .map((agent) => agent.trim())
      .filter(Boolean);
    if (ids.length === 0) skillsUsageError(`--agents needs at least one of: ${SKILL_AGENT_IDS.join(", ")}`);
    return ids;
  });
  const unknown = requested.filter((agent) => !isSkillAgentId(agent));
  if (unknown.length > 0) {
    skillsUsageError(`Unknown agents: ${unknown.join(", ")}. Available: ${SKILL_AGENT_IDS.join(", ")}`);
  }
  return [...new Set(requested.filter(isSkillAgentId))];
}

/**
 * Project scope is the git repository containing `targetPath`, or `targetPath`
 * itself when it is not in one or the repository is rooted at the home
 * directory. It never falls back to the home directory: user scope is only
 * used when asked for.
 */
function resolveSkillsBase(targetPath: string, scopeOption: string | undefined): { scope: SkillScope; base: string } {
  if (scopeOption !== undefined && !isSkillScope(scopeOption)) skillsUsageError("--scope must be project or user");
  if (!fs.existsSync(targetPath)) skillsUsageError(`Path does not exist: ${targetPath}`);
  if (!fs.statSync(targetPath).isDirectory()) skillsUsageError(`Path is not a directory: ${targetPath}`);

  const scope: SkillScope = scopeOption !== undefined && isSkillScope(scopeOption) ? scopeOption : "project";
  return scope === "user" ? { scope, base: os.homedir() } : { scope, base: findRepoRoot(targetPath, os.homedir()) ?? targetPath };
}

function skillNote(target: SkillTargetStatus | SkillTargetResult, shippedVersion: string): string {
  if ("error" in target && target.error !== null) return `  (${target.error})`;
  if (target.entry !== null) return `  (${describeSkillEntry(target.entry)})`;
  switch (target.state) {
    case "outdated":
      return `  (installed ${target.installedVersion ?? "unversioned"}, shipped ${shippedVersion})`;
    case "newer":
      return `  (installed ${target.installedVersion ?? "unversioned"} is newer than this CLI's ${shippedVersion}; left alone, \`skills upgrade --force\` replaces it)`;
    case "customized":
      return "  (edited locally; `skills upgrade --force` replaces it)";
    default:
      return "";
  }
}

function countFailedTargets(report: SkillsStatusReport | SkillsApplyReport): number {
  return report.targets.filter((target) => "error" in target && target.error !== null).length;
}

function formatSkillsText(
  command: SkillsAction,
  report: SkillsStatusReport | SkillsApplyReport,
  environment: { cwd: string },
): string[] {
  const lines = [
    `Codebase Intelligence — skills ${command}`,
    `Scope: ${report.scope} (${report.root})`,
    `Shipped skill: ${report.shipped.version} (${report.shipped.source})`,
  ];
  const { managedBy, lockProblem } = report;
  if (managedBy !== null) {
    const source = managedBy.source === null ? "" : `, source ${managedBy.source}`;
    lines.push(`Managed: this skill is managed by the skills CLI (${managedBy.lockFile}${source}); codebase-intelligence leaves it to that tool.`);
  }
  if (lockProblem !== null) {
    lines.push(
      `Lock: ${lockProblem.lockFile} ${lockProblem.reason}; nothing is written while it is unclear whether the skills CLI owns this install. Repair or remove the file, or run \`skills upgrade --force\` to replace an existing copy anyway.`,
    );
  }
  for (const target of report.targets) {
    const label = "action" in target ? target.action : target.state;
    lines.push(`  ${label.padEnd(10)} ${target.agent.padEnd(7)} ${target.path}${skillNote(target, report.shipped.version)}`);
  }
  if (report.fixes.length > 0 || report.manualReview.length > 0) lines.push("");
  for (const fix of report.fixes) lines.push(`Fix: ${fix}`);
  for (const review of report.manualReview) lines.push(`Review: ${review}`);

  const rewritten = report.targets.some((target) => "action" in target && target.action === "updated");
  if (managedBy !== null && rewritten) {
    const resync = skillsCliResync({ scope: report.scope, base: report.root, cwd: environment.cwd, managedBy });
    lines.push(
      "",
      `Note: ${managedBy.lockFile} still describes the copy the skills CLI installed, and --force modified that copy, so \`npx skills update\` cannot be relied on to restore it.`,
      resync === null ? "To hand it back, re-add it with the skills CLI from its original source." : `To hand it back, re-add it from its source: ${resync}`,
    );
  }
  return lines;
}

program
  .command("skills")
  .description("Detect, install, and upgrade the agent skill shipped with this package")
  .argument("<action>", "status, install, or upgrade")
  .addArgument(new Argument("[path]", "A path inside the repo").default(".", "current directory"))
  .option("--scope <scope>", "project (default) or user")
  .option(
    "--agents <list>",
    `Comma-separated agents; repeat the flag to add more. Available: ${SKILL_AGENT_IDS.join(", ")} (default: all)`,
    collectRepeated,
  )
  .option("--force", "upgrade only: also replace locally edited skills and installs owned by the skills CLI")
  .option("--json", "Output as JSON")
  .addHelpText(
    "after",
    `
Scopes:
  project (default)  The git repository containing <path>. Outside a repository, <path> itself is the root.
  user               Your home directory.

Targets (<base> is the project root or your home):
  agents  <base>/.agents/skills/codebase-intelligence/SKILL.md   Codex, Cursor, Gemini CLI, GitHub Copilot read .agents/skills in a project
  claude  <base>/.claude/skills/codebase-intelligence/SKILL.md   Claude Code
  User scope writes only ~/.agents/skills (Codex) and ~/.claude/skills (Claude Code). The skills CLI gives
  Cursor, Gemini CLI and GitHub Copilot their own user folders; install there with: npx skills add -g

Actions:
  status    Report each target: missing, current, outdated, newer, customized, symlink, blocked.
  install   Write missing skills. Existing files are never changed.
  upgrade   Replace outdated, unmodified skills. Edited files and copies newer than this CLI need --force.
  Exit codes: 0 done (a skipped target is not an error), 1 a write failed or the skill could not be read, 2 invalid input.

Safety:
  A link or unexpected file anywhere on the target path is reported and never written through.
  An install owned by the skills CLI (npx skills; its lock file lists this skill) is left to it:
  status prints its update command, and only upgrade --force rewrites it.
  A copy is current when its content matches this CLI's, whatever version stamp it carries.
  An untouched copy with different content is outdated, or newer when its version is provably
  higher than this CLI's (a higher x.y.z, or a release of the same x.y.z as a canary); newer
  copies are never downgraded without --force. Two canaries have no order and stay outdated.

Examples:
  codebase-intelligence skills status --json
  codebase-intelligence skills install --scope user
  codebase-intelligence skills upgrade --scope user --agents claude`,
  )
  .action((action: string, targetPath: string, options: SkillsCommandOptions) => {
    if (!isSkillsAction(action)) skillsUsageError("skills action must be status, install, or upgrade");
    const force = forceOption(options);
    if (force && action !== "upgrade") skillsUsageError("--force only applies to `skills upgrade`");

    const agents = parseSkillAgents(options.agents);
    const { scope, base } = resolveSkillsBase(path.resolve(targetPath), options.scope);
    const environment = { cwd: process.cwd(), xdgStateHome: process.env.XDG_STATE_HOME };

    let failed = 0;
    try {
      const shipped = loadShippedSkill();
      const common = { scope, base, agents, ...environment };
      const report =
        action === "status"
          ? skillsStatus(shipped, common)
          : applySkills(shipped, { ...common, create: action === "install", update: action === "upgrade", force });

      if (options.json) outputJson({ cliVersion: pkg.version, command: action, ...report });
      else for (const line of formatSkillsText(action, report, environment)) output(line);
      failed = countFailedTargets(report);
    } catch (err) {
      process.stderr.write(`Error: ${err instanceof Error ? err.message : String(err)}\n`);
      process.exit(1);
    }
    if (failed > 0) {
      process.stderr.write(`Error: ${String(failed)} ${failed === 1 ? "target" : "targets"} could not be written.\n`);
      process.exit(1);
    }
  });

// ── Subcommand: init ───────────────────────────────────────

function exitWhenGlobalSkillFailed(result: GlobalSkillResult | undefined): void {
  if (result?.action !== "failed") return;
  process.stderr.write("Error: the global skill could not be written.\n");
  process.exit(1);
}

program
  .command("init")
  .description("Set up AI agents to use codebase-intelligence: write per-agent instruction files (+ optional skill)")
  .argument("[path]", "Repo root (default: current directory)", ".")
  .option("--agents <list>", `Comma-separated agents, non-interactive. Available: ${ALL_AGENT_IDS.join(", ")}`)
  .option("--all", "Target every agent (non-interactive)")
  .option("--skill", "Also install the global Claude skill (opt-in)")
  .option("--gitignore", "Add .codebase-intelligence/ to .gitignore")
  .option("-y, --yes", "Accept defaults without prompting")
  .option("--json", "Output as JSON (implies non-interactive)")
  .action(async (targetPath: string, options: InitOptions) => {
    const resolved = path.resolve(targetPath);
    if (!fs.existsSync(resolved)) {
      process.stderr.write(`Error: Path does not exist: ${targetPath}\n`);
      process.exit(1);
    }

    const isTty = process.stdin.isTTY && process.stdout.isTTY;
    const plan = resolveInitPlan(options, isTty);

    if (plan.invalidAgents.length > 0) {
      process.stderr.write(
        `Error: Unknown agents: ${plan.invalidAgents.join(", ")}. Available: ${ALL_AGENT_IDS.join(", ")}\n`,
      );
      process.exit(2);
    }

    let agents = plan.agents;
    let installSkill = plan.installSkill;

    if (plan.mode === "interactive") {
      const selection = await promptSelection(agents, installSkill);
      if (!selection) {
        output("Cancelled — nothing written.");
        return;
      }
      agents = selection.agents;
      installSkill = selection.skill;
    }

    const installGitignore = plan.installGitignore;

    if (agents.length === 0 && !installSkill && !installGitignore) {
      output("Nothing selected — nothing to do.");
      return;
    }

    const repoResults = installRepoFiles(resolved, { agents });
    const gitignoreResult = installGitignore ? installGitignoreEntry(resolved) : undefined;
    const skillResult = installSkill ? installGlobalSkill(os.homedir(), process.env.XDG_STATE_HOME) : undefined;

    if (options.json) {
      outputJson({
        repoFiles: repoResults,
        gitignore: gitignoreResult ?? null,
        skill: skillResult ?? null,
        cache: getCacheFactsForTarget(resolved, gitignoreResult?.action === "created" || gitignoreResult?.action === "updated"),
      });
      exitWhenGlobalSkillFailed(skillResult);
      return;
    }

    output(`Codebase Intelligence — agent adoption`);
    output(`──────────────────────────────────────`);
    if (repoResults.length > 0) {
      output(`Repo instruction files (${resolved}):`);
      for (const r of repoResults) {
        output(`  ${r.action.padEnd(9)} ${r.path}`);
      }
    }
    if (skillResult) {
      output(``);
      output(`Global skill:`);
      const why = skillResult.reason === undefined ? "" : `  (${skillResult.reason})`;
      output(`  ${skillResult.action.padEnd(9)} ${skillResult.path}${why}`);
    }
    if (gitignoreResult) {
      output(``);
      output(`Git ignore:`);
      output(`  ${gitignoreResult.action.padEnd(9)} ${gitignoreResult.path}`);
    }
    output(``);
    output(`Done. Selected agents will be told to query codebase-intelligence first.`);
    output(`Re-run anytime — writes are idempotent (managed blocks only).`);
    exitWhenGlobalSkillFailed(skillResult);
  });

// ── Subcommand: check ──────────────────────────────────────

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

function resolveCheckFormat(options: CheckOptions): OutputFormat | null {
  if (options.json) return "json";
  if (!options.format) return "text";
  const formats: readonly OutputFormat[] = ["text", "json", "sarif", "markdown", "annotations", "pr-comment-github", "pr-comment-gitlab", "badge", "codeclimate", "compact"];
  return formats.includes(options.format as OutputFormat) ? options.format as OutputFormat : null;
}

function parseFailOn(value: string | undefined): "error" | "warn" | "never" | undefined | false {
  if (value === undefined) return undefined;
  if (value === "error" || value === "warn" || value === "never") return value;
  return false;
}

function parseGate(value: string | undefined): "all" | "new-only" | undefined | false {
  if (value === undefined) return undefined;
  if (value === "all" || value === "new-only") return value;
  return false;
}

program
  .command("check")
  .description("Run the rules engine and gate on findings")
  .argument("<path>", "Path to TypeScript codebase")
  .option("--config <path>", "Config file path (overrides discovery)")
  .option("--format <fmt>", "Output: text, json, sarif, markdown, annotations, pr-comment-github, pr-comment-gitlab, badge, codeclimate, or compact")
  .option("--fail-on <severity>", "Severity that fails the gate: error, warn, never")
  .option("--gate <mode>", "Gate mode: all or new-only")
  .option("--base <ref>", "Base git ref for new-only gating")
  .option("--changed-since <ref>", "Line-level filter from git diff against ref")
  .option("--diff-file <path>", "Line-level filter from a unified diff file")
  .option("--production", "Exclude test/dev files from production risk")
  .option("--quiet", "Suppress output when the result passes")
  .option("--summary", "Print summary counts only")
  .option("--json", "Shortcut for --format json")
  .option("--force", "Re-index even if HEAD unchanged")
  .action((targetPath: string, options: CheckOptions) => {
    const format = resolveCheckFormat(options);
    if (!format) {
      process.stderr.write("Error: --format must be one of: text, json, sarif, markdown, annotations, pr-comment-github, pr-comment-gitlab, badge, codeclimate, compact\n");
      process.exit(2);
    }

    const failOn = parseFailOn(options.failOn);
    if (failOn === false) {
      process.stderr.write("Error: --fail-on must be one of: error, warn, never\n");
      process.exit(2);
    }

    const gate = parseGate(options.gate);
    if (gate === false) {
      process.stderr.write("Error: --gate must be one of: all, new-only\n");
      process.exit(2);
    }

    try {
      const { graph } = loadGraph(targetPath, forceOption(options));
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
      if (!silent) {
        output(options.summary ? formatSummaryLine(result) : formatResult(result, format));
      }

      process.exitCode = exitCodeFor(result);
      return;
    } catch (err) {
      if (err instanceof ConfigError) {
        process.stderr.write(`Config error: ${err.message}\n`);
        process.exit(2);
      }
      throw err;
    }
  });

// ── MCP fallback (backward compat) ──────────────────────────

program
  .command("mcp", { hidden: true })
  .description("Start MCP stdio server (explicit)")
  .argument("<path>", "Path to TypeScript codebase")
  .option("--index", "Persist graph index")
  .option("--force", "Re-index even if HEAD unchanged")
  .action(async (targetPath: string, options: McpOptions) => {
    await runMcpMode(targetPath, options);
  });

async function runMcpMode(targetPath: string, options: McpOptions): Promise<void> {
  if (options.clean) {
    const removed = cleanIndexDirectories(targetPath);
    if (removed.length === 0) {
      progress("No index found.");
    } else {
      for (const dir of removed) progress(`Removed index at ${dir}`);
    }
    return;
  }

  if (options.status) {
    const cache = prepareGraphCache({ targetPath, onProgress: reportGraphLoadProgress });
    activeCacheFacts = cache.cacheFacts;
    const indexDir = cache.indexDir;
    const result = importGraph(indexDir);
    if (!result) {
      progress("No index found. Run with --index to create one.");
      return;
    }
    const metaPath = path.join(indexDir, "meta.json");
    const meta = JSON.parse(fs.readFileSync(metaPath, "utf-8")) as {
      headHash: string;
      timestamp: string;
      cacheKey?: string;
    };
    progress(`Index status:`);
    progress(`  Head:      ${meta.headHash}`);
    progress(`  Indexed:   ${meta.timestamp}`);
    progress(`  Cache key: ${meta.cacheKey ? meta.cacheKey.slice(0, 12) : "legacy"}`);
    progress(`  Files:     ${result.graph.nodes.filter((n) => n.type === "file").length}`);
    progress(`  Symbols:   ${result.graph.symbolNodes.length}`);
    progress(`  Edges:     ${result.graph.edges.length}`);
    return;
  }

  try {
    const result = loadCodebaseGraph({
      targetPath,
      force: options.force === true,
      persist: options.index === true,
      cliVersion: pkg.version,
      onProgress: reportGraphLoadProgress,
    });
    activeCacheFacts = result.cacheFacts;
    await startMcpServer(result.graph);
  } catch (err) {
    printGraphLoadError(err);
  }
}

// ── Default action: bare <path> → MCP mode ──────────────────

program
  .argument("[path]", "Path to codebase (starts MCP mode)")
  .option("--mcp", "Start as MCP stdio server (backward compatibility)")
  .option("--index", "Persist graph index to .codebase-intelligence/")
  .option("--force", "Re-index even if HEAD unchanged")
  .option("--status", "Print index status and exit")
  .option("--clean", "Remove .codebase-intelligence/ and legacy .code-visualizer/ indexes and exit")
  .action(async (targetPath: string | undefined, options: McpOptions) => {
    if (!targetPath) {
      program.help();
      return;
    }
    await runMcpMode(targetPath, options);
  });

program.parse();
