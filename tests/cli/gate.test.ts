import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { registerCheck, registerCi } from "../../src/cli/commands/gate.js";
import { registerHistory } from "../../src/cli/commands/setup.js";
import { cliRunner, createFixtureRepo, parseJsonObject, withoutProgress, type FixtureRepo } from "./harness.js";

const runCommand = cliRunner([registerCheck, registerCi, registerHistory]);

let repo: FixtureRepo;
let passingConfig: string;

beforeAll(() => {
  repo = createFixtureRepo();
  passingConfig = path.join(repo.root, "all-rules-off.json");
  fs.writeFileSync(
    passingConfig,
    JSON.stringify({ rules: { "no-dead-exports": "off", "no-circular-deps": "off" } }),
  );
});

afterAll(() => {
  repo.cleanup();
});

describe("check", () => {
  it("prints the text report and exits 0 when there are only warnings", async () => {
    const run = await runCommand(["check", repo.src]);
    expect(run.exitCode).toBe(0);
    expect(run.stdout).toContain("Unused export: withAuth  (no-dead-exports)");
  });

  it("--json prints the verdict object", async () => {
    const run = await runCommand(["check", repo.src, "--json"]);
    expect(run.exitCode).toBe(0);
    expect(parseJsonObject(run.stdout)).toMatchObject({ verdict: "warn", summary: { error: 0 } });
  });

  it("--json wins over --format", async () => {
    const run = await runCommand(["check", repo.src, "--json", "--format", "sarif"]);
    expect(parseJsonObject(run.stdout)).toHaveProperty("verdict");
  });

  it("--format sarif prints a SARIF document", async () => {
    const run = await runCommand(["check", repo.src, "--format", "sarif"]);
    expect(parseJsonObject(run.stdout)).toMatchObject({ version: "2.1.0" });
  });

  it("--format compact prints one line per finding", async () => {
    const run = await runCommand(["check", repo.src, "--format", "compact"]);
    expect(run.stdout).toMatch(/^\d+ error\(s\), \d+ warning\(s\) — WARN\nWARN api\/middleware\.ts:1 no-dead-exports/);
  });

  it("--summary prints only the summary line", async () => {
    const run = await runCommand(["check", repo.src, "--summary"]);
    expect(run.stdout).toMatch(/^\d+ error\(s\), \d+ warning\(s\) — WARN\n$/);
  });

  it("--fail-on warn turns warnings into exit 1", async () => {
    const run = await runCommand(["check", repo.src, "--fail-on", "warn"]);
    expect(run.exitCode).toBe(1);
    expect(run.stdout).toContain("no-dead-exports");
  });

  it("--fail-on never keeps exit 0", async () => {
    const run = await runCommand(["check", repo.src, "--fail-on", "never"]);
    expect(run.exitCode).toBe(0);
  });

  it("--gate all and --production still produce a report", async () => {
    const run = await runCommand(["check", repo.src, "--gate", "all", "--production", "--format", "compact"]);
    expect(run.exitCode).toBe(0);
    expect(run.stdout).toContain("no-dead-exports");
  });

  it("--changed-since filters findings to changed lines", async () => {
    const run = await runCommand(["check", repo.src, "--changed-since", "HEAD", "--format", "compact"]);
    expect(run.exitCode).toBe(0);
    expect(run.stdout).toMatch(/^0 error\(s\), 0 warning\(s\)/);
  });

  it("--diff-file filters findings to the lines in the diff", async () => {
    const diffFile = path.join(repo.root, "empty.diff");
    fs.writeFileSync(diffFile, "");
    const run = await runCommand(["check", repo.src, "--diff-file", diffFile, "--format", "compact"]);
    expect(run.exitCode).toBe(0);
    expect(run.stdout).toMatch(/^0 error\(s\), 0 warning\(s\)/);
  });

  it("--quiet prints nothing when the check passes", async () => {
    const run = await runCommand(["check", repo.src, "--quiet", "--config", passingConfig]);
    expect(run.exitCode).toBe(0);
    expect(run.stdout).toBe("");
  });

  it("--quiet still prints findings when the check does not pass", async () => {
    const run = await runCommand(["check", repo.src, "--quiet"]);
    expect(run.stdout).toContain("no-dead-exports");
  });

  it("--summary on a passing check prints the pass line", async () => {
    const run = await runCommand(["check", repo.src, "--summary", "--config", passingConfig]);
    expect(run.exitCode).toBe(0);
    expect(run.stdout).toMatch(/^0 error\(s\), 0 warning\(s\) — PASS\n$/);
  });

  it.each([
    { name: "--format", args: ["--format", "bogus"], message: "Error: --format must be one of: text, json, sarif" },
    { name: "--fail-on", args: ["--fail-on", "bogus"], message: "Error: --fail-on must be one of: error, warn, never" },
    { name: "--gate", args: ["--gate", "bogus"], message: "Error: --gate must be one of: all, new-only" },
  ])("rejects an invalid $name with exit 2 before parsing the codebase", async ({ args, message }) => {
    const run = await runCommand(["check", repo.src, ...args]);
    expect(run.exitCode).toBe(2);
    expect(run.stderr).toContain(message);
    expect(run.stderr).not.toContain("Parsing");
    expect(run.stdout).toBe("");
  });

  it("reports a missing config file as 'Config error:' with exit 2", async () => {
    const run = await runCommand(["check", repo.src, "--config", "/nonexistent/cfg.json"]);
    expect(run.exitCode).toBe(2);
    expect(withoutProgress(run.stderr)).toContain("Config error: Config file not found");
    expect(run.stdout).toBe("");
  });

  it("reports a missing target path with exit 1", async () => {
    const run = await runCommand(["check", "/nonexistent/path"]);
    expect(run.exitCode).toBe(1);
    expect(run.stderr).toBe("Error: Path does not exist: /nonexistent/path\n");
  });
});

