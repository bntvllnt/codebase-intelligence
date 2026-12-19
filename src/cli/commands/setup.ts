import path from "path";
import type { Command } from "commander";
import * as Effect from "effect/Effect";
import { formatDoctorText, runDoctor, type DoctorAgent, type DoctorProfile } from "../../doctor/index.js";
import { explainRule, formatRuleExplanationText } from "../../explain/index.js";
import { formatHooksText, installHooks } from "../../hooks/index.js";
import { formatFindingHistoryText, readFindingHistory } from "../../history/index.js";
import { formatConfigMigrationText, migrateConfig } from "../../migration/index.js";
import { UsageError } from "../failures.js";
import { REPO_ARGUMENT, emptyToUndefined, parseOptionalChoice } from "../input.js";
import { writeResult } from "../output.js";
import { action, type CliRuntime } from "../runtime.js";

const DOCTOR_PROFILES = ["local", "ci", "agent", "mcp"] as const satisfies readonly DoctorProfile[];
const DOCTOR_AGENTS = ["codex", "claude", "cursor", "generic"] as const satisfies readonly DoctorAgent[];
const HOOK_ACTIONS = ["install", "uninstall"] as const;

interface JsonOnlyOptions {
  json?: boolean;
}

interface MigrateConfigOptions extends JsonOnlyOptions {
  source?: string;
  write?: boolean;
}

interface HooksOptions extends JsonOnlyOptions {
  dryRun?: boolean;
  apply?: boolean;
  command?: string;
}

interface DoctorOptions extends JsonOnlyOptions {
  profile?: string;
  agent?: string;
}

export function registerMigrateConfig(program: Command, runtime: CliRuntime): void {
  program
    .command("migrate-config")
    .description("Generate codebase-intelligence config from supported local analyzer settings")
    .argument("<path>", "Repo root")
    .option("--source <name>", "Source profile label (default: auto)")
    .option("--write", "Write codebase-intelligence.json (default: dry-run)")
    .option("--json", "Output as JSON")
    .action(
      action(runtime, (targetPath: string, options: MigrateConfigOptions) =>
        Effect.sync(() => {
          const result = migrateConfig(targetPath, { source: options.source, write: options.write });
          writeResult(runtime, options.json === true, result, () => formatConfigMigrationText(result));
        }),
      ),
    );
}

export function registerHooks(program: Command, runtime: CliRuntime): void {
  program
    .command("hooks")
    .description("Plan or install local hooks that run the same CI gate")
    .argument("<action>", "install or uninstall")
    .argument(...REPO_ARGUMENT)
    .option("--dry-run", "Plan only (default)")
    .option("--apply", "Write hook changes")
    .option("--command <cmd>", "Hook command")
    .option("--json", "Output as JSON")
    .action(
      action(runtime, (hookAction: string, targetPath: string, options: HooksOptions) =>
        Effect.gen(function* () {
          const requested = HOOK_ACTIONS.find((candidate) => candidate === hookAction);
          if (requested === undefined) {
            return yield* Effect.fail(new UsageError({ message: "hooks action must be install or uninstall" }));
          }
          const result = installHooks(targetPath, {
            dryRun: options.apply !== true,
            uninstall: requested === "uninstall",
            command: options.command,
          });
          writeResult(runtime, options.json === true, result, () => formatHooksText(result));
        }),
      ),
    );
}

export function registerHistory(program: Command, runtime: CliRuntime): void {
  program
    .command("history")
    .description("Read local finding history stored under .codebase-intelligence/")
    .argument(...REPO_ARGUMENT)
    .option("--json", "Output as JSON")
    .action(
      action(runtime, (targetPath: string, options: JsonOnlyOptions) =>
        Effect.sync(() => {
          const result = readFindingHistory(path.resolve(targetPath));
          writeResult(runtime, options.json === true, result, () => formatFindingHistoryText(result));
        }),
      ),
    );
}

export function registerExplain(program: Command, runtime: CliRuntime): void {
  program
    .command("explain")
    .description("Explain a codebase-intelligence rule and how to act on it")
    .argument("<rule>", "Rule id")
    .option("--json", "Output as JSON")
    .action(
      action(runtime, (ruleId: string, options: JsonOnlyOptions) =>
        Effect.sync(() => {
          const result = explainRule(ruleId);
          writeResult(runtime, options.json === true, result, () => formatRuleExplanationText(result));
          if (!result.found) runtime.exitCode = 2;
        }),
      ),
    );
}

export function registerDoctor(program: Command, runtime: CliRuntime): void {
  program
    .command("doctor")
    .description("Read-only setup auditor for local, CI, MCP, and coding-agent workflows")
    .argument(...REPO_ARGUMENT)
    .option("--profile <profile>", "local, ci, agent, or mcp")
    .option("--agent <agent>", "codex, claude, cursor, or generic")
    .option("--json", "Output as JSON")
    .action(
      action(runtime, (targetPath: string, options: DoctorOptions) =>
        Effect.gen(function* () {
          const profile = yield* parseOptionalChoice("--profile", emptyToUndefined(options.profile), DOCTOR_PROFILES);
          const agent = yield* parseOptionalChoice("--agent", emptyToUndefined(options.agent), DOCTOR_AGENTS);
          const result = runDoctor(targetPath, { profile, agent });
          writeResult(runtime, options.json === true, result, () => formatDoctorText(result));
          if (result.status === "fail") runtime.exitCode = 1;
        }),
      ),
    );
}
