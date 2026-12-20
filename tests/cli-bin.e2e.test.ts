import { execSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import nodeModule from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..");
const bin = path.join(repoRoot, "dist", "bin.js");
const cli = path.join(repoRoot, "dist", "cli.js");
const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf-8")) as {
  version: string;
  bin: Record<string, string>;
};
const tempDirs: string[] = [];

/** Runs a built entry with TMPDIR pointed at a fresh directory, where Node keeps its default compile cache. */
function run(entry: string, args: readonly string[], extraEnv: Record<string, string> = {}): {
  status: number | null;
  stdout: string;
  stderr: string;
  cacheDir: string;
} {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cbi-bin-e2e-"));
  tempDirs.push(tmp);
  const env: NodeJS.ProcessEnv = { ...process.env, TMPDIR: tmp, ...extraEnv };
  delete env.NODE_COMPILE_CACHE;
  if (!("NODE_DISABLE_COMPILE_CACHE" in extraEnv)) delete env.NODE_DISABLE_COMPILE_CACHE;
  const res = spawnSync(process.execPath, [entry, ...args], { cwd: repoRoot, env, encoding: "utf-8" });
  return { status: res.status, stdout: res.stdout, stderr: res.stderr, cacheDir: path.join(tmp, "node-compile-cache") };
}

const cacheFiles = (dir: string): number =>
  fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).length : 0;

const hasCompileCacheApi = "enableCompileCache" in nodeModule;

beforeAll(() => {
  if (!fs.existsSync(bin) || !fs.existsSync(cli)) execSync("pnpm build", { cwd: repoRoot, stdio: "inherit" });
}, 120_000);

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("package bin entry", () => {
  it("is the file package.json installs as the codebase-intelligence command", () => {
    expect(pkg.bin).toEqual({ "codebase-intelligence": "dist/bin.js" });
    expect(fs.readFileSync(bin, "utf-8").startsWith("#!/usr/bin/env node\n")).toBe(true);
  });

  it("prints the same output and exit code as dist/cli.js", () => {
    for (const args of [["--version"], ["--help"], ["--nope"], ["no-such-command"]]) {
      const viaBin = run(bin, args);
      const viaCli = run(cli, args);
      expect({ status: viaBin.status, stdout: viaBin.stdout, stderr: viaBin.stderr }).toEqual({
        status: viaCli.status,
        stdout: viaCli.stdout,
        stderr: viaCli.stderr,
      });
    }
    expect(run(bin, ["--version"]).stdout.trim()).toBe(pkg.version);
  });

  it("fills Node's compile cache when the runtime supports it, unlike dist/cli.js", () => {
    const viaBin = run(bin, ["--version"]);
    expect(viaBin.status).toBe(0);
    expect(cacheFiles(viaBin.cacheDir) > 0).toBe(hasCompileCacheApi);
    expect(cacheFiles(run(cli, ["--version"]).cacheDir)).toBe(0);
  });

  it("writes no compile cache when NODE_DISABLE_COMPILE_CACHE is set", () => {
    const viaBin = run(bin, ["--version"], { NODE_DISABLE_COMPILE_CACHE: "1" });
    expect(viaBin.status).toBe(0);
    expect(viaBin.stdout.trim()).toBe(pkg.version);
    expect(cacheFiles(viaBin.cacheDir)).toBe(0);
  });
});
