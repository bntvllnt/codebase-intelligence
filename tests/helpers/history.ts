import { execFile, execFileSync, execSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { z } from "zod";
import type { FindingHistoryResult } from "../../src/types/index.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..", "..");
const cliPath = path.join(repoRoot, "dist", "cli.js");
const pexec = promisify(execFile);

/** Same noreply identity the other real-git E2E suites use for throwaway repos. */
const GIT_EMAIL = "32437578+bntvllnt@users.noreply.github.com";
const GIT_NAME = "Boundary Test";

interface RunResult {
  status: number;
  stdout: string;
  stderr: string;
}

const failureSchema = z.object({
  code: z.union([z.number(), z.string()]).optional(),
  stdout: z.string().optional(),
  stderr: z.string().optional(),
});
const historyResultSchema = z.custom<FindingHistoryResult>((value) => typeof value === "object" && value !== null);
const looseRecord = z.record(z.string(), z.unknown());

const ALL_RULE_IDS = [
  "no-comments",
  "no-boundary-violations",
  "no-circular-deps",
  "no-dead-exports",
  "no-dead-files",
  "no-unused-types",
  "no-unused-members",
  "no-unused-deps",
  "no-secrets",
] as const;

/** Rule settings with every rule off except the given ones, so a fixture produces exactly the findings a test names. */
export function ruleSettings(enabled: Record<string, "warn" | "error">): Record<string, string> {
  const rules: Record<string, string> = {};
  for (const id of ALL_RULE_IDS) rules[id] = enabled[id] ?? "off";
  return rules;
}

export function rulesConfig(enabled: Record<string, "warn" | "error">): { rules: Record<string, string> } {
  return { rules: ruleSettings(enabled) };
}

export const TSCONFIG = JSON.stringify({ compilerOptions: { target: "ES2022", module: "Node16", moduleResolution: "Node16" } });

/** Set a nested value in parsed JSON, failing loudly when the path does not exist. */
export function setPath(root: unknown, keys: readonly string[], value: unknown): void {
  let node = root;
  for (const key of keys.slice(0, -1)) {
    node = looseRecord.parse(node)[key];
  }
  const last = keys.at(-1);
  if (last === undefined || typeof node !== "object" || node === null) throw new Error(`cannot set ${keys.join(".")}`);
  Reflect.set(node, last, value);
}

/** Unwrap a value a test expects to exist, with a readable failure instead of a non-null assertion. */
export function must<T>(value: T | null | undefined, what = "value"): T {
  if (value === null || value === undefined) throw new Error(`expected ${what} to be present`);
  return value;
}

/**
 * A `git` that sits first on the CLI's PATH, logs every call it receives and hands it to the real git.
 * `failChurn` makes the churn read (`git log --all`, not the digest's `--not HEAD` variant) exit 128;
 * `raceCommit` points a new branch (`raced-private-branch`) at that commit just before the churn read, as a concurrent fetch would.
 */
interface GitShim {
  env: (options?: { failChurn?: boolean; raceCommit?: string }) => NodeJS.ProcessEnv;
  /** Every git call the CLI made since the last `clear`, as argument lists. */
  calls: () => string[][];
  clear: () => void;
}

const SHIM_SCRIPT = `#!/bin/sh
printf '%s\\n' "$*" >> "$CBI_GIT_LOG"
if [ "$1" = log ] && [ "$2" = --all ] && [ "$3" != --not ]; then
  [ -n "$CBI_GIT_FAIL_CHURN" ] && exit 128
  [ -n "$CBI_GIT_RACE_COMMIT" ] && "$CBI_REAL_GIT" update-ref refs/heads/raced-private-branch "$CBI_GIT_RACE_COMMIT"
fi
exec "$CBI_REAL_GIT" "$@"
`;

interface HistoryHarness {
  home: string;
  setup: () => void;
  cleanup: () => void;
  project: (files: Record<string, string>, config?: unknown) => string;
  write: (dir: string, rel: string, content: string) => void;
  git: (dir: string, args: readonly string[]) => string;
  initGit: (dir: string) => void;
  commit: (dir: string, message: string) => void;
  gitShim: () => GitShim;
  cli: (args: readonly string[], cwd?: string, extraEnv?: NodeJS.ProcessEnv) => Promise<RunResult>;
  ci: (dir: string, flags?: readonly string[], extraEnv?: NodeJS.ProcessEnv) => Promise<RunResult>;
  history: (dir: string) => Promise<FindingHistoryResult>;
  historyText: (dir: string) => Promise<string>;
  rawEntries: (dir: string) => unknown[];
  rewriteEntries: (dir: string, edit: (entries: unknown[]) => void) => void;
  historyFile: (dir: string) => string;
  /** A separate live process that takes the real history lock and keeps it for `ms`, so a run can meet a busy writer. */
  holdLock: (dir: string, ms: number) => Promise<{ done: Promise<void> }>;
}

