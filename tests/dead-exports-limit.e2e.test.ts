import { execSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { createFixtureMcp } from "./helpers/mcp.js";
import { getFixtureSrcPath } from "./helpers/pipeline.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..");
const cli = path.join(repoRoot, "dist", "cli.js");

interface DeadExportsJson {
  totalDeadExports: number;
  totalFiles: number;
  shownDeadExports: number;
  files: Array<{ path: string; deadExports: string[] }>;
  summary: string;
}

function isDeadExportsJson(value: unknown): value is DeadExportsJson {
  return typeof value === "object" && value !== null && "totalDeadExports" in value && "files" in value && "summary" in value;
}

function runCli(args: readonly string[], target = getFixtureSrcPath()): { status: number | null; stdout: string } {
  const res = spawnSync(process.execPath, [cli, "dead-exports", target, ...args], { cwd: repoRoot, encoding: "utf-8" });
  return { status: res.status, stdout: res.stdout };
}

function cliJson(args: readonly string[]): DeadExportsJson {
  const res = runCli([...args, "--json"]);
  expect(res.status).toBe(0);
  const parsed: unknown = JSON.parse(res.stdout);
  if (!isDeadExportsJson(parsed)) throw new Error("dead-exports --json did not return a dead-exports result");
  return parsed;
}

beforeAll(() => {
  if (!fs.existsSync(cli)) execSync("pnpm build", { cwd: repoRoot, stdio: "inherit" });
}, 120_000);

describe("dead-exports --limit reports the true totals and what it shows", () => {
  it("keeps the whole-codebase totals when only some files are shown", () => {
    const all = cliJson(["--limit", "1000"]);
    const allExports = all.files.reduce((sum, file) => sum + file.deadExports.length, 0);
    expect(all.files.length).toBeGreaterThan(1);
    expect(all.totalDeadExports).toBe(allExports);
    expect(all.totalFiles).toBe(all.files.length);
    expect(all.shownDeadExports).toBe(allExports);
    expect(all.summary).toBe(`${String(allExports)} unused exports across ${String(all.files.length)} files. Consider removing to reduce API surface.`);

    const one = cliJson(["--limit", "1"]);
    expect(one.files).toEqual(all.files.slice(0, 1));
    expect(one.totalDeadExports).toBe(allExports);
    expect(one.totalFiles).toBe(all.files.length);
    expect(one.shownDeadExports).toBe(all.files[0].deadExports.length);
    expect(one.summary).toBe(
      `${String(allExports)} unused exports across ${String(all.files.length)} files; showing ${String(all.files[0].deadExports.length)} in the first file (raise the limit to see the rest). Consider removing to reduce API surface.`,
    );
  });

  it("prints the same summary in text output", () => {
    const one = cliJson(["--limit", "1"]);
    const text = runCli(["--limit", "1"]);
    expect(text.status).toBe(0);
    expect(text.stdout).toContain(one.summary);
  });

  it("returns the same totals and summary over MCP", async () => {
    const one = cliJson(["--limit", "1"]);
    const mcp = await createFixtureMcp();
    const payload = await mcp.callTool("find_dead_exports", { limit: 1 });
    expect({
      totalDeadExports: payload.totalDeadExports,
      totalFiles: payload.totalFiles,
      shownDeadExports: payload.shownDeadExports,
      summary: payload.summary,
    }).toEqual({
      totalDeadExports: one.totalDeadExports,
      totalFiles: one.totalFiles,
      shownDeadExports: one.shownDeadExports,
      summary: one.summary,
    });
  });
});

describe("dead-exports wording", () => {
  it("uses singular nouns for one export in one file", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cbi-dead-one-"));
    try {
      fs.writeFileSync(path.join(dir, "used.ts"), "export const used = 1;\nexport const unused = 2;\n");
      fs.writeFileSync(path.join(dir, "main.ts"), 'import { used } from "./used.js";\nconsole.log(used);\n');
      const res = runCli(["--json", "--force"], dir);
      expect(res.status).toBe(0);
      const parsed: unknown = JSON.parse(res.stdout);
      if (!isDeadExportsJson(parsed)) throw new Error("dead-exports --json did not return a dead-exports result");
      expect(parsed.files.map((file) => [file.path, file.deadExports])).toEqual([["used.ts", ["unused"]]]);
      expect(parsed.summary).toBe("1 unused export across 1 file. Consider removing to reduce API surface.");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("describes --limit as a cap on files in CLI help and the MCP schema", async () => {
    const help = spawnSync(process.execPath, [cli, "dead-exports", "--help"], { cwd: repoRoot, encoding: "utf-8" });
    expect(help.stdout).toContain("Max files (default: 20)");
    const mcp = await createFixtureMcp();
    const tool = (await mcp.listToolMetadata()).find((entry) => entry.name === "find_dead_exports");
    expect(JSON.stringify(tool?.inputSchema)).toContain("Max files (default: 20)");
  });
});
