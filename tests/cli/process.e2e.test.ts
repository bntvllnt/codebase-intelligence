import { execSync, spawn, spawnSync, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { createFixtureRepo, parseJsonObject, waitFor, type FixtureRepo } from "./harness.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..", "..");
const cli = path.join(repoRoot, "dist", "cli.js");
const manifest = z.object({ version: z.string() }).parse(JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf-8")));

interface Exit {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
}

interface RunningCli {
  readonly child: ChildProcess;
  readonly stdout: () => string;
  readonly stderr: () => string;
  readonly exited: Promise<Exit>;
}

/**
 * Spawn the built binary. `onStdout` runs inside the data event, so a test can react to a line
 * the moment it is readable instead of on the next poll.
 */
function startCli(args: readonly string[], onStdout: (stdout: string) => void = () => undefined): RunningCli {
  const child = spawn(process.execPath, [cli, ...args], { stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  let err = "";
  child.stdout.on("data", (chunk: Buffer) => {
    out += chunk.toString();
    onStdout(out);
  });
  child.stderr.on("data", (chunk: Buffer) => {
    err += chunk.toString();
  });
  const exited = new Promise<Exit>((resolve) => {
    child.once("exit", (code, signal) => {
      resolve({ code, signal });
    });
  });
  return { child, stdout: () => out, stderr: () => err, exited };
}

let repo: FixtureRepo;

beforeAll(() => {
  if (!fs.existsSync(cli)) execSync("pnpm build", { cwd: repoRoot, stdio: "inherit" });
  repo = createFixtureRepo();
}, 120_000);

afterAll(() => {
  repo.cleanup();
});

describe("the built binary: output and exit codes", () => {
  it("--version prints the package version on stdout", () => {
    const run = spawnSync(process.execPath, [cli, "--version"], { encoding: "utf-8" });
    expect(run.status).toBe(0);
    expect(run.stdout).toBe(`${manifest.version}\n`);
  });

  it("keeps the report on stdout and progress on stderr", () => {
    const run = spawnSync(process.execPath, [cli, "overview", repo.src, "--json"], { encoding: "utf-8" });
    expect(run.status).toBe(0);
    expect(parseJsonObject(run.stdout)).toHaveProperty("totalFiles");
    expect(run.stderr).toContain("Parsing");
  });

  it("exits 2 with the usage message on stderr for invalid input", () => {
    const run = spawnSync(process.execPath, [cli, "hotspots", repo.src, "--metric", "bogus"], { encoding: "utf-8" });
    expect(run.status).toBe(2);
    expect(run.stderr).toContain("Error: metric: Invalid enum value");
    expect(run.stdout).toBe("");
  });

  it("exits 1 for a path that does not exist", () => {
    const run = spawnSync(process.execPath, [cli, "overview", "/nonexistent/path"], { encoding: "utf-8" });
    expect(run.status).toBe(1);
    expect(run.stderr).toBe("Error: Path does not exist: /nonexistent/path\n");
  });

  it("exits 1 with Commander's message for an unknown option", () => {
    const run = spawnSync(process.execPath, [cli, "overview", repo.src, "--bogus"], { encoding: "utf-8" });
    expect(run.status).toBe(1);
    expect(run.stderr).toBe("error: unknown option '--bogus'\n");
  });
});

describe("the built binary: watch lifetime", () => {
  it("is already watching when it prints the readiness line, then exits 0 on SIGTERM", async () => {
    let touched = false;
    const running = startCli(["watch", repo.src, "--debounce", "50"], (stdout) => {
      if (touched || !stdout.includes("Watch ready")) return;
      touched = true;
      fs.writeFileSync(path.join(repo.src, "touched-by-sigterm-test.ts"), "export const touched = 1;\n");
    });
    try {
      await waitFor(() => running.stdout().includes('"event":"change"'), "a change event right after the readiness line");
      running.child.kill("SIGTERM");
      const exit = await running.exited;
      expect(exit).toEqual({ code: 0, signal: null });
      expect(running.stdout()).toContain('{"event":"change","file":"touched-by-sigterm-test.ts"}');
      expect(running.stderr()).not.toContain("Fatal");
    } finally {
      running.child.kill("SIGKILL");
    }
  }, 60_000);

  it("exits 0 on SIGINT", async () => {
    const running = startCli(["watch", repo.src]);
    try {
      await waitFor(() => running.stdout().includes("Watch ready"), "the watch readiness line");
      running.child.kill("SIGINT");
      const exit = await running.exited;
      expect(exit).toEqual({ code: 0, signal: null });
    } finally {
      running.child.kill("SIGKILL");
    }
  }, 60_000);
});
