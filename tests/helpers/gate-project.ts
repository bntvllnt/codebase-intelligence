import { execFile, execFileSync, execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { z } from "zod";

const here = path.dirname(fileURLToPath(import.meta.url));
export const repoRoot = path.resolve(here, "..", "..");
export const cliPath = path.join(repoRoot, "dist", "cli.js");
const pexec = promisify(execFile);

export interface RunResult {
  status: number;
  stdout: string;
  stderr: string;
}

/** Build the CLI once when a test file starts without a compiled binary. */
export function ensureBuilt(): void {
  if (!fs.existsSync(cliPath)) execSync("pnpm build", { cwd: repoRoot, stdio: "inherit" });
}

/** Spawn the compiled CLI as a real process and capture its exit status and streams. */
export async function runCli(args: readonly string[]): Promise<RunResult> {
  try {
    const { stdout, stderr } = await pexec("node", [cliPath, ...args], {
      cwd: repoRoot,
      encoding: "utf-8",
      maxBuffer: 20 * 1024 * 1024,
    });
    return { status: 0, stdout, stderr };
  } catch (e) {
    const failure = z
      .object({ code: z.union([z.number(), z.string()]).optional(), stdout: z.string().optional(), stderr: z.string().optional() })
      .parse(e);
    return {
      status: typeof failure.code === "number" ? failure.code : 1,
      stdout: failure.stdout ?? "",
      stderr: failure.stderr ?? "",
    };
  }
}

const FILES: Record<string, string> = {
  "tsconfig.json": JSON.stringify({ compilerOptions: { target: "ES2022", module: "Node16", moduleResolution: "Node16" } }),
  "src/a.ts": 'import { b } from "./b.js";\n// one\nexport function a(flag: boolean): number {\n  // two\n  if (flag) { return b(); }\n  return 1;\n}\n',
  "src/b.ts": "export function b(): number {\n  // three\n  return 2;\n}\n// four\n",
  "src/c.ts": "export const c = 3;\n// five\n",
};

/** Only `no-comments` is on, so the fixture has exactly five warnings and no errors. */
export const GATE_RULES = {
  "no-circular-deps": "off",
  "no-dead-exports": "off",
  "no-dead-files": "off",
  "no-unused-deps": "off",
  "no-duplication": "off",
  "no-boundary-violations": "off",
  "max-cyclomatic-complexity": "off",
  "no-divergent-paths": "off",
  "no-secrets": "off",
  "no-comments": "warn",
};

export interface ProjectOptions {
  /** Add a second commit that introduces `src/d.ts` with one more comment finding. */
  changeCommit?: boolean;
  /** Write an Istanbul `coverage/coverage-final.json` that measures every source file. */
  coverage?: boolean;
}

const created: string[] = [];

/** Remove every project made by makeGateProject. Call from afterAll. */
export function cleanupGateProjects(): void {
  for (const dir of created.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
}

function git(dir: string, args: string[]): void {
  execFileSync("git", ["-c", "core.hooksPath=/dev/null", ...args], { cwd: dir, stdio: "ignore" });
}

/** Write a config file that keeps the fixture rules and adds the given gate keys. */
export function writeConfig(dir: string, name: string, config: Record<string, unknown>): string {
  const file = path.join(dir, name);
  fs.writeFileSync(file, JSON.stringify({ rules: GATE_RULES, ...config }));
  return file;
}

/**
 * Replace the discovered `codebase-intelligence.json` and commit it, so the next run sees a clean
 * working tree. A modified tracked file would otherwise show up in the `changes` section of `ci`.
 */
export function commitConfig(dir: string, config: Record<string, unknown>): void {
  writeConfig(dir, "codebase-intelligence.json", config);
  git(dir, ["add", "."]);
  git(dir, ["commit", "-m", "update config", "--allow-empty"]);
}

/** Write raw JSON text next to the fixture, for baselines and deliberately broken files. */
export function writeRaw(dir: string, name: string, text: string): string {
  const file = path.join(dir, name);
  fs.writeFileSync(file, text);
  return file;
}

/**
 * Create a real git repository in the temp directory. `codebase-intelligence.json` holds the
 * fixture rules plus the given config keys, so the CLI finds it by normal discovery.
 */
export function makeGateProject(config: Record<string, unknown> = {}, options: ProjectOptions = {}): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cbi-gates-"));
  created.push(dir);
  for (const [rel, content] of Object.entries(FILES)) {
    const full = path.join(dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
  writeConfig(dir, "codebase-intelligence.json", config);
  git(dir, ["init"]);
  git(dir, ["config", "user.email", "test@example.com"]);
  git(dir, ["config", "user.name", "Test User"]);
  git(dir, ["add", "."]);
  git(dir, ["commit", "-m", "base"]);
  if (options.changeCommit) {
    fs.writeFileSync(path.join(dir, "src/d.ts"), "export const d = 4;\n// six\n");
    git(dir, ["add", "."]);
    git(dir, ["commit", "-m", "change"]);
  }
  if (options.coverage) {
    const coverage: Record<string, { s: Record<string, number> }> = {
      [path.join(dir, "src/a.ts")]: { s: { "0": 1, "1": 1 } },
      [path.join(dir, "src/b.ts")]: { s: { "0": 1, "1": 0 } },
      [path.join(dir, "src/c.ts")]: { s: { "0": 1 } },
    };
    fs.mkdirSync(path.join(dir, "coverage"));
    fs.writeFileSync(path.join(dir, "coverage", "coverage-final.json"), JSON.stringify(coverage));
  }
  return dir;
}

/** Only `no-unused-deps` is on, for the fixture made by makeUnusedDependencyProject. */
export const UNUSED_DEPENDENCY_RULES = { ...GATE_RULES, "no-comments": "off", "no-unused-deps": "warn" };

/**
 * Create a project whose only finding is one unused dependency, with `ci.failOn: "warn"` so that
 * finding fails an unbaselined `ci --all` run with exit 1.
 */
export function makeUnusedDependencyProject(config: Record<string, unknown> = {}): string {
  const dir = makeGateProject({ rules: UNUSED_DEPENDENCY_RULES, ci: { failOn: "warn" }, ...config });
  fs.writeFileSync(
    path.join(dir, "package.json"),
    JSON.stringify({ name: "unused-dependency-fixture", version: "1.0.0", dependencies: { "left-pad": "1.3.0" } }),
  );
  git(dir, ["add", "."]);
  git(dir, ["commit", "-m", "add an unused dependency"]);
  return dir;
}

const verdictSchema = z.enum(["pass", "warn", "fail"]);

export const ciJsonSchema = z.object({
  verdict: z.enum(["pass", "fail"]),
  exitCode: z.number(),
  base: z.string(),
  newOnly: z.boolean(),
  gates: z.array(
    z.object({
      name: z.string(),
      verdict: verdictSchema,
      summary: z.string(),
      threshold: z.number().optional(),
      thresholdSource: z.string().optional(),
    }),
  ),
  check: z.object({
    verdict: verdictSchema,
    summary: z.object({ error: z.number(), warn: z.number() }),
    findings: z.array(z.object({ fingerprint: z.string() })),
  }),
  health: z.object({
    score: z.number(),
    minScore: z.number(),
    minScoreSource: z.string().optional(),
    verdict: z.enum(["pass", "fail"]),
    coverage: z.object({ source: z.string() }),
  }),
  baseline: z.object({
    path: z.string().optional(),
    source: z.string().optional(),
    ignoredFindings: z.number(),
  }),
});
export type CiJson = z.infer<typeof ciJsonSchema>;

export const healthJsonSchema = z.object({
  score: z.number(),
  minScore: z.number(),
  minScoreSource: z.string().optional(),
  verdict: z.enum(["pass", "fail"]),
  summary: z.string(),
  coverage: z.object({ source: z.string() }),
});
export type HealthJson = z.infer<typeof healthJsonSchema>;

/** Run `ci --json` and parse the result, keeping the exit status next to it. */
export async function ciJson(dir: string, args: readonly string[]): Promise<{ status: number; ci: CiJson }> {
  const result = await runCli(["ci", dir, "--json", "--force", ...args]);
  return { status: result.status, ci: ciJsonSchema.parse(JSON.parse(result.stdout)) };
}

/** Run `health --json` and parse the result, keeping the exit status next to it. */
export async function healthJson(dir: string, args: readonly string[]): Promise<{ status: number; health: HealthJson }> {
  const result = await runCli(["health", dir, "--json", "--force", ...args]);
  return { status: result.status, health: healthJsonSchema.parse(JSON.parse(result.stdout)) };
}

export interface ToolCall {
  isError: boolean;
  text: string;
}

export interface HealthSession {
  calls: ToolCall[];
  /** Everything the MCP server process wrote to stderr, read until the process ended. */
  stderr: string;
  /** Transport or protocol errors the client saw, such as a stdout line that is not JSON-RPC. */
  clientErrors: string[];
}

/**
 * Start a real MCP stdio server on the project and call `get_health_score` the given number of
 * times in one session, so tests can see per-process behaviour such as a warning printed once.
 */
export async function callHealthTools(dir: string, args: Record<string, unknown>, times: number): Promise<HealthSession> {
  const transport = new StdioClientTransport({ command: "node", args: [cliPath, dir, "--force"], cwd: repoRoot, stderr: "pipe" });
  const client = new Client({ name: "config-gates-e2e", version: "0.1.0" });
  const clientErrors: string[] = [];
  client.onerror = (error) => {
    clientErrors.push(error.message);
  };
  let stderr = "";
  const stream = transport.stderr;
  const ended = stream
    ? new Promise<void>((resolve) => {
        stream.once("end", resolve);
        stream.once("close", resolve);
      })
    : Promise.resolve();
  stream?.on("data", (chunk: Buffer | string) => {
    stderr += chunk.toString();
  });
  await client.connect(transport);
  const calls: ToolCall[] = [];
  try {
    for (let index = 0; index < times; index += 1) {
      const result = await client.callTool({ name: "get_health_score", arguments: args });
      const content = z.array(z.object({ text: z.string() })).parse(result.content);
      calls.push({ isError: result.isError === true, text: content[0]?.text ?? "" });
    }
  } finally {
    await client.close();
    await transport.close();
  }
  await Promise.race([ended, new Promise<void>((resolve) => setTimeout(resolve, 5000))]);
  return { calls, stderr, clientErrors };
}

/** Call `get_health_score` once against a real MCP stdio server. */
export async function callHealthTool(dir: string, args: Record<string, unknown>): Promise<ToolCall> {
  const session = await callHealthTools(dir, args, 1);
  const call = session.calls[0];
  if (!call) throw new Error("get_health_score returned no result");
  return call;
}

/** Find one gate by name, failing loudly when it is missing. */
export function gateOf(ci: CiJson, name: string): CiJson["gates"][number] {
  const gate = ci.gates.find((candidate) => candidate.name === name);
  if (!gate) throw new Error(`ci result has no ${name} gate`);
  return gate;
}