describe("ci", () => {
  it("prints the compact report by default", async () => {
    const run = await runCommand(["ci", repo.src]);
    expect(run.exitCode).toBe(0);
    expect(run.stdout).toMatch(/^CI PASS: \d+ error\(s\), \d+ warning\(s\) — WARN; health [\d.]+\/\d+\./);
  });

  it("--json prints the CI result object", async () => {
    const run = await runCommand(["ci", repo.src, "--json"]);
    expect(run.exitCode).toBe(0);
    expect(parseJsonObject(run.stdout)).toMatchObject({ verdict: "pass", exitCode: 0, newOnly: true, base: "origin/main" });
  });

  it("--comment markdown prints the GitHub PR comment", async () => {
    const run = await runCommand(["ci", repo.src, "--comment", "markdown"]);
    expect(run.stdout).toContain("## Codebase Intelligence CI\n**Verdict:** PASS");
  });

  it("--all gates every finding and --format markdown --summary prints the table", async () => {
    const run = await runCommand(["ci", repo.src, "--format", "markdown", "--all", "--summary", "--base", "HEAD"]);
    expect(run.exitCode).toBe(0);
    expect(run.stdout).toContain("**Mode:** all findings");
    expect(run.stdout).toContain("**Base:** `HEAD`");
  });

  it("--output writes the report to a file and keeps stdout empty", async () => {
    const run = await runCommand(["ci", repo.src, "--format", "json", "--output", "ci-out.json"]);
    expect(run.exitCode).toBe(0);
    expect(run.stdout).toBe("");
    const written = parseJsonObject(fs.readFileSync(path.join(repo.src, "ci-out.json"), "utf-8"));
    expect(written).toMatchObject({ verdict: "pass" });
  });

  it("--output into a missing directory is an analyzer failure with exit 3", async () => {
    const run = await runCommand(["ci", repo.src, "--output", "no-such-dir/out.txt"]);
    expect(run.exitCode).toBe(3);
    expect(run.stderr).toMatch(/Analyzer error: ENOENT/);
    expect(run.stdout).toBe("");
  });

  it("--min-score above the health score exits 1", async () => {
    const run = await runCommand(["ci", repo.src, "--min-score", "99", "--json"]);
    expect(run.exitCode).toBe(1);
    expect(parseJsonObject(run.stdout)).toMatchObject({ verdict: "fail", exitCode: 1 });
  });

  it("--fail-on warn --all turns warnings into exit 1", async () => {
    const run = await runCommand(["ci", repo.src, "--fail-on", "warn", "--all", "--json"]);
    expect(run.exitCode).toBe(1);
  });

  it("--max-new, --production and --changed-workspaces are accepted", async () => {
    const run = await runCommand(["ci", repo.src, "--max-new", "100", "--production", "--changed-workspaces", "--json"]);
    expect(run.exitCode).toBe(0);
    expect(parseJsonObject(run.stdout)).toHaveProperty("check");
  });

  it("--history records a finding history entry that `history` reads back", async () => {
    const before = await runCommand(["history", repo.src, "--json"]);
    expect(parseJsonObject(before.stdout)).toMatchObject({ entries: [] });
    const ci = await runCommand(["ci", repo.src, "--history", "--json"]);
    expect(ci.exitCode).toBe(0);
    const after = await runCommand(["history", repo.src, "--json"]);
    const entries = parseJsonObject(after.stdout)["entries"];
    expect(Array.isArray(entries) && entries.length).toBe(1);
  });

  it("--diff-file that cannot be read falls back to the full check", async () => {
    const run = await runCommand(["ci", repo.src, "--diff-file", "/nonexistent.diff", "--json"]);
    expect(run.exitCode).toBe(0);
    const check = parseJsonObject(run.stdout)["check"];
    expect(check).toMatchObject({ verdict: "warn", summary: { warn: expect.any(Number) } });
  });

  it("rejects an unsupported --format with exit 2", async () => {
    const run = await runCommand(["ci", repo.src, "--format", "bogus"]);
    expect(run.exitCode).toBe(2);
    expect(run.stderr).toBe("Error: unsupported --format\n");
  });

  it("rejects an invalid --fail-on with exit 2 before parsing the codebase", async () => {
    const run = await runCommand(["ci", repo.src, "--fail-on", "bogus"]);
    expect(run.exitCode).toBe(2);
    expect(run.stderr).toBe("Error: --fail-on must be one of: error, warn, never\n");
  });

  it("reports a missing config file as 'Config error:' with exit 2", async () => {
    const run = await runCommand(["ci", repo.src, "--config", "/nonexistent/cfg.json"]);
    expect(run.exitCode).toBe(2);
    expect(withoutProgress(run.stderr)).toContain("Config error: Config file not found");
  });
});
