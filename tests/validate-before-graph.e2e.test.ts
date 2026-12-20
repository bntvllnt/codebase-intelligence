import { createHash } from "node:crypto";
import fs from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  ciJson,
  cleanupGateProjects,
  ensureBuilt,
  makeUnusedDependencyProject,
  runCli,
  UNUSED_DEPENDENCY_RULES,
  writeConfig,
  writeRaw,
} from "./helpers/gate-project.js";

/**
 * `ci` and `check` read the config (and for `ci` the selected baseline) before they load the graph,
 * so a usage error leaves the project exactly as it was: no index, no report and no history. The
 * existing-index cases run with `--force`, which is the flag that would otherwise rewrite the index.
 */
const INDEX_DIR = ".codebase-intelligence";

type Command = "ci" | "check";

interface InvalidInput {
  label: string;
  /** Config keys written to the discovered config. Left valid by the cases that fail through a flag. */
  config?: Record<string, unknown>;
  /** Extra command-line arguments. May write files the arguments name. */
  args?: (dir: string) => string[];
  message: RegExp;
  /** `check` has no baseline, so only the config cases apply to it. */
  commands: readonly Command[];
}

const BOTH: readonly Command[] = ["ci", "check"];
const CI_ONLY: readonly Command[] = ["ci"];

const INVALID_INPUTS: readonly InvalidInput[] = [
  {
    label: "an out-of-range thresholds.health.minScore in the config",
    config: { thresholds: { health: { minScore: 150 } } },
    message: /thresholds\.health\.minScore/,
    commands: BOTH,
  },
  {
    label: "a negative ci.tolerance in the config",
    config: { ci: { failOn: "warn", tolerance: -1 } },
    message: /ci\.tolerance/,
    commands: BOTH,
  },
  {
    label: "a missing --config file",
    args: (dir) => ["--config", join(dir, "no-such-config.json")],
    message: /Config file not found/,
    commands: BOTH,
  },
  {
    label: "a missing --baseline file",
    args: () => ["--baseline", "missing-baseline.json"],
    message: /--baseline: baseline file not found/,
    commands: CI_ONLY,
  },
  {
    label: "a malformed --baseline file",
    args: (dir) => {
      writeRaw(dir, "bad-baseline.json", JSON.stringify({ fingerprints: ["real-looking-id", 123] }));
      return ["--baseline", "bad-baseline.json"];
    },
    message: /--baseline: baseline file has an invalid entry at fingerprints\[1\]/,
    commands: CI_ONLY,
  },
  {
    label: "an unreadable --baseline file",
    args: (dir) => {
      writeRaw(dir, "locked-baseline.json", JSON.stringify({ fingerprints: [] }));
      const file = join(dir, "locked-baseline.json");
      fs.chmodSync(file, 0o000);
      // A user who can still read a mode-000 file (root) cannot build this case: fail loudly rather than skip.
      expect(() => fs.readFileSync(file), "this case needs a user that mode 000 locks out (not root)").toThrow();
      return ["--baseline", "locked-baseline.json"];
    },
    message: /--baseline: baseline file is not readable: locked-baseline\.json/,
    commands: CI_ONLY,
  },
  {
    label: "a missing baseline file named by the config",
    config: { baseline: "missing-baseline.json" },
    message: /baseline \(config\): baseline file not found/,
    commands: CI_ONLY,
  },
  {
    label: "a malformed baseline file named by the config",
    config: { baseline: "bad-baseline.json" },
    args: (dir) => {
      writeRaw(dir, "bad-baseline.json", JSON.stringify({ fingerprints: ["real-looking-id", 123] }));
      return [];
    },
    message: /baseline \(config\): baseline file has an invalid entry at fingerprints\[1\]/,
    commands: CI_ONLY,
  },
];

const CASES = INVALID_INPUTS.flatMap((input) => input.commands.map((command) => ({ ...input, command })));

function commandLine(command: Command, dir: string, extra: readonly string[]): string[] {
  return command === "ci"
    ? ["ci", dir, "--history", "--output", "report.json", "--all", "--force", "--json", ...extra]
    : ["check", dir, "--force", "--format", "json", ...extra];
}

/** The warm-up that creates an index, without the arguments that name a report or history. */
function warmUpLine(command: Command, dir: string): string[] {
  return command === "ci" ? ["ci", dir, "--all", "--force", "--json"] : ["check", dir, "--force", "--format", "json"];
}

interface FileState {
  sha256: string;
  mtimeMs: number;
}

/** Every file under the index directory with its content hash and modification time, or undefined when there is no directory. */
function snapshot(dir: string): Record<string, FileState> | undefined {
  const root = join(dir, INDEX_DIR);
  if (!fs.existsSync(root)) return undefined;
  const files: Record<string, FileState> = {};
  const walk = (current: string): void => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else {
        files[full.slice(root.length + 1)] = {
          sha256: createHash("sha256").update(fs.readFileSync(full)).digest("hex"),
          mtimeMs: fs.statSync(full).mtimeMs,
        };
      }
    }
  };
  walk(root);
  return files;
}

function writeProjectConfig(dir: string, config: Record<string, unknown> | undefined): void {
  writeConfig(dir, "codebase-intelligence.json", { rules: UNUSED_DEPENDENCY_RULES, ci: { failOn: "warn" }, ...config });
}

