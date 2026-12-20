import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// End-to-end tests for literal dynamic imports. Spawn the real compiled binary
// against a real temp git repo that loads a module lazily, and assert the JSON
// every affected command prints. No mocking.

const here = path.dirname(fileURLToPath(import.meta.url));
const cli = path.join(here, "..", "dist", "cli.js");
const pexec = promisify(execFile);

interface DeadExportsOutput {
  files: Array<{ path: string; deadExports: string[] }>;
}

interface FileOutput {
  imports: Array<{ from: string; symbols: string[]; isDynamic?: boolean }>;
  dependents: Array<{ path: string; symbols: string[]; isDynamic?: boolean }>;
}

interface DependentsOutput {
  directDependents: Array<{ path: string; symbols: string[] }>;
  transitiveDependents: Array<{ path: string; throughPath: string[]; depth: number }>;
}

interface ImpactOutput {
  levels: Array<{ depth: number; affected: Array<{ file: string; symbol: string }> }>;
}

interface OverviewOutput {
  totalFiles: number;
  totalDependencies: number;
}

let repo = "";

async function runJson<T>(args: readonly string[]): Promise<T> {
  const { stdout } = await pexec("node", [cli, ...args, "--json", "--force"], {
    cwd: repo,
    encoding: "utf-8",
    maxBuffer: 10 * 1024 * 1024,
  });
  return JSON.parse(stdout);
}

async function runText(args: readonly string[]): Promise<string> {
  const { stdout } = await pexec("node", [cli, ...args, "--force"], {
    cwd: repo,
    encoding: "utf-8",
    maxBuffer: 10 * 1024 * 1024,
  });
  return stdout;
}

function write(relative: string, content: string): void {
  const full = path.join(repo, relative);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
}

describe("literal dynamic imports through the real CLI", () => {
  beforeAll(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), "ci-dynamic-e2e-"));
    write("src/bin.ts", `await import("./cli.js");\n`);
    write(
      "src/cli.ts",
      `export async function main(): Promise<string> {
  const { startServer } = await import("./server.js");
  return startServer();
}
`,
    );
    write(
      "src/server.ts",
      `export function startServer(): string { return "up"; }
export function extraTools(): string[] { return []; }
`,
    );
    write(
      "src/unresolved.ts",
      `export async function load(name: string) { return import(name); }\n`,
    );
    const git = (...args: string[]): void => {
      execFileSync("git", ["-c", "core.hooksPath=/dev/null", "-c", "user.email=e2e@example.invalid", "-c", "user.name=e2e", ...args], {
        cwd: repo,
        stdio: "ignore",
      });
    };
    git("init", "-q");
    git("add", "-A");
    git("commit", "-q", "-m", "init");
  });

  afterAll(() => {
    fs.rmSync(repo, { recursive: true, force: true });
  });

  it("dead-exports keeps the destructured export out and the unused one in", async () => {
    const output = await runJson<DeadExportsOutput>(["dead-exports", repo, "--limit", "1000"]);
    const byPath = Object.fromEntries(output.files.map((file) => [file.path, file.deadExports]));

    expect(byPath["src/server.ts"]).toEqual(["extraTools"]);
    expect(byPath["src/cli.ts"]).toEqual(["main"]);
  });

  it("dependents lists the dynamic importer directly and the entry point transitively", async () => {
    const output = await runJson<DependentsOutput>(["dependents", repo, "src/server.ts"]);

    expect(output.directDependents).toEqual([{ path: "src/cli.ts", symbols: ["startServer"] }]);
    expect(output.transitiveDependents).toEqual([
      { path: "src/bin.ts", throughPath: ["src/server.ts", "src/cli.ts"], depth: 2 },
    ]);
  });

  it("file shows both dynamic edges, including the one from a module with no exports", async () => {
    const cliFile = await runJson<FileOutput>(["file", repo, "src/cli.ts"]);
    const binFile = await runJson<FileOutput>(["file", repo, "src/bin.ts"]);

    expect(cliFile.imports).toEqual([expect.objectContaining({ from: "src/server.ts", symbols: ["startServer"], isDynamic: true })]);
    expect(cliFile.dependents).toEqual([expect.objectContaining({ path: "src/bin.ts", isDynamic: true })]);
    expect(binFile.imports).toEqual([expect.objectContaining({ from: "src/cli.ts", isDynamic: true })]);
  });

  it("file prints dynamic edges with a [dynamic] tag in text mode", async () => {
    const text = await runText(["file", repo, "src/cli.ts"]);

    expect(text).toContain("src/server.ts → {startServer} [dynamic]");
    expect(text).toContain("src/bin.ts → {");
  });

  it("overview counts both dynamic edges and nothing for the non-literal import", async () => {
    const output = await runJson<OverviewOutput>(["overview", repo]);

    expect(output.totalFiles).toBe(4);
    expect(output.totalDependencies).toBe(2);
  });

  it("impact reaches the caller through the lazily loaded symbol", async () => {
    const output = await runJson<ImpactOutput>(["impact", repo, "startServer"]);

    expect(output.levels[0]?.affected).toEqual([expect.objectContaining({ file: "src/cli.ts", symbol: "main" })]);
  });
});
