import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { builtCliPath } from "../../tests/helpers/built-cli.js";
import { createTempRepo, removeTempRepos } from "../../tests/helpers/temp-repo.js";
import { operationList } from "../operations/index.js";
import { formatDoctorText, mcpToolsCheck, runDoctor, type DoctorResult } from "./index.js";

const SOURCE = {
  "tsconfig.json": JSON.stringify({ compilerOptions: { target: "ES2022", module: "ES2022" } }),
  "src/a.ts": "import { b } from './b.js';\nexport function a(): number { return b(); }\n",
  "src/b.ts": "export function b(): number { return 2; }\n",
};

const originalArgv1 = process.argv[1];

function useMissingCli(): void {
  process.argv[1] = path.join(os.tmpdir(), "cbi-doctor-no-such-cli.js");
}

function level(result: DoctorResult, id: string): string | undefined {
  return result.checks.find((item) => item.id === id)?.level;
}

function find(result: DoctorResult, id: string): DoctorResult["checks"][number] {
  const found = result.checks.find((item) => item.id === id);
  if (!found) throw new Error(`missing doctor check ${id}`);
  return found;
}

afterEach(() => {
  process.argv[1] = originalArgv1;
  removeTempRepos();
});

describe("runDoctor", () => {
  it("passes every check for a healthy project using the real built CLI", () => {
    const repo = createTempRepo({
      ...SOURCE,
      "package.json": JSON.stringify({ name: "healthy" }),
      "pnpm-lock.yaml": "lockfileVersion: 9\n",
      "AGENTS.md": "# agents\n",
      ".github/workflows/ci.yml": "name: ci\n",
    });
    process.argv[1] = builtCliPath();

    const result = runDoctor(repo.dir, { profile: "ci", agent: "codex" });

    expect(result.checks.map((item) => item.id)).toEqual([
      "runtime.node",
      "package.manager",
      "config.schema",
      "project.typescript",
      "cache.path",
      "graph.build",
      "cli.help",
      "mcp.tools",
      "ci.workflow",
      "agent.instructions",
    ]);
    expect(result.checks.map((item) => item.level)).toEqual(Array(10).fill("pass"));
    expect(result.status).toBe("pass");
    expect(result.profile).toBe("ci");
    expect(result.agent).toBe("codex");
    expect(result.root).toBe(repo.dir);
    expect(result.summary).toBe("Doctor PASS: 0 fail, 0 warn, 10 pass.");
    expect(find(result, "package.manager").evidence).toEqual(["manager=pnpm"]);
    expect(find(result, "config.schema").evidence).toEqual(["config=none"]);
    expect(find(result, "graph.build").evidence).toEqual(["files=2", "dependencies=1"]);
    expect(find(result, "mcp.tools").evidence).toEqual([`registeredOperations=${String(operationList.length)}`]);
    expect(find(result, "cache.path").evidence[0]).toBe(`cacheDir=${path.join(repo.dir, ".codebase-intelligence")}`);
  });

  it("detects each package manager from its lockfile", () => {
    useMissingCli();
    const lockfiles: Array<[string, string]> = [
      ["yarn.lock", "yarn"],
      ["bun.lockb", "bun"],
      ["package-lock.json", "npm"],
    ];
    for (const [lockfile, manager] of lockfiles) {
      const repo = createTempRepo({ ...SOURCE, [lockfile]: "" }, { git: false });
      const result = runDoctor(repo.dir);
      expect(find(result, "package.manager")).toMatchObject({ level: "pass", evidence: [`manager=${manager}`] });
    }
  });

  it("warns with actionable fixes when lockfile, tsconfig, CI and agent files are missing", () => {
    useMissingCli();
    const repo = createTempRepo({ "src/a.ts": "export const a = 1;\n" }, { git: false });

    const result = runDoctor(repo.dir, { profile: "agent", agent: "claude" });

    expect(result.status).toBe("warn");
    expect(find(result, "package.manager")).toMatchObject({
      level: "warn",
      evidence: ["manager=unknown"],
      fix: "Add a lockfile so CI and agents use the same package manager.",
    });
    expect(find(result, "project.typescript")).toMatchObject({
      level: "warn",
      evidence: ["tsconfig.json missing"],
      fix: "Run from a TypeScript project root or add tsconfig.json.",
    });
    expect(find(result, "agent.instructions")).toMatchObject({
      level: "warn",
      evidence: ["agent instructions missing"],
      fix: "Run codebase-intelligence init --agents claude .",
    });
    expect(find(result, "cli.help").level).toBe("warn");
    expect(find(result, "cli.help").fix).toBe("Run pnpm build before using the CLI from source.");
    expect(result.checks.some((item) => item.id === "ci.workflow")).toBe(false);
    const warns = result.checks.filter((item) => item.level === "warn").length;
    expect(result.summary).toBe(`Doctor WARN: 0 fail, ${String(warns)} warn, ${String(result.checks.length - warns)} pass.`);
  });

  it("reports a missing CI workflow for the ci profile and a generic agent fix for the agent profile", () => {
    useMissingCli();
    const repo = createTempRepo(SOURCE, { git: false });

    const ci = runDoctor(repo.dir, { profile: "ci" });
    expect(find(ci, "ci.workflow")).toMatchObject({
      level: "warn",
      evidence: ["workflow missing"],
    });
    expect(find(ci, "ci.workflow").fix).toContain("codebase-intelligence ci . --base origin/main --new-only --format sarif");

    const agent = runDoctor(repo.dir, { profile: "agent" });
    expect(find(agent, "agent.instructions").fix).toBe("Run codebase-intelligence init --all .");
  });

  it("recognises agent instruction files per agent and a CI workflow outside the ci profile", () => {
    useMissingCli();
    const cursor = createTempRepo({ ...SOURCE, ".cursorrules": "rules\n", ".gitlab-ci.yml": "stages: []\n" }, { git: false });
    const cursorResult = runDoctor(cursor.dir, { agent: "cursor" });
    expect(level(cursorResult, "agent.instructions")).toBe("pass");
    expect(level(cursorResult, "ci.workflow")).toBe("pass");

    const claude = createTempRepo({ ...SOURCE, ".claude/CLAUDE.md": "rules\n" }, { git: false });
    expect(level(runDoctor(claude.dir, { agent: "claude" }), "agent.instructions")).toBe("pass");
  });

  it("fails the config check and overall status on an invalid config file", () => {
    useMissingCli();
    const repo = createTempRepo(SOURCE, { git: false, config: { notAKey: true } });

    const result = runDoctor(repo.dir);

    expect(result.status).toBe("fail");
    expect(find(result, "config.schema")).toMatchObject({
      level: "fail",
      fix: "Fix codebase-intelligence config JSON/schema errors.",
      docs: "schema.json",
    });
    expect(find(result, "config.schema").evidence[0]).toContain("Invalid config (codebase-intelligence.json)");
    expect(result.summary).toMatch(/^Doctor FAIL: 1 fail,/);
  });

  it("fails the graph check when the project has no TypeScript files", () => {
    useMissingCli();
    const repo = createTempRepo({ "README.md": "# empty\n" }, { git: false });

    const result = runDoctor(repo.dir);

    expect(find(result, "graph.build")).toMatchObject({
      level: "fail",
      fix: "Run codebase-intelligence overview . --force to inspect parser errors.",
    });
    expect(find(result, "graph.build").evidence[0]).toContain("No TypeScript files found");
    expect(result.status).toBe("fail");
  });
});

describe("mcpToolsCheck", () => {
  it("warns when the registry holds fewer than 20 operations and passes from 20", () => {
    const below = mcpToolsCheck(19);
    expect(below.level).toBe("warn");
    expect(below.evidence).toEqual(["registeredOperations=19"]);
    expect(mcpToolsCheck(20).level).toBe("pass");
  });
});

describe("formatDoctorText", () => {
  it("renders header, summary and per-check evidence, fix and docs lines", () => {
    useMissingCli();
    const repo = createTempRepo({ "src/a.ts": "export const a = 1;\n" }, { git: false });
    const text = formatDoctorText(runDoctor(repo.dir));
    const lines = text.split("\n");

    expect(lines[0]).toBe("Codebase Intelligence Doctor — WARN");
    expect(lines[1]).toMatch(/^Doctor WARN: 0 fail, \d+ warn, \d+ pass\.$/);
    expect(lines).toContain("PASS runtime.node — Node.js runtime");
    expect(lines).toContain("WARN package.manager — Package manager detected");
    expect(lines).toContain("  evidence: manager=unknown");
    expect(lines).toContain("  fix: Add a lockfile so CI and agents use the same package manager.");
    expect(lines).toContain("  docs: README.md#development");
  });
});