/** Real-process harness: isolated HOME and git config, throwaway projects, the built CLI. */
export function createHistoryHarness(prefix: string): HistoryHarness {
  const created: string[] = [];
  let home = "";
  const env = (): NodeJS.ProcessEnv => ({
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    NO_COLOR: "1",
  });
  const git = (dir: string, args: readonly string[]): string =>
    execFileSync("git", ["-c", "core.hooksPath=/dev/null", "-c", `user.email=${GIT_EMAIL}`, "-c", `user.name=${GIT_NAME}`, ...args], {
      cwd: dir,
      env: env(),
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  const cli = async (args: readonly string[], cwd = repoRoot, extraEnv: NodeJS.ProcessEnv = {}): Promise<RunResult> => {
    try {
      const { stdout, stderr } = await pexec("node", [cliPath, ...args], { cwd, env: { ...env(), ...extraEnv }, encoding: "utf-8", maxBuffer: 20 * 1024 * 1024 });
      return { status: 0, stdout, stderr };
    } catch (error) {
      const failure = failureSchema.parse(error);
      return { status: typeof failure.code === "number" ? failure.code : 1, stdout: failure.stdout ?? "", stderr: failure.stderr ?? "" };
    }
  };
  const historyFile = (dir: string): string => path.join(dir, ".codebase-intelligence", "history.json");
  const write = (dir: string, rel: string, content: string): void => {
    const full = path.join(dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  };
  return {
    get home() {
      return home;
    },
    setup: () => {
      home = fs.mkdtempSync(path.join(os.tmpdir(), `${prefix}-home-`));
      if (!fs.existsSync(cliPath)) execSync("pnpm build", { cwd: repoRoot, stdio: "inherit", env: { ...process.env } });
    },
    cleanup: () => {
      for (const dir of [...created.splice(0), home]) fs.rmSync(dir, { recursive: true, force: true });
    },
    project: (files, config) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), `${prefix}-`));
      created.push(dir);
      for (const [rel, content] of Object.entries(files)) write(dir, rel, content);
      if (config !== undefined) write(dir, "codebase-intelligence.json", JSON.stringify(config, null, 2));
      return dir;
    },
    write,
    git,
    initGit: (dir) => {
      git(dir, ["init", "-q", "-b", "main"]);
      git(dir, ["add", "."]);
      git(dir, ["commit", "-q", "-m", "base"]);
    },
    commit: (dir, message) => {
      git(dir, ["add", "."]);
      git(dir, ["commit", "-q", "-m", message]);
    },
    gitShim: () => {
      const shimDir = path.join(home, "git-shim");
      const log = path.join(shimDir, "calls.log");
      fs.mkdirSync(shimDir, { recursive: true });
      fs.writeFileSync(path.join(shimDir, "git"), SHIM_SCRIPT, { mode: 0o755 });
      fs.writeFileSync(log, "");
      const realGit = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf-8" }).trim();
      return {
        env: (options = {}) => ({
          PATH: `${shimDir}${path.delimiter}${process.env.PATH ?? ""}`,
          CBI_REAL_GIT: realGit,
          CBI_GIT_LOG: log,
          ...(options.failChurn === true ? { CBI_GIT_FAIL_CHURN: "1" } : {}),
          ...(options.raceCommit === undefined ? {} : { CBI_GIT_RACE_COMMIT: options.raceCommit }),
        }),
        calls: () =>
          fs
            .readFileSync(log, "utf-8")
            .split("\n")
            .filter((line) => line !== "")
            .map((line) => line.split(" ")),
        clear: () => {
          fs.writeFileSync(log, "");
        },
      };
    },
    cli,
    ci: (dir, flags = [], extraEnv = {}) => cli(["ci", dir, "--history", "--force", "--json", ...flags], repoRoot, extraEnv),
    history: async (dir) => {
      const result = await cli(["history", dir, "--json"]);
      return historyResultSchema.parse(JSON.parse(result.stdout));
    },
    historyText: async (dir) => (await cli(["history", dir])).stdout,
    rawEntries: (dir) => z.array(z.unknown()).parse(JSON.parse(fs.readFileSync(historyFile(dir), "utf-8"))),
    rewriteEntries: (dir, edit) => {
      const entries = z.array(z.unknown()).parse(JSON.parse(fs.readFileSync(historyFile(dir), "utf-8")));
      edit(entries);
      fs.writeFileSync(historyFile(dir), `${JSON.stringify(entries, null, 2)}\n`);
    },
    historyFile,
    holdLock: async (dir, ms) => {
      const lock = `${historyFile(dir)}.lock`;
      const script = path.join(home, "hold-lock.mjs");
      const store = pathToFileURL(path.join(repoRoot, "dist", "history", "store.js")).href;
      fs.writeFileSync(
        script,
        `import { withHistoryLock } from ${JSON.stringify(store)};
const [file, ms] = process.argv.slice(2);
withHistoryLock(file, () => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Number(ms)); });
`,
      );
      const child = spawn(process.execPath, [script, historyFile(dir), String(ms)], { stdio: "ignore", env: env() });
      const done = new Promise<void>((resolve) => {
        child.on("exit", () => {
          resolve();
        });
      });
      for (let attempt = 0; attempt < 500 && !fs.existsSync(lock); attempt++) await new Promise((resolve) => setTimeout(resolve, 20));
      if (!fs.existsSync(lock)) throw new Error("the lock holder never took the lock");
      return { done };
    },
  };
}
