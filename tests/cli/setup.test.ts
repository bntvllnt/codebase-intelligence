import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { registerDoctor, registerExplain, registerHistory, registerHooks, registerMigrateConfig } from "../../src/cli/commands/setup.js";
import { cliRunner, createFixtureRepo, parseJsonObject, type FixtureRepo } from "./harness.js";

const runCommand = cliRunner([registerMigrateConfig, registerHooks, registerHistory, registerExplain, registerDoctor]);

let repo: FixtureRepo;
const scratchDirs: string[] = [];

function scratchDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cbi-cli-setup-"));
  scratchDirs.push(dir);
  return dir;
}

beforeAll(() => {
  repo = createFixtureRepo();
});

afterAll(() => {
  repo.cleanup();
  for (const dir of scratchDirs) fs.rmSync(dir, { recursive: true, force: true });
});

describe("migrate-config", () => {
  it("plans the config as a dry run by default and writes nothing", async () => {
    const run = await runCommand(["migrate-config", repo.root]);
    expect(run.exitCode).toBe(0);
    expect(run.stdout).toContain(`Dry-run config migration to ${path.join(repo.root, "codebase-intelligence.json")}`);
    expect(run.stdout).toContain("dryRun=true");
    expect(fs.existsSync(path.join(repo.root, "codebase-intelligence.json"))).toBe(false);
  });

  it("--json prints the migration result", async () => {
    const run = await runCommand(["migrate-config", repo.root, "--source", "eslint", "--json"]);
    expect(run.exitCode).toBe(0);
    expect(parseJsonObject(run.stdout)).toMatchObject({ source: "eslint", dryRun: true, changed: false });
  });

  it("--write creates the config file and a second run reports that it exists", async () => {
    const dir = scratchDir();
    const first = await runCommand(["migrate-config", dir, "--write"]);
    expect(first.exitCode).toBe(0);
    expect(first.stdout).toContain(`Wrote ${path.join(dir, "codebase-intelligence.json")}`);
    expect(fs.existsSync(path.join(dir, "codebase-intelligence.json"))).toBe(true);

    const second = await runCommand(["migrate-config", dir, "--json"]);
    expect(parseJsonObject(second.stdout)["warnings"]).toEqual([
      "codebase-intelligence.json already exists; dry-run output leaves it unchanged.",
    ]);
  });

  it("reports an unexpected filesystem error as Fatal with exit 1", async () => {
    const dir = scratchDir();
    fs.mkdirSync(path.join(dir, "codebase-intelligence.json"));
    const run = await runCommand(["migrate-config", dir, "--write"]);
    expect(run.exitCode).toBe(1);
    expect(run.stderr).toMatch(/^Fatal: Error: EISDIR/);
    expect(run.stdout).toBe("");
  });
});

describe("hooks", () => {
  const hookPath = (): string => path.join(repo.root, ".git", "hooks", "pre-commit");

  it("plans an install by default and writes nothing", async () => {
    const run = await runCommand(["hooks", "install", repo.root]);
    expect(run.exitCode).toBe(0);
    expect(run.stdout).toContain(`Would install pre-commit hook at ${hookPath()}`);
    expect(run.stdout).toContain("command=codebase-intelligence ci . --base origin/main --new-only --summary");
    expect(fs.existsSync(hookPath())).toBe(false);
  });

  it("--json prints the plan", async () => {
    const run = await runCommand(["hooks", "install", repo.root, "--json"]);
    expect(parseJsonObject(run.stdout)).toMatchObject({ action: "planned", dryRun: true });
  });

  it("--apply installs an executable hook that runs the given command", async () => {
    const run = await runCommand(["hooks", "install", repo.root, "--apply", "--command", "echo gate"]);
    expect(run.exitCode).toBe(0);
    expect(run.stdout).toContain(`Installed pre-commit hook at ${hookPath()}`);
    expect(fs.readFileSync(hookPath(), "utf-8")).toContain("echo gate");
    expect(fs.statSync(hookPath()).mode & 0o111).not.toBe(0);
  });

  it("uninstall plans the removal without --apply and removes the hook with it", async () => {
    const plan = await runCommand(["hooks", "uninstall", repo.root]);
    expect(plan.stdout).toContain(`Would remove ${hookPath()}`);
    expect(fs.existsSync(hookPath())).toBe(true);

    const apply = await runCommand(["hooks", "uninstall", repo.root, "--apply"]);
    expect(apply.stdout).toContain(`Removed ${hookPath()}`);
    expect(fs.existsSync(hookPath())).toBe(false);
  });

  it("rejects an unknown action with exit 2", async () => {
    const run = await runCommand(["hooks", "bogus", repo.root]);
    expect(run.exitCode).toBe(2);
    expect(run.stderr).toBe("Error: hooks action must be install or uninstall\n");
    expect(run.stdout).toBe("");
  });
});

