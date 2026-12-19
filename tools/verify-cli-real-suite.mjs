/**
 * The verification suite: which CLI commands run against each target and what each must prove.
 * A step is `{ name, run(cli) }`; `run` returns the detail text for its PASS line or throws.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  arrayAt,
  checkChanges,
  checkCheckResult,
  checkCommandPayload,
  checkDependents,
  checkDuplicates,
  checkErrorMessage,
  checkFile,
  checkHotspots,
  checkImpact,
  checkInit,
  checkOverview,
  checkRename,
  checkSearch,
  checkSymbol,
  firstExportName,
  hotspotFile,
} from "./verify-cli-real-checks.mjs";
import { trackedTypeScriptCount } from "./verify-cli-real-targets.mjs";

const SHAPE_COMMANDS = [
  "modules",
  "forces",
  "dead-exports",
  "opportunities",
  "groups",
  "processes",
  "map",
  "drift",
  "health",
  "highways",
  "clusters",
];

const REJECTED_INVOCATIONS = [
  ["invalid hotspot metric exits 2", ["hotspots", ".", "--metric", "nope", "--json"], "metric: Invalid enum value", "missing metric error"],
  ["invalid changes scope exits 2", ["changes", ".", "--scope", "nope", "--json"], "scope: Invalid enum value", "missing scope error"],
  ["invalid check gate exits 2", ["check", ".", "--gate", "future-only", "--json"], "--gate must be one of", "missing gate error"],
];

/**
 * Fill in a target's `file` and `symbol` from its top tension hotspot when they are not configured.
 * Throws when no hotspot exports a named symbol.
 */
export function discoverFileAndSymbol(target, cli) {
  if (target.file && target.symbol) return target;
  const hotspots = cli.json(["hotspots", target.path, "--metric", "tension", "--limit", "12"]);
  for (const item of arrayAt(hotspots, ["hotspots", "files", "results"])) {
    const file = hotspotFile(item);
    if (typeof file !== "string") continue;
    const symbol = firstExportName(cli.json(["file", target.path, file]));
    if (symbol !== undefined) return { ...target, file, symbol };
  }
  throw new Error(`Could not discover exported symbol for ${target.name}`);
}

/** The CLI must report the version in package.json. */
export function versionStep(expectedVersion) {
  return {
    name: "version",
    run(cli) {
      const version = cli.run(["--version"]).stdout.trim();
      if (version !== expectedVersion) throw new Error(`expected version ${expectedVersion}, got ${version}`);
      return version;
    },
  };
}

function commandArgs(command, target) {
  if (command === "highways") return [command, target.path, "--operation", "get", "--min-routes", "3"];
  if (command === "map") return [command, target.path, "--focus", target.symbol, "--context-budget", "600"];
  if (command === "health") return [command, target.path, "--min-score", "0"];
  return [command, target.path];
}

/** The per-target steps, in run order. `target` must have `file` and `symbol` set. */
export function targetSteps(target) {
  const step = (label, run) => ({ name: `${target.name}: ${label}`, run });
  return [
    step("overview", (cli) => checkOverview(cli.json(["overview", target.path]), target, trackedTypeScriptCount(target.path))),
    step("hotspots", (cli) => checkHotspots(cli.json(["hotspots", target.path, "--metric", "tension", "--limit", "8"]))),
    step("file", (cli) => checkFile(cli.json(["file", target.path, target.file]), target)),
    step("search", (cli) => checkSearch(cli.json(["search", target.path, "auth"]))),
    step("changes", (cli) => checkChanges(cli.json(["changes", target.path]))),
    step("dependents", (cli) => checkDependents(cli.json(["dependents", target.path, target.file]))),
    ...SHAPE_COMMANDS.map((command) =>
      step(command, (cli) => checkCommandPayload(command, cli.json(commandArgs(command, target)))),
    ),
    step("duplicates", (cli) => checkDuplicates(cli.json(["duplicates", target.path, "--mode", "weak", "--min-tokens", "30"]))),
    step("check", (cli) => {
      const output = cli.run(["check", target.path, "--format", "json"], [0, 1]);
      return checkCheckResult(JSON.parse(output.stdout), output.status);
    }),
    step("symbol", (cli) => checkSymbol(cli.json(["symbol", target.path, target.symbol]), target)),
    step("impact", (cli) => checkImpact(cli.json(["impact", target.path, target.symbol]), target)),
    step("rename", (cli) => checkRename(cli.json(["rename", target.path, target.symbol, `${target.symbol}Renamed`]), target)),
  ];
}

/** `init --yes` in a scratch directory must write the agent files; the directory is always removed. */
export const initStep = {
  name: "init: temp repo",
  run(cli) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cbi-init-matrix-"));
    try {
      const result = cli.json(["init", dir, "--yes"]);
      const hasAgentFiles = fs.existsSync(path.join(dir, "AGENTS.md")) && fs.existsSync(path.join(dir, "CLAUDE.md"));
      return checkInit(hasAgentFiles, result);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  },
};

/** Invalid flag values must exit 2 with an explanation on stderr. */
export const rejectedInvocationSteps = REJECTED_INVOCATIONS.map(([name, args, expected, missingMessage]) => ({
  name,
  run: (cli) => checkErrorMessage(cli.run(args, [2]), expected, missingMessage),
}));

/**
 * Run the whole suite: version, every target's steps, then init and the rejected invocations.
 * A target without a configured file and symbol is resolved first; failing to resolve one throws.
 * @param {{ cli: object, reporter: object, targets: readonly object[], expectedVersion: string }} options
 */
export function runSuite({ cli, reporter, targets, expectedVersion }) {
  const runSteps = (steps) => {
    for (const step of steps) reporter.record(step.name, () => step.run(cli));
  };

  runSteps([versionStep(expectedVersion)]);
  for (const inputTarget of targets) {
    runSteps(targetSteps(discoverFileAndSymbol(inputTarget, cli)));
  }
  runSteps([initStep, ...rejectedInvocationSteps]);
}
