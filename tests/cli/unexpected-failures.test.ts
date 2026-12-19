import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { GraphLoadError } from "../../src/graph-loader/index.js";
import { runCli } from "../../src/cli/program.js";
import { CLI_COMMANDS } from "../../src/cli/commands/index.js";
import { captureEnvironment, cliRunner, createFixtureRepo, type FixtureRepo } from "./harness.js";

const runCommand = cliRunner(CLI_COMMANDS);

const repos: FixtureRepo[] = [];

/** A repo whose index directory path is taken by a regular file, so the index cannot be written. */
function repoWithBlockedIndex(): FixtureRepo {
  const repo = createFixtureRepo();
  repos.push(repo);
  fs.writeFileSync(path.join(repo.src, ".codebase-intelligence"), "not a directory");
  return repo;
}

afterEach(() => {
  for (const repo of repos.splice(0)) repo.cleanup();
});

describe("a failure the CLI does not recognize", () => {
  it("is reported as Fatal with exit 1 by a query command", async () => {
    const repo = repoWithBlockedIndex();
    const run = await runCommand(["overview", repo.src]);
    expect(run.exitCode).toBe(1);
    expect(run.stderr).toContain("Fatal: Error: EEXIST");
    expect(run.stdout).toBe("");
  });

  it("is reported as Fatal with exit 1 by check", async () => {
    const repo = repoWithBlockedIndex();
    const run = await runCommand(["check", repo.src]);
    expect(run.exitCode).toBe(1);
    expect(run.stderr).toContain("Fatal: Error: EEXIST");
    expect(run.stdout).toBe("");
  });

  it("is an analyzer failure with exit 3 for ci", async () => {
    const repo = repoWithBlockedIndex();
    const run = await runCommand(["ci", repo.src]);
    expect(run.exitCode).toBe(3);
    expect(run.stderr).toContain("Analyzer error: EEXIST");
    expect(run.stdout).toBe("");
  });

  it("is reported as Fatal with exit 1 by watch", async () => {
    const repo = repoWithBlockedIndex();
    const run = await runCommand(["watch", repo.src, "--once"]);
    expect(run.exitCode).toBe(1);
    expect(run.stderr).toContain("Fatal: Error: EEXIST");
  });
});

describe("runCli", () => {
  it("never rejects: a stdout writer that throws becomes Fatal with exit 1", async () => {
    const captured = captureEnvironment();
    const environment = {
      ...captured.environment,
      io: {
        ...captured.environment.io,
        stdout: () => {
          throw new Error("stdout closed");
        },
      },
    };
    const exitCode = await runCli(["--help"], environment, CLI_COMMANDS);
    expect(exitCode).toBe(1);
    expect(captured.stderr()).toMatch(/^Fatal: Error: stdout closed\n/);
  });

  it("starts each run from clean state: a failure does not leak its exit code into the next run", async () => {
    const failed = await runCommand(["hotspots", "/nonexistent/path"]);
    expect(failed.exitCode).toBe(1);
    const next = await runCommand(["--version"]);
    expect(next.exitCode).toBe(0);
  });
});

describe("an MCP server that fails to start", () => {
  it("reports a graph load error as 'Error:' with exit 1", async () => {
    const repo = createFixtureRepo();
    repos.push(repo);
    const run = await runCommand([repo.src], {
      servers: { mcp: () => Promise.reject(new GraphLoadError("transport refused")) },
    });
    expect(run.exitCode).toBe(1);
    expect(run.stderr).toContain("Error: transport refused\n");
  });

  it("reports any other error as Fatal with exit 1", async () => {
    const repo = createFixtureRepo();
    repos.push(repo);
    const run = await runCommand([repo.src], {
      servers: { mcp: () => Promise.reject(new Error("pipe closed")) },
    });
    expect(run.exitCode).toBe(1);
    expect(run.stderr).toContain("Fatal: Error: pipe closed");
  });
});
