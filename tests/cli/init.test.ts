import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { registerInit } from "../../src/cli/commands/init.js";
import { cliRunner, createFixtureRepo, parseJsonObject, type FixtureRepo } from "./harness.js";

const runCommand = cliRunner([registerInit]);

const repos: FixtureRepo[] = [];
let fakeHome: string;

/**
 * Every test runs with os.homedir() pointing at a throwaway stand-in that already holds a
 * sentinel skill file. If any code path falls back to the operating-system home (as it did
 * before the CLI took its home directory from the injected environment), it lands here,
 * never in the real home, and the sentinel check below fails the test.
 */
const SENTINEL = "sentinel: must never be overwritten by a test\n";
let standInHome: string;
let sentinelFile: string;

function freshRepo(): FixtureRepo {
  const repo = createFixtureRepo();
  repos.push(repo);
  return repo;
}

beforeAll(() => {
  fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), "cbi-cli-home-"));
});

afterAll(() => {
  fs.rmSync(fakeHome, { recursive: true, force: true });
});

beforeEach(() => {
  standInHome = fs.mkdtempSync(path.join(os.tmpdir(), "cbi-cli-os-home-"));
  sentinelFile = path.join(standInHome, ".claude", "skills", "codebase-intelligence", "SKILL.md");
  fs.mkdirSync(path.dirname(sentinelFile), { recursive: true });
  fs.writeFileSync(sentinelFile, SENTINEL);
  vi.spyOn(os, "homedir").mockReturnValue(standInHome);
});

afterEach(() => {
  vi.restoreAllMocks();
  try {
    expect(fs.readFileSync(sentinelFile, "utf-8")).toBe(SENTINEL);
  } finally {
    fs.rmSync(standInHome, { recursive: true, force: true });
    for (const repo of repos.splice(0)) repo.cleanup();
  }
});

describe("init", () => {
  it("--agents writes only the chosen instruction files and --json reports them", async () => {
    const repo = freshRepo();
    const run = await runCommand(["init", repo.root, "--agents", "claude", "--json"]);
    expect(run.exitCode).toBe(0);
    const json = parseJsonObject(run.stdout);
    expect(json).toMatchObject({ repoFiles: [{ path: "CLAUDE.md", action: "created" }], gitignore: null, skill: null });
    expect(json).toHaveProperty("cache");
    expect(fs.readFileSync(path.join(repo.root, "CLAUDE.md"), "utf-8")).toContain("Codebase Intelligence");
    expect(fs.existsSync(path.join(repo.root, "AGENTS.md"))).toBe(false);
  });

  it("is idempotent: a second run leaves the files unchanged", async () => {
    const repo = freshRepo();
    await runCommand(["init", repo.root, "--agents", "claude", "--json"]);
    const again = await runCommand(["init", repo.root, "--agents", "claude", "--json"]);
    expect(parseJsonObject(again.stdout)).toMatchObject({ repoFiles: [{ path: "CLAUDE.md", action: "unchanged" }] });
  });

  it("--all --gitignore prints the text report with every agent file and the ignore entry", async () => {
    const repo = freshRepo();
    const run = await runCommand(["init", repo.root, "--all", "--gitignore"]);
    expect(run.exitCode).toBe(0);
    expect(run.stdout).toContain(`Repo instruction files (${repo.root}):`);
    expect(run.stdout).toContain("created   AGENTS.md");
    expect(run.stdout).toContain("created   GEMINI.md");
    expect(run.stdout).toContain("Git ignore:\n  created   .gitignore");
    expect(run.stdout).toContain("Re-run anytime — writes are idempotent (managed blocks only).");
    expect(fs.readFileSync(path.join(repo.root, ".gitignore"), "utf-8")).toContain(".codebase-intelligence/");
  });

  it("--gitignore with --json reports the cache facts as updated", async () => {
    const repo = freshRepo();
    const run = await runCommand(["init", repo.root, "--agents", "claude", "--gitignore", "--json"]);
    expect(parseJsonObject(run.stdout)).toMatchObject({
      gitignore: { path: ".gitignore", action: "created" },
      cache: { gitignoreUpdated: true },
    });
  });

  it("--yes writes the default agents without prompting", async () => {
    const repo = freshRepo();
    const run = await runCommand(["init", repo.root, "--yes"], { interactive: true });
    expect(run.exitCode).toBe(0);
    expect(run.stdout).toContain("created   AGENTS.md");
    expect(run.stdout).toContain("created   CLAUDE.md");
    expect(run.stdout).not.toContain("GEMINI.md");
  });

  it("asks which targets to set up when interactive, and uses the preselection without a keyboard", async () => {
    const repo = freshRepo();
    const run = await runCommand(["init", repo.root], { interactive: true });
    expect(run.exitCode).toBe(0);
    expect(run.stdout).toContain("created   AGENTS.md");
    expect(run.stdout).toContain("created   CLAUDE.md");
  });

  it("--agents with no agents and nothing else selected does nothing", async () => {
    const repo = freshRepo();
    const run = await runCommand(["init", repo.root, "--agents", ""]);
    expect(run.exitCode).toBe(0);
    expect(run.stdout).toBe("Nothing selected — nothing to do.\n");
    expect(fs.existsSync(path.join(repo.root, "CLAUDE.md"))).toBe(false);
  });

  it("--skill installs the global skill into the user's Claude skills directory", async () => {
    const repo = freshRepo();
    const run = await runCommand(["init", repo.root, "--agents", "claude", "--skill"], { homeDir: fakeHome });
    expect(run.exitCode).toBe(0);
    const skillFile = path.join(fakeHome, ".claude", "skills", "codebase-intelligence", "SKILL.md");
    expect(run.stdout).toContain(`Global skill:\n  `);
    expect(run.stdout).toContain(skillFile);
    expect(fs.existsSync(skillFile)).toBe(true);
  });

  it("--skill with --json reports the skill outcome", async () => {
    const repo = freshRepo();
    const run = await runCommand(["init", repo.root, "--agents", "claude", "--skill", "--json"], { homeDir: fakeHome });
    expect(parseJsonObject(run.stdout)).toMatchObject({
      skill: { path: path.join(fakeHome, ".claude", "skills", "codebase-intelligence", "SKILL.md") },
    });
  });

  it("rejects unknown agents with exit 2 and lists the available ones", async () => {
    const repo = freshRepo();
    const run = await runCommand(["init", repo.root, "--agents", "claude,bogus"]);
    expect(run.exitCode).toBe(2);
    expect(run.stderr).toBe("Error: Unknown agents: bogus. Available: agents, claude, cursor, copilot, gemini, aider\n");
    expect(run.stdout).toBe("");
    expect(fs.existsSync(path.join(repo.root, "CLAUDE.md"))).toBe(false);
  });

  it("rejects a path that does not exist with exit 1", async () => {
    const run = await runCommand(["init", "/nonexistent/path", "--agents", "claude"]);
    expect(run.exitCode).toBe(1);
    expect(run.stderr).toBe("Error: Path does not exist: /nonexistent/path\n");
    expect(run.stdout).toBe("");
  });
});

