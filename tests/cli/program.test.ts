import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { CLI_COMMANDS } from "../../src/cli/commands/index.js";
import { cliRunner, createFixtureRepo, withoutProgress, type FixtureRepo } from "./harness.js";

const runCommand = cliRunner(CLI_COMMANDS);

const here = path.dirname(fileURLToPath(import.meta.url));
const manifest = z
  .object({ version: z.string() })
  .parse(JSON.parse(fs.readFileSync(path.resolve(here, "..", "..", "package.json"), "utf-8")));

const VISIBLE_COMMANDS = [
  "overview",
  "hotspots",
  "file",
  "search",
  "changes",
  "dependents",
  "modules",
  "forces",
  "dead-exports",
  "opportunities",
  "duplicates",
  "groups",
  "symbol",
  "impact",
  "rename",
  "processes",
  "map",
  "drift",
  "health",
  "boundaries",
  "highways",
  "clusters",
  "owners",
  "architecture",
  "workspaces",
  "lsp",
  "watch",
  "migrate-config",
  "hooks",
  "history",
  "explain",
  "doctor",
  "ci",
  "init",
  "check",
] as const;

function listedCommands(help: string): string[] {
  const section = help.split("\nCommands:\n")[1]?.split("\n\n")[0] ?? "";
  return section
    .split("\n")
    .map((line) => /^ {2}(\S+)/.exec(line)?.[1])
    .filter((name): name is string => name !== undefined);
}

let repo: FixtureRepo;

beforeAll(() => {
  repo = createFixtureRepo();
});

afterAll(() => {
  repo.cleanup();
});

describe("help and version", () => {
  it("prints exactly the help text of the original CLI", async () => {
    const run = await runCommand(["--help"]);
    expect(run.exitCode).toBe(0);
    expect(run.stdout).toBe(fs.readFileSync(path.join(here, "fixtures", "root-help.txt"), "utf-8"));
    expect(run.stderr).toBe("");
  });

  it("lists the 35 visible commands in registration order and hides mcp", async () => {
    const run = await runCommand(["--help"]);
    expect(listedCommands(run.stdout)).toEqual([...VISIBLE_COMMANDS]);
    expect(run.stdout).not.toMatch(/^ {2}mcp\b/m);
  });

  it("prints the help when run without arguments", async () => {
    const run = await runCommand([]);
    expect(run.exitCode).toBe(0);
    expect(run.stdout).toBe(fs.readFileSync(path.join(here, "fixtures", "root-help.txt"), "utf-8"));
  });

  it("--version prints the package version", async () => {
    const run = await runCommand(["--version"]);
    expect(run.exitCode).toBe(0);
    expect(run.stdout).toBe(`${manifest.version}\n`);
  });

  it.each([...VISIBLE_COMMANDS, "mcp"])("%s --help prints its own usage", async (name) => {
    const run = await runCommand([name, "--help"]);
    expect(run.exitCode).toBe(0);
    expect(run.stdout).toMatch(new RegExp(`^Usage: codebase-intelligence ${name} `));
  });
});

describe("argument errors", () => {
  it("rejects an unknown option with Commander's message and exit 1", async () => {
    const run = await runCommand(["overview", repo.src, "--bogus"]);
    expect(run.exitCode).toBe(1);
    expect(run.stderr).toBe("error: unknown option '--bogus'\n");
    expect(run.stdout).toBe("");
  });

  it("rejects a missing required argument with exit 1", async () => {
    const run = await runCommand(["file", repo.src]);
    expect(run.exitCode).toBe(1);
    expect(run.stderr).toBe("error: missing required argument 'file'\n");
  });

  it("rejects an option that needs a value with exit 1", async () => {
    const run = await runCommand(["hotspots", repo.src, "--limit"]);
    expect(run.exitCode).toBe(1);
    expect(run.stderr).toBe("error: option '--limit <n>' argument missing\n");
  });

  it("does not accept inherited object keys as choices", async () => {
    const run = await runCommand(["check", repo.src, "--fail-on", "constructor"]);
    expect(run.exitCode).toBe(2);
    expect(run.stderr).toBe("Error: --fail-on must be one of: error, warn, never\n");
  });
});

describe("root options", () => {
  it("--force before the command re-indexes even when the cache is current", async () => {
    const first = await runCommand(["overview", repo.src]);
    expect(first.stderr).toContain("Parsing");
    const cached = await runCommand(["overview", repo.src]);
    expect(cached.stderr).toContain("Using cached index");
    expect(cached.stderr).not.toContain("Parsing");

    const forced = await runCommand(["--force", "overview", repo.src]);
    expect(forced.exitCode).toBe(0);
    expect(forced.stderr).toContain("Parsing");
    expect(forced.stderr).not.toContain("Using cached index");
  });

  it("--force after the command re-indexes too", async () => {
    const forced = await runCommand(["overview", repo.src, "--force"]);
    expect(forced.stderr).toContain("Parsing");
  });

  it("a plain run after a forced one is a cache hit again, so the flag does not leak between runs", async () => {
    await runCommand(["--force", "overview", repo.src]);
    const plain = await runCommand(["overview", repo.src]);
    expect(plain.stderr).toContain("Using cached index");
  });
});

describe("index maintenance on a bare path", () => {
  it("--status says so when there is no index, and --clean has nothing to remove", async () => {
    const fresh = createFixtureRepo();
    try {
      const status = await runCommand([fresh.src, "--status"]);
      expect(status.exitCode).toBe(0);
      expect(withoutProgress(status.stderr)).toContain("No index found. Run with --index to create one.");
      expect(status.stdout).toBe("");

      const clean = await runCommand([fresh.src, "--clean"]);
      expect(clean.exitCode).toBe(0);
      expect(clean.stderr).toBe("No index found.\n");
    } finally {
      fresh.cleanup();
    }
  });

  it("--status describes an existing index and --clean removes it", async () => {
    const indexed = createFixtureRepo();
    try {
      await runCommand(["overview", indexed.src]);
      const status = await runCommand([indexed.src, "--status"]);
      expect(status.exitCode).toBe(0);
      expect(status.stderr).toContain("Index status:");
      expect(status.stderr).toMatch(/Head:\s+[0-9a-f]{40}/);
      expect(status.stderr).toMatch(/Indexed:\s+\d{4}-\d{2}-\d{2}T/);
      expect(status.stderr).toMatch(/Files:\s+\d+/);
      expect(status.stderr).toMatch(/Symbols:\s+\d+/);
      expect(status.stderr).toMatch(/Edges:\s+\d+/);

      const clean = await runCommand([indexed.src, "--clean"]);
      expect(clean.stderr).toBe(`Removed index at ${path.join(indexed.src, ".codebase-intelligence")}\n`);
      expect(fs.existsSync(path.join(indexed.src, ".codebase-intelligence"))).toBe(false);
    } finally {
      indexed.cleanup();
    }
  });

  it("starting MCP mode on a missing path fails with exit 1 before serving anything", async () => {
    const run = await runCommand(["/nonexistent/path"]);
    expect(run.exitCode).toBe(1);
    expect(run.stderr).toBe("Error: Path does not exist: /nonexistent/path\n");
    expect(run.stdout).toBe("");
  });

  it("the hidden mcp command fails the same way on a missing path", async () => {
    const run = await runCommand(["mcp", "/nonexistent/path", "--index"]);
    expect(run.exitCode).toBe(1);
    expect(run.stderr).toBe("Error: Path does not exist: /nonexistent/path\n");
  });
});