beforeAll(() => {
  ensureBuilt();
}, 120_000);

afterAll(() => {
  cleanupGateProjects();
});

describe("an invalid config or baseline stops ci and check before anything is written", () => {
  it.each(CASES)("$label: $command on a fresh directory creates nothing", async ({ command, config, args, message }) => {
    const dir = makeUnusedDependencyProject();
    writeProjectConfig(dir, config);
    const extra = args?.(dir) ?? [];

    const result = await runCli(commandLine(command, dir, extra));

    expect(result.status).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toMatch(message);
    expect(fs.existsSync(join(dir, INDEX_DIR))).toBe(false);
    expect(fs.existsSync(join(dir, "report.json"))).toBe(false);
  }, 60_000);

  it.each(CASES)("$label: $command with --force leaves an existing index byte for byte and in time", async ({ command, config, args, message }) => {
    const dir = makeUnusedDependencyProject();
    const warm = await runCli(warmUpLine(command, dir));
    expect(warm.status).toBe(1);
    const before = snapshot(dir);
    expect(before).toBeDefined();
    expect(Object.keys(before ?? {}).sort()).toEqual(expect.arrayContaining(["graph.json", "meta.json"]));
    await new Promise<void>((resolve) => setTimeout(resolve, 50));

    writeProjectConfig(dir, config);
    const extra = args?.(dir) ?? [];
    const result = await runCli(commandLine(command, dir, extra));

    expect(result.status).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toMatch(message);
    expect(snapshot(dir)).toEqual(before);
    expect(fs.existsSync(join(dir, "report.json"))).toBe(false);
    expect(fs.existsSync(join(dir, INDEX_DIR, "history.json"))).toBe(false);
  }, 60_000);
});

describe("valid input still runs the whole pipeline, with the same precedence", () => {
  it("applies a baseline from --baseline, then writes the index, report and history", async () => {
    const dir = makeUnusedDependencyProject();
    const { ci: first } = await ciJson(dir, ["--all"]);
    const fingerprint = first.check.findings[0]?.fingerprint ?? "";
    expect(fingerprint).not.toBe("");
    writeRaw(dir, "baseline.json", JSON.stringify({ fingerprints: [fingerprint] }));
    fs.rmSync(join(dir, INDEX_DIR), { recursive: true, force: true });

    const result = await runCli(commandLine("ci", dir, ["--baseline", "baseline.json"]));

    expect(result.status).toBe(0);
    expect(result.stdout).toBe("");
    const report: unknown = JSON.parse(fs.readFileSync(join(dir, "report.json"), "utf-8"));
    expect(report).toMatchObject({ verdict: "pass", baseline: { path: "baseline.json", source: "flag", ignoredFindings: 1 } });
    expect(snapshot(dir)).toMatchObject({ "graph.json": expect.anything(), "meta.json": expect.anything(), "history.json": expect.anything() });
  }, 60_000);

  it("applies a baseline named by the config and reports its source", async () => {
    const dir = makeUnusedDependencyProject();
    const { ci: first } = await ciJson(dir, ["--all"]);
    writeRaw(dir, "baseline.json", JSON.stringify({ fingerprints: [first.check.findings[0]?.fingerprint ?? ""] }));
    writeProjectConfig(dir, { baseline: "baseline.json" });

    const { status, ci } = await ciJson(dir, ["--all"]);

    expect(status).toBe(0);
    expect(ci.baseline).toEqual({ path: "baseline.json", source: "config:baseline", ignoredFindings: 1 });
  }, 60_000);

  it("lets a valid --baseline win without ever reading a broken baseline named by the config", async () => {
    const dir = makeUnusedDependencyProject();
    const { ci: first } = await ciJson(dir, ["--all"]);
    writeRaw(dir, "baseline.json", JSON.stringify({ fingerprints: [first.check.findings[0]?.fingerprint ?? ""] }));
    writeProjectConfig(dir, { baseline: "missing-baseline.json" });

    const { status, ci } = await ciJson(dir, ["--all", "--baseline", "baseline.json"]);

    expect(status).toBe(0);
    expect(ci.baseline.source).toBe("flag");
  }, 60_000);

  it("keeps a command-line flag ahead of the config it was validated with", async () => {
    const dir = makeUnusedDependencyProject();
    writeProjectConfig(dir, { ci: { failOn: "warn", minScore: 99 } });

    const fromConfig = await ciJson(dir, ["--all", "--fail-on", "never"]);
    expect(fromConfig.status).toBe(1);
    expect(fromConfig.ci.health.minScoreSource).toBe("config:ci.minScore");

    const fromFlags = await ciJson(dir, ["--all", "--fail-on", "never", "--min-score", "0"]);
    expect(fromFlags.status).toBe(0);
    expect(fromFlags.ci.check.verdict).toBe("warn");
    expect(fromFlags.ci.health.minScoreSource).toBe("flag");
  }, 60_000);

  it("lets check use --fail-on over the config's ci.failOn", async () => {
    const dir = makeUnusedDependencyProject();

    const strict = await runCli(["check", dir, "--force", "--format", "json"]);
    expect(strict.status).toBe(1);

    const relaxed = await runCli(["check", dir, "--force", "--format", "json", "--fail-on", "never"]);
    expect(relaxed.status).toBe(0);
  }, 60_000);
});