describe("history", () => {
  it("says so when nothing was recorded", async () => {
    const run = await runCommand(["history", repo.src]);
    expect(run.exitCode).toBe(0);
    expect(run.stdout).toContain("No local finding history yet.");
    expect(run.stdout).toContain(`path=${path.join(repo.src, ".codebase-intelligence", "history.json")}`);
  });

  it("--json prints the entries", async () => {
    const run = await runCommand(["history", repo.src, "--json"]);
    expect(parseJsonObject(run.stdout)).toHaveProperty("entries");
  });
});

describe("explain", () => {
  it("explains a known rule", async () => {
    const run = await runCommand(["explain", "no-dead-exports"]);
    expect(run.exitCode).toBe(0);
    expect(run.stdout).toContain("no-dead-exports");
  });

  it("--json marks a known rule as found", async () => {
    const run = await runCommand(["explain", "no-dead-exports", "--json"]);
    expect(run.exitCode).toBe(0);
    expect(parseJsonObject(run.stdout)).toMatchObject({ ruleId: "no-dead-exports", found: true });
  });

  it("exits 2 for an unknown rule and still prints the explanation on stdout", async () => {
    const run = await runCommand(["explain", "nope-rule"]);
    expect(run.exitCode).toBe(2);
    expect(run.stdout).toContain("Unknown rule: nope-rule");
    expect(run.stderr).toBe("");
  });

  it("--json exits 2 for an unknown rule", async () => {
    const run = await runCommand(["explain", "nope-rule", "--json"]);
    expect(run.exitCode).toBe(2);
    expect(parseJsonObject(run.stdout)).toMatchObject({ ruleId: "nope-rule", found: false });
  });
});

describe("doctor", () => {
  it("audits the repo and exits 0 when nothing fails", async () => {
    const run = await runCommand(["doctor", repo.root]);
    expect(run.exitCode).toBe(0);
    expect(run.stdout).toMatch(/^Codebase Intelligence Doctor — (PASS|WARN)/);
  });

  it("--profile and --agent narrow the audit and --json prints it", async () => {
    const run = await runCommand(["doctor", repo.root, "--profile", "ci", "--agent", "claude", "--json"]);
    expect(run.exitCode).toBe(0);
    expect(parseJsonObject(run.stdout)).toHaveProperty("status");
  });

  it("treats empty --profile and --agent as not provided", async () => {
    const run = await runCommand(["doctor", repo.root, "--profile", "", "--agent", ""]);
    expect(run.exitCode).toBe(0);
  });

  it("exits 1 when a check fails", async () => {
    const dir = scratchDir();
    fs.writeFileSync(path.join(dir, "a.ts"), "export const a = 1;\n");
    fs.writeFileSync(path.join(dir, "codebase-intelligence.json"), JSON.stringify({ rules: 5 }));
    const run = await runCommand(["doctor", dir]);
    expect(run.exitCode).toBe(1);
    expect(run.stdout).toContain("Codebase Intelligence Doctor — FAIL");
    expect(run.stdout).toContain("Config schema");
  });

  it.each([
    { flag: "--profile", message: "Error: --profile must be one of: local, ci, agent, mcp\n" },
    { flag: "--agent", message: "Error: --agent must be one of: codex, claude, cursor, generic\n" },
  ])("rejects an invalid $flag with exit 2", async ({ flag, message }) => {
    const run = await runCommand(["doctor", repo.root, flag, "bogus"]);
    expect(run.exitCode).toBe(2);
    expect(run.stderr).toBe(message);
    expect(run.stdout).toBe("");
  });
});
