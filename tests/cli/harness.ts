import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Effect } from "effect";
import { z } from "zod";
import { promptSelection } from "../../src/install/prompt.js";
import { runCli } from "../../src/cli/program.js";
import type { CliEnvironment, CliRegistrar, CliServers } from "../../src/cli/runtime.js";
import type { CodebaseGraph, ProjectSession } from "../../src/types/index.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const fixtureRoot = path.resolve(here, "..", "fixture-codebase");

/** The graphs the stdio servers were started with. */
export interface ServedGraphs {
  readonly lsp: readonly CodebaseGraph[];
  readonly mcp: readonly ProjectSession[];
}

export interface CliRun {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly served: ServedGraphs;
}

export interface RunOptions {
  /** Builds the effect that ends long-running commands; receives everything written to stdout so far. */
  readonly terminated?: (stdout: () => string) => Effect.Effect<void>;
  readonly interactive?: boolean;
  /** Replaces the init prompt. By default the real prompt runs, which keeps the preselection without a terminal. */
  readonly prompt?: CliEnvironment["prompt"];
  /** Replaces the stdio servers. By default each one records the graph it is started with and returns. */
  readonly servers?: Partial<CliServers>;
  /** Home directory for `init --skill`. Defaults to a fresh temp directory, never the real home. */
  readonly homeDir?: string;
  /** Observes every home-directory lookup the CLI makes. */
  readonly onHomeDir?: (home: string) => void;
}

export interface CapturedEnvironment {
  readonly environment: CliEnvironment;
  /** Removes the temp home if this run allocated one. */
  readonly cleanup: () => void;
  readonly stdout: () => string;
  readonly stderr: () => string;
  readonly served: ServedGraphs;
}

/** An environment that captures stdout and stderr and never touches the test process's own streams. */
export function captureEnvironment(options: RunOptions = {}): CapturedEnvironment {
  const out: string[] = [];
  const err: string[] = [];
  const lsp: CodebaseGraph[] = [];
  const mcp: ProjectSession[] = [];
  let tempHome: string | undefined;
  const stdout = (): string => out.join("");
  const environment: CliEnvironment = {
    io: {
      stdout: (text) => {
        out.push(text);
      },
      stderr: (text) => {
        err.push(text);
      },
    },
    terminated: options.terminated ? options.terminated(stdout) : Effect.void,
    isInteractive: () => options.interactive ?? false,
    prompt: options.prompt ?? promptSelection,
    servers: {
      lsp:
        options.servers?.lsp ??
        ((graph) => {
          lsp.push(graph);
        }),
      mcp:
        options.servers?.mcp ??
        ((session) => {
          mcp.push(session);
          return Promise.resolve();
        }),
    },
    homeDir: () => {
      const home = options.homeDir ?? (tempHome ??= fs.mkdtempSync(path.join(os.tmpdir(), "cbi-cli-home-")));
      options.onHomeDir?.(home);
      return home;
    },
  };
  const cleanup = (): void => {
    if (tempHome !== undefined) fs.rmSync(tempHome, { recursive: true, force: true });
  };
  return { environment, cleanup, stdout, stderr: () => err.join(""), served: { lsp, mcp } };
}

/** Runs the CLI in-process once with captured stdout and stderr. */
export type CommandRunner = (args: readonly string[], options?: RunOptions) => Promise<CliRun>;

/**
 * A runner for the real CLI holding only `commands`, so a suite depends on just the commands it
 * exercises. Suites that cover the whole published program pass `CLI_COMMANDS`.
 */
export function cliRunner(commands: readonly CliRegistrar[]): CommandRunner {
  return async (args, options = {}) => {
    const captured = captureEnvironment(options);
    try {
      const exitCode = await runCli(args, captured.environment, commands);
      return { exitCode, stdout: captured.stdout(), stderr: captured.stderr(), served: captured.served };
    } finally {
      captured.cleanup();
    }
  };
}

export interface FixtureRepo {
  /** Repo root (package.json, tsconfig.json, src/). */
  readonly root: string;
  /** The analyzed source directory, a copy of tests/fixture-codebase/src. */
  readonly src: string;
  readonly cleanup: () => void;
}

function git(cwd: string, args: readonly string[]): void {
  execFileSync("git", [...args], { cwd, stdio: "ignore" });
}

const INDEX_DIRECTORIES = new Set([".codebase-intelligence", ".code-visualizer"]);

/**
 * A throwaway git repository holding a copy of the fixture, so cache hits and git-based commands work.
 * Index directories left in the checked-in fixture by other test runs are not copied, so every repo starts without an index.
 */
export function createFixtureRepo(): FixtureRepo {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cbi-cli-"));
  fs.cpSync(fixtureRoot, root, {
    recursive: true,
    filter: (source) => !INDEX_DIRECTORIES.has(path.basename(source)),
  });
  git(root, ["init", "-q"]);
  git(root, ["config", "user.email", "fixture@users.noreply.github.com"]);
  git(root, ["config", "user.name", "fixture"]);
  git(root, ["add", "-A"]);
  git(root, ["-c", "commit.gpgsign=false", "commit", "-q", "-m", "fixture"]);
  return {
    root,
    src: path.join(root, "src"),
    cleanup: () => {
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

/** Parse stdout as a JSON object, failing the test if it is anything else. */
export function parseJsonObject(stdout: string): Record<string, unknown> {
  return z.record(z.unknown()).parse(JSON.parse(stdout));
}

/** Keep only the loader's progress lines out of stderr so tests can assert on what is left. */
export function withoutProgress(stderr: string): string {
  const progress = /^(Parsing |Parsed |Built graph|Analysis complete|Index saved|Using cached index)/;
  return stderr
    .split("\n")
    .filter((line) => !progress.test(line))
    .join("\n");
}

/** Poll until `predicate` holds, failing the test with `what` if it does not within `timeoutMs`. */
export function waitFor(predicate: () => boolean, what: string, timeoutMs = 30_000): Promise<void> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const timer = setInterval(() => {
      if (predicate()) {
        clearInterval(timer);
        resolve();
      } else if (Date.now() - started > timeoutMs) {
        clearInterval(timer);
        reject(new Error(`Timed out waiting for ${what}`));
      }
    }, 25);
  });
}
