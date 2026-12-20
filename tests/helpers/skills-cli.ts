import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadShippedSkill, stampSkill } from "../../src/install/skills.js";

/**
 * Shared helpers for the `skills` end-to-end tests. Every run spawns the built
 * binary with an explicit temp HOME, so nothing here ever reads or writes the
 * developer's real home directory.
 */

const here = path.dirname(fileURLToPath(import.meta.url));

export const repoRoot = path.resolve(here, "..", "..");
export const cli = path.join(repoRoot, "dist", "cli.js");
export const shipped = loadShippedSkill();
export const older = stampSkill(shipped.content.replace("## Rules", "## Older Rules"), "0.0.1");
export const olderRelease = stampSkill(shipped.content.replace("## Rules", "## Older Rules"), "0.9.0");
export const newer = stampSkill(shipped.content.replace("## Rules", "## Newer Rules"), "99.0.0");
export const otherCanary = stampSkill(shipped.content.replace("## Rules", "## Other Canary Rules"), "3.0.0-canary.zzzzzzz");
export const customized = `${shipped.content}\nTeam rule: ask before refactoring.\n`;
export const legacy = fs.readFileSync(path.join(repoRoot, "tests", "skill-fixtures", "legacy-SKILL.md"), "utf-8");

export interface RunResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

export interface SkillEntryJson {
  path: string;
  kind: string;
  detail: string | null;
}

export interface SkillsJson {
  cliVersion: string;
  command: string;
  scope: string;
  root: string;
  shipped: { version: string; sha256: string; source: string };
  targets: Array<{
    agent: string;
    path: string;
    state: string;
    installedVersion: string | null;
    entry: SkillEntryJson | null;
    action?: string;
  }>;
  summary: Record<string, number>;
  managedBy: { tool: string; lockFile: string; sourceType: string | null; source: string | null } | null;
  lockProblem: { lockFile: string; reason: string } | null;
  fixes: string[];
  manualReview: string[];
}

export function run(args: readonly string[], cwd: string, home: string, env: Record<string, string> = {}): RunResult {
  const res = spawnSync("node", [cli, ...args], {
    cwd,
    env: { ...process.env, XDG_STATE_HOME: "", HOME: home, USERPROFILE: home, ...env },
    encoding: "utf-8",
  });
  return { status: res.status, stdout: res.stdout, stderr: res.stderr };
}

export function runJson(
  args: readonly string[],
  cwd: string,
  home: string,
  env: Record<string, string> = {},
): { result: RunResult; json: SkillsJson } {
  const result = run([...args, "--json"], cwd, home, env);
  return { result, json: JSON.parse(result.stdout) };
}

export function mkTemp(prefix: string): string {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

export function skillAt(...segments: string[]): string {
  return path.join(...segments, "skills", "codebase-intelligence", "SKILL.md");
}

export function put(file: string, content: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, "utf-8");
}

/**
 * Describe every entry under `dir` (type, link target or content hash) so a
 * test can prove a directory was left exactly as it was.
 */
export function snapshotTree(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (current: string): void => {
    for (const name of fs.readdirSync(current).sort()) {
      const full = path.join(current, name);
      const rel = path.relative(dir, full);
      const stat = fs.lstatSync(full);
      if (stat.isSymbolicLink()) out[rel] = `link:${fs.readlinkSync(full)}`;
      else if (stat.isDirectory()) {
        out[rel] = "dir";
        walk(full);
      } else out[rel] = `file:${crypto.createHash("sha256").update(fs.readFileSync(full)).digest("hex")}:${String(stat.mtimeMs)}`;
    }
  };
  walk(dir);
  return out;
}

/**
 * Run a recommended fix command exactly as printed on a machine that has only
 * `npx`: `npx codebase-intelligence@canary …` resolves to the built CLI, a bare
 * `codebase-intelligence` (a global install) and `rm` both fail loudly. Proves a
 * recommendation works without a global binary, removes nothing, and writes only
 * where it says.
 */
export function runFix(fix: string, cwd: string, home: string, binDir: string): RunResult {
  const shim = (name: string, body: string): void => fs.writeFileSync(path.join(binDir, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  shim("codebase-intelligence", 'echo "a fix used a global codebase-intelligence binary; it must run through npx" >&2\nexit 97');
  shim("rm", 'echo "a fix ran rm; fixes must never remove anything" >&2\nexit 95');
  shim(
    "npx",
    `if [ "$1" != "codebase-intelligence@canary" ]; then echo "unexpected npx package: $1" >&2; exit 96; fi\nshift\nexec node "${cli}" "$@"`,
  );
  const res = spawnSync("bash", ["-c", fix], {
    cwd,
    env: { ...process.env, XDG_STATE_HOME: "", HOME: home, USERPROFILE: home, PATH: `${binDir}${path.delimiter}${process.env.PATH ?? ""}` },
    encoding: "utf-8",
  });
  return { status: res.status, stdout: res.stdout, stderr: res.stderr };
}
