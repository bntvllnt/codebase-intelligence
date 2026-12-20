import { execFile, execFileSync, execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { z } from "zod";
import type { FindingHistoryResult } from "../../src/types/index.js";

const here = path.dirname(fileURLToPath(import.meta.url));
export const repoRoot = path.resolve(here, "..", "..");
export const cliPath = path.join(repoRoot, "dist", "cli.js");
const pexec = promisify(execFile);

export interface RunResult {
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

export const ALL_RULE_IDS = [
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

export interface HistoryHarness {
  home: string;
  setup: () => void;
  cleanup: () => void;
  project: (files: Record<string, string>, config?: unknown) => string;
  write: (dir: string, rel: string, content: string) => void;
  git: (dir: string, args: readonly string[]) => string;
  initGit: (dir: string) => void;
  commit: (dir: string, message: string) => void;
  cli: (args: readonly string[], cwd?: string) => Promise<RunResult>;
  ci: (dir: string, flags?: readonly string[]) => Promise<RunResult>;
  history: (dir: string) => Promise<FindingHistoryResult>;
  historyText: (dir: string) => Promise<string>;
  rawEntries: (dir: string) => unknown[];
  rewriteEntries: (dir: string, edit: (entries: unknown[]) => void) => void;
  historyFile: (dir: string) => string;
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
    execFileSync("git", ["-c", "core.hooksPath=/dev/null", "-c", "user.email=test@example.com", "-c", "user.name=Test User", ...args], {
      cwd: dir,
      env: env(),
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  const cli = async (args: readonly string[], cwd = repoRoot): Promise<RunResult> => {
    try {
      const { stdout, stderr } = await pexec("node", [cliPath, ...args], { cwd, env: env(), encoding: "utf-8", maxBuffer: 20 * 1024 * 1024 });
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
    cli,
    ci: (dir, flags = []) => cli(["ci", dir, "--history", "--force", "--json", ...flags]),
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
  };
}
