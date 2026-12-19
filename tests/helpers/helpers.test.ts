import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { builtCliPath } from "./built-cli.js";
import { createFixtureMcp } from "./mcp.js";
import { getFixturePipeline, resetPipelineCache } from "./pipeline.js";
import { getFixtureSrcPath } from "./fixture-paths.js";
import { buildRepoGraph } from "./repo-graph.js";
import { createTempRepo, removeTempRepos } from "./temp-repo.js";
import { registerOperationTools } from "../../src/mcp/operation-tools.js";

afterEach(() => {
  removeTempRepos();
});

describe("fixture pipeline helper", () => {
  it("builds the real pipeline once and serves the cached result until reset", () => {
    const first = getFixturePipeline();

    expect(getFixturePipeline()).toBe(first);
    expect(first.fixtureSrcPath).toBe(getFixtureSrcPath());
    expect(path.isAbsolute(first.fixtureSrcPath)).toBe(true);
    expect(fs.existsSync(path.join(first.fixtureSrcPath, "index.ts"))).toBe(true);
    expect(first.codebaseGraph.stats.totalFiles).toBe(first.parsedFiles.length);

    resetPipelineCache();
    const rebuilt = getFixturePipeline();

    expect(rebuilt).not.toBe(first);
    expect(rebuilt.codebaseGraph.stats.totalFiles).toBe(first.codebaseGraph.stats.totalFiles);
  });
});

describe("fixture MCP helper", () => {
  it("lists the registered tools with their input schemas", async () => {
    const mcp = await createFixtureMcp(registerOperationTools);

    const names = await mcp.listTools();
    const metadata = await mcp.listToolMetadata();

    expect(names).toContain("codebase_overview");
    expect(names).not.toContain("check");
    expect(metadata.map((tool) => tool.name)).toEqual(names);
    expect(metadata.every((tool) => typeof tool.inputSchema === "object" && tool.inputSchema !== null)).toBe(true);
  });

  it("calls a tool and returns the parsed JSON payload", async () => {
    const mcp = await createFixtureMcp(registerOperationTools);

    const payload = await mcp.callTool("codebase_overview");

    expect(payload.totalFiles).toBe(getFixturePipeline().codebaseGraph.stats.totalFiles);
  });

  it("flags invalid tool input as an error without throwing", async () => {
    const mcp = await createFixtureMcp(registerOperationTools);

    const result = await mcp.callToolWithMeta("find_hotspots", { metric: "bad" });

    expect(result.isError).toBe(true);
    expect(result.payload).toHaveProperty("error");
  });
});

describe("temp repo helper", () => {
  it("creates a real git repository with a base commit and tracks it for cleanup", () => {
    const repo = createTempRepo({ "src/a.ts": "export const a = 1;\n" }, { config: { rules: {} } });

    expect(fs.existsSync(path.join(repo.dir, ".git"))).toBe(true);
    expect(repo.git("log", "--format=%s")).toBe("base");
    expect(repo.git("ls-files").split("\n")).toEqual(["codebase-intelligence.json", "src/a.ts"]);

    repo.write("src/b.ts", "export const b = 2;\n");
    const sha = repo.commit("add b");
    expect(sha).toBe(repo.git("rev-parse", "HEAD"));
    expect(repo.git("log", "--format=%s").split("\n")).toEqual(["add b", "base"]);

    removeTempRepos();
    expect(fs.existsSync(repo.dir)).toBe(false);
  });

  it("can skip git entirely", () => {
    const repo = createTempRepo({ "src/a.ts": "export const a = 1;\n" }, { git: false });

    expect(fs.existsSync(path.join(repo.dir, ".git"))).toBe(false);
    expect(buildRepoGraph(repo.dir).stats.totalFiles).toBe(1);
  });

  it("surfaces the loader error for a project without TypeScript", () => {
    const repo = createTempRepo({ "README.md": "# none\n" }, { git: false });

    expect(() => buildRepoGraph(repo.dir)).toThrow(/No TypeScript files found/);
  });
});

describe("built CLI helper", () => {
  it("returns the path of the built entry point", () => {
    const cli = builtCliPath();

    expect(path.basename(cli)).toBe("cli.js");
    expect(fs.existsSync(cli)).toBe(true);
  });
});