describe("init: choosing targets interactively", () => {
  it("offers the default agents and the skill choice, and writes what the user picks", async () => {
    const repo = freshRepo();
    const offered: { agents: readonly string[]; skill: boolean }[] = [];
    const run = await runCommand(["init", repo.root], {
      interactive: true,
      prompt: (agents, skill) => {
        offered.push({ agents, skill });
        return Promise.resolve({ agents: ["cursor"], skill: false });
      },
    });
    expect(run.exitCode).toBe(0);
    expect(offered).toEqual([{ agents: ["agents", "claude"], skill: false }]);
    expect(run.stdout).toContain("created   .cursor/rules/codebase-intelligence.mdc");
    expect(fs.existsSync(path.join(repo.root, "AGENTS.md"))).toBe(false);
  });

  it("writes nothing when the user cancels", async () => {
    const repo = freshRepo();
    const run = await runCommand(["init", repo.root], { interactive: true, prompt: () => Promise.resolve(null) });
    expect(run.exitCode).toBe(0);
    expect(run.stdout).toBe("Cancelled — nothing written.\n");
    expect(fs.existsSync(path.join(repo.root, "AGENTS.md"))).toBe(false);
    expect(fs.existsSync(path.join(repo.root, "CLAUDE.md"))).toBe(false);
  });

  it("does nothing when the user unticks everything", async () => {
    const repo = freshRepo();
    const run = await runCommand(["init", repo.root], {
      interactive: true,
      prompt: () => Promise.resolve({ agents: [], skill: false }),
    });
    expect(run.stdout).toBe("Nothing selected — nothing to do.\n");
  });

  it("does not ask when --json is given", async () => {
    const repo = freshRepo();
    const run = await runCommand(["init", repo.root, "--json"], {
      interactive: true,
      prompt: () => Promise.reject(new Error("must not prompt")),
    });
    expect(run.exitCode).toBe(0);
    expect(parseJsonObject(run.stdout)).toHaveProperty("repoFiles");
  });

  it("with no agents but --skill, reports only the skill", async () => {
    const repo = freshRepo();
    const run = await runCommand(["init", repo.root, "--agents", "", "--skill"], { homeDir: fakeHome });
    expect(run.exitCode).toBe(0);
    expect(run.stdout).not.toContain("Repo instruction files");
    expect(run.stdout).toContain("Global skill:");
  });

  it("installs the skill into a per-run temp home, not the operating-system home, when no home is given", async () => {
    const repo = freshRepo();
    const run = await runCommand(["init", repo.root, "--agents", "claude", "--skill", "--json"]);
    expect(run.exitCode).toBe(0);
    const skillPath = z.object({ skill: z.object({ path: z.string() }) }).parse(parseJsonObject(run.stdout)).skill.path;
    expect(skillPath.startsWith(os.tmpdir())).toBe(true);
    expect(skillPath.startsWith(standInHome)).toBe(false);
    expect(fs.existsSync(skillPath)).toBe(false);
  });

  it("does not resolve a home directory when the skill is not requested", async () => {
    const repo = freshRepo();
    const homeDirCalls: string[] = [];
    const run = await runCommand(["init", repo.root, "--agents", "claude"], {
      homeDir: path.join(fakeHome, "unused"),
      onHomeDir: (home) => homeDirCalls.push(home),
    });
    expect(run.exitCode).toBe(0);
    expect(homeDirCalls).toEqual([]);
  });

  it("does not allocate the harness temp home when the skill is not requested", async () => {
    const repo = freshRepo();
    const mkdtemp = vi.spyOn(fs, "mkdtempSync");
    const run = await runCommand(["init", repo.root, "--agents", "claude"]);
    expect(run.exitCode).toBe(0);
    expect(mkdtemp.mock.calls.filter(([prefix]) => prefix.includes("cbi-cli-home-"))).toHaveLength(0);
  });
});
