import { execFile, execFileSync, execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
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

/** Find one gate by name, failing loudly when it is missing. */
export function gateOf(ci: CiJson, name: string): CiJson["gates"][number] {
  const gate = ci.gates.find((candidate) => candidate.name === name);
  if (!gate) throw new Error(`ci result has no ${name} gate`);
  return gate;
}
