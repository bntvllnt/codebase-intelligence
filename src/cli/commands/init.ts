import fs from "fs";
import path from "path";
import type { Command } from "commander";
import * as Effect from "effect/Effect";
import {
  ALL_AGENT_IDS,
  installGitignoreEntry,
  installGlobalSkill,
  installRepoFiles,
  resolveInitPlan,
  type AgentId,
  type InitPlan,
  type InstallResult,
} from "../../install/index.js";
import { getCacheFactsForTarget } from "../../persistence/index-dir.js";
import { OperationFailure, UsageError } from "../failures.js";
import { REPO_ARGUMENT } from "../input.js";
import { writeJson, writeLine } from "../output.js";
import { action, type CliRuntime } from "../runtime.js";

interface InitOptions {
  agents?: string;
  all?: boolean;
  skill?: boolean;
  gitignore?: boolean;
  yes?: boolean;
  json?: boolean;
}

interface InitTargets {
  readonly agents: readonly AgentId[];
  readonly installSkill: boolean;
}

interface InitOutcome {
  readonly repoFiles: readonly InstallResult[];
  readonly gitignore: InstallResult | undefined;
  readonly skill: InstallResult | undefined;
}

function chooseTargets(runtime: CliRuntime, plan: InitPlan): Effect.Effect<InitTargets | undefined> {
  if (plan.mode !== "interactive") return Effect.succeed({ agents: plan.agents, installSkill: plan.installSkill });
  return Effect.promise(() => runtime.prompt(plan.agents, plan.installSkill)).pipe(
    Effect.map((selection) => (selection ? { agents: selection.agents, installSkill: selection.skill } : undefined)),
  );
}

function install(homeDir: () => string, resolved: string, targets: InitTargets, installGitignore: boolean): InitOutcome {
  return {
    repoFiles: installRepoFiles(resolved, { agents: [...targets.agents] }),
    gitignore: installGitignore ? installGitignoreEntry(resolved) : undefined,
    skill: targets.installSkill ? installGlobalSkill(homeDir()) : undefined,
  };
}

function formatInitText(resolved: string, outcome: InitOutcome): string {
  const row = (result: InstallResult): string => `  ${result.action.padEnd(9)} ${result.path}`;
  const lines = ["Codebase Intelligence — agent adoption", "──────────────────────────────────────"];
  if (outcome.repoFiles.length > 0) {
    lines.push(`Repo instruction files (${resolved}):`, ...outcome.repoFiles.map(row));
  }
  if (outcome.skill) lines.push("", "Global skill:", row(outcome.skill));
  if (outcome.gitignore) lines.push("", "Git ignore:", row(outcome.gitignore));
  lines.push(
    "",
    "Done. Selected agents will be told to query codebase-intelligence first.",
    "Re-run anytime — writes are idempotent (managed blocks only).",
  );
  return lines.join("\n");
}

function writeOutcome(runtime: CliRuntime, resolved: string, options: InitOptions, outcome: InitOutcome): void {
  if (!options.json) {
    writeLine(runtime, formatInitText(resolved, outcome));
    return;
  }
  const gitignoreChanged = outcome.gitignore?.action === "created" || outcome.gitignore?.action === "updated";
  writeJson(runtime, {
    repoFiles: outcome.repoFiles,
    gitignore: outcome.gitignore ?? null,
    skill: outcome.skill ?? null,
    cache: getCacheFactsForTarget(resolved, gitignoreChanged),
  });
}

function initCommand(
  runtime: CliRuntime,
  targetPath: string,
  options: InitOptions,
): Effect.Effect<void, OperationFailure | UsageError> {
  return Effect.gen(function* () {
    const resolved = path.resolve(targetPath);
    if (!fs.existsSync(resolved)) {
      return yield* Effect.fail(new OperationFailure({ message: `Path does not exist: ${targetPath}`, suggestions: [] }));
    }
    const plan = resolveInitPlan(options, runtime.isInteractive());
    if (plan.invalidAgents.length > 0) {
      const message = `Unknown agents: ${plan.invalidAgents.join(", ")}. Available: ${ALL_AGENT_IDS.join(", ")}`;
      return yield* Effect.fail(new UsageError({ message }));
    }
    const targets = yield* chooseTargets(runtime, plan);
    if (targets === undefined) {
      writeLine(runtime, "Cancelled — nothing written.");
      return;
    }
    if (targets.agents.length === 0 && !targets.installSkill && !plan.installGitignore) {
      writeLine(runtime, "Nothing selected — nothing to do.");
      return;
    }
    writeOutcome(runtime, resolved, options, install(runtime.homeDir, resolved, targets, plan.installGitignore));
  });
}

export function registerInit(program: Command, runtime: CliRuntime): void {
  program
    .command("init")
    .description("Set up AI agents to use codebase-intelligence: write per-agent instruction files (+ optional skill)")
    .argument(...REPO_ARGUMENT)
    .option("--agents <list>", `Comma-separated agents, non-interactive. Available: ${ALL_AGENT_IDS.join(", ")}`)
    .option("--all", "Target every agent (non-interactive)")
    .option("--skill", "Also install the global Claude skill (opt-in)")
    .option("--gitignore", "Add .codebase-intelligence/ to .gitignore")
    .option("-y, --yes", "Accept defaults without prompting")
    .option("--json", "Output as JSON (implies non-interactive)")
    .action(action(runtime, (targetPath: string, options: InitOptions) => initCommand(runtime, targetPath, options)));
}
