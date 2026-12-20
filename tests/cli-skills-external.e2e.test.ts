import { execFileSync, execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { snapshotRealHome, type HomeSnapshot } from "./helpers/home-guard.js";
import { cli, mkTemp, older, put, repoRoot, run, runJson, shipped, skillAt, snapshotTree } from "./helpers/skills-cli.js";

/**
 * Coexistence with the Vercel `skills` CLI (`npx skills`, verified against
 * skills@1.10.1). Its installs are recognised from its lock files and left to
 * it: a project install writes `skills-lock.json` (version 2) at the repo
 * root, a global install writes `~/.agents/.skill-lock.json` (version 3, or
 * `$XDG_STATE_HOME/skills/.skill-lock.json`). Both keep one canonical copy in
 * `.agents/skills/<name>` and link `.claude/skills/<name>` to it. The fixtures
 * below reproduce those exact on-disk layouts and lock formats; nothing here
 * contacts the network or runs the Vercel CLI.
 */

const SKILL = "codebase-intelligence";
const HASH = "c80ceec304cb50e356b9f29b60dd2f6b977e8fbdc04946db101504823decceb7";

const githubEntry = {
  commit: "d21517961d7aeaed6e019a0a965a729b33faa13b",
  computedHash: HASH,
  skillPath: "skills/codebase-intelligence/SKILL.md",
  source: "bntvllnt/codebase-intelligence",
  sourceType: "github",
};
const localEntry = { computedHash: HASH, source: "../skills-source", sourceType: "local" };
const globalGithubEntry = {
  installedAt: "2026-12-20T01:47:58.378Z",
  skillFolderHash: HASH,
  skillPath: "skills/codebase-intelligence/SKILL.md",
  source: "bntvllnt/codebase-intelligence",
  sourceType: "github",
  sourceUrl: "https://github.com/bntvllnt/codebase-intelligence.git",
  updatedAt: "2026-12-20T01:47:58.378Z",
};

let homeBefore: HomeSnapshot;

beforeAll(() => {
  homeBefore = snapshotRealHome();
  if (!fs.existsSync(cli)) execSync("pnpm build", { cwd: repoRoot, stdio: "inherit" });
}, 120_000);

afterAll(() => {
  expect(snapshotRealHome()).toEqual(homeBefore);
});

describe("skills coexistence with the Vercel skills CLI (e2e)", () => {
  let project: string;
  let home: string;
  let outside: string;

  beforeEach(() => {
    project = mkTemp("ci-skills-ext-proj-");
    home = mkTemp("ci-skills-ext-home-");
    outside = mkTemp("ci-skills-ext-outside-");
    execFileSync("git", ["init", "-q", project]);
  });
  afterEach(() => {
    for (const dir of [project, home, outside]) fs.rmSync(dir, { recursive: true, force: true });
  });

  const lockPath = (): string => path.join(project, "skills-lock.json");
  const writeProjectLock = (entry: Record<string, unknown>, name: string = SKILL): void => {
    fs.writeFileSync(lockPath(), `${JSON.stringify({ skills: { [name]: entry }, version: 2 }, null, 2)}\n`);
  };
  const linkClaude = (base: string): void => {
    fs.mkdirSync(path.join(base, ".claude", "skills"), { recursive: true });
    fs.symlinkSync("../../.agents/skills/codebase-intelligence", path.join(base, ".claude", "skills", SKILL), "dir");
  };
  /** The layout `npx skills add owner/repo --skill codebase-intelligence --agent codex claude-code -y` leaves in a project. */
  const seedProject = (content: string, entry: Record<string, unknown> = githubEntry): void => {
    put(skillAt(project, ".agents"), content);
    linkClaude(project);
    writeProjectLock(entry);
  };
  const seedGlobal = (content: string, lockFile: string = path.join(home, ".agents", ".skill-lock.json")): void => {
    put(skillAt(home, ".agents"), content);
    linkClaude(home);
    fs.mkdirSync(path.dirname(lockFile), { recursive: true });
    fs.writeFileSync(lockFile, `${JSON.stringify({ dismissed: {}, skills: { [SKILL]: globalGithubEntry }, version: 3 }, null, 2)}\n`);
  };

  describe("project scope", () => {
    it("recognises the layout and the lock and reports it as managed by the skills CLI", () => {
      seedProject(older);
      const { result, json } = runJson(["skills", "status"], project, home);
      expect(result.status).toBe(0);
      expect(Object.keys(json)).toEqual(["cliVersion", "command", "scope", "root", "shipped", "targets", "summary", "managedBy", "lockProblem", "fixes", "manualReview"]);
      expect(json.managedBy).toEqual({ tool: "skills-cli", lockFile: lockPath(), sourceType: "github", source: "bntvllnt/codebase-intelligence" });
      expect(json.targets.map((t) => [t.agent, t.state])).toEqual([
        ["agents", "outdated"],
        ["claude", "symlink"],
      ]);
      expect(json.targets[1].entry).toEqual({
        path: path.join(project, ".claude", "skills", SKILL),
        kind: "symlink",
        detail: "../../.agents/skills/codebase-intelligence",
      });
    });

    it("recommends the Vercel update command, never our own upgrade", () => {
      seedProject(older);
      const { json } = runJson(["skills", "status"], project, home);
      expect(json.fixes).toEqual(["npx skills update codebase-intelligence --project --yes"]);

      const fromElsewhere = runJson(["skills", "status", project], outside, home).json;
      expect(fromElsewhere.fixes).toEqual([`cd ${project} && npx skills update codebase-intelligence --project --yes`]);

      const text = run(["skills", "status"], project, home).stdout;
      expect(text).toContain("managed by the skills CLI");
      expect(text).toContain("skills-lock.json");
      expect(text).toContain("Fix: npx skills update codebase-intelligence --project --yes");
      expect(text).not.toContain("Fix: npx codebase-intelligence@canary skills upgrade");
    });

    it("upgrade does not rewrite the managed copy, and the lock is untouched", () => {
      seedProject(older);
      const before = snapshotTree(project);
      const { result, json } = runJson(["skills", "upgrade"], project, home);
      expect(result.status).toBe(0);
      expect(json.targets.map((t) => [t.agent, t.state, t.action])).toEqual([
        ["agents", "outdated", "skipped"],
        ["claude", "symlink", "skipped"],
      ]);
      expect(json.fixes).toEqual(["npx skills update codebase-intelligence --project --yes"]);
      expect(fs.readFileSync(skillAt(project, ".agents"), "utf-8")).toBe(older);
      expect(snapshotTree(project)).toEqual(before);
    });

    it("install does not touch a managed install either", () => {
      seedProject(older);
      const before = snapshotTree(project);
      const { json } = runJson(["skills", "install"], project, home);
      expect(json.targets.map((t) => t.action)).toEqual(["unchanged", "skipped"]);
      expect(snapshotTree(project)).toEqual(before);
    });

    it("does not create a copy next to a managed install", () => {
      writeProjectLock(githubEntry);
      const { json } = runJson(["skills", "install"], project, home);
      expect(json.targets.map((t) => [t.state, t.action])).toEqual([
        ["missing", "skipped"],
        ["missing", "skipped"],
      ]);
      expect(json.fixes).toEqual(["npx skills install"]);
      expect(fs.existsSync(path.join(project, ".agents"))).toBe(false);
      expect(fs.existsSync(path.join(project, ".claude"))).toBe(false);
    });

    it("upgrade --force is the explicit opt-in, still leaves the link and the lock, and says the lock is stale", () => {
      seedProject(older);
      const lockBefore = fs.readFileSync(lockPath(), "utf-8");
      const { result, json } = runJson(["skills", "upgrade", "--force"], project, home);
      expect(result.status).toBe(0);
      expect(json.targets.map((t) => [t.state, t.action])).toEqual([
        ["current", "updated"],
        ["symlink", "skipped"],
      ]);
      expect(fs.readFileSync(skillAt(project, ".agents"), "utf-8")).toBe(shipped.content);
      expect(fs.lstatSync(path.join(project, ".claude", "skills", SKILL)).isSymbolicLink()).toBe(true);
      expect(fs.readFileSync(lockPath(), "utf-8")).toBe(lockBefore);

      const text = run(["skills", "upgrade", "--force"], project, home).stdout;
      expect(text).toContain("skills-lock.json");
    });

    it("warns about the stale lock after a forced rewrite and hands it back with a re-add, which is what resyncs it", () => {
      seedProject(older);
      const text = run(["skills", "upgrade", "--force"], project, home).stdout;
      expect(text).toMatch(/modified/i);
      expect(text).toContain("so `npx skills update` cannot be relied on to restore it.");
      expect(text).not.toContain("up to date");
      expect(text).toContain("To hand it back, re-add it from its source: npx skills add bntvllnt/codebase-intelligence --skill codebase-intelligence --yes");
      expect(text).not.toContain("npx skills update codebase-intelligence");
    });

    it("hands a forced local-source rewrite back with a re-add of the resolved path", () => {
      seedProject(older, localEntry);
      const text = run(["skills", "upgrade", "--force"], project, home).stdout;
      expect(text).toContain(`To hand it back, re-add it from its source: npx skills add ${path.resolve(project, "../skills-source")} --skill codebase-intelligence --yes`);
      expect(text).toContain("so `npx skills update` cannot be relied on to restore it.");
      expect(text).not.toContain("up to date");
    });

    it("names no command after a forced rewrite when the lock records no source", () => {
      seedProject(older, { computedHash: HASH, sourceType: "github" });
      const text = run(["skills", "upgrade", "--force"], project, home).stdout;
      expect(text).toContain("To hand it back, re-add it with the skills CLI from its original source.");
      expect(text).not.toContain("npx skills add");
    });

    it("treats copies made with --copy the same way", () => {
      put(skillAt(project, ".agents"), older);
      put(skillAt(project, ".claude"), older);
      writeProjectLock({ ...githubEntry, installMode: "copy" });
      const { json } = runJson(["skills", "upgrade"], project, home);
      expect(json.targets.map((t) => [t.state, t.action])).toEqual([
        ["outdated", "skipped"],
        ["outdated", "skipped"],
      ]);
      expect(fs.readFileSync(skillAt(project, ".claude"), "utf-8")).toBe(older);
    });

    it("recommends re-adding a local source from its resolved path", () => {
      seedProject(older, localEntry);
      const { json } = runJson(["skills", "status"], project, home);
      expect(json.managedBy).toMatchObject({ sourceType: "local", source: "../skills-source" });
      expect(json.fixes).toEqual([`npx skills add ${path.resolve(project, "../skills-source")} --skill codebase-intelligence --yes`]);
    });

    it("recommends sync for a skill that comes from node_modules", () => {
      seedProject(older, { computedHash: HASH, source: "codebase-intelligence", sourceType: "node_modules" });
      expect(runJson(["skills", "status"], project, home).json.fixes).toEqual(["npx skills sync --yes"]);
    });

    it("is current again, with nothing to fix, once the skills CLI has updated its copy", () => {
      seedProject(older);
      put(skillAt(project, ".agents"), shipped.content);
      const { json } = runJson(["skills", "status"], project, home);
      expect(json.targets.map((t) => t.state)).toEqual(["current", "symlink"]);
      expect(json.managedBy).not.toBeNull();
      expect(json.fixes).toEqual([]);
    });

    it("ignores a lock that has no entry for this skill", () => {
      put(skillAt(project, ".agents"), older);
      writeProjectLock(githubEntry, "some-other-skill");
      const { json } = runJson(["skills", "upgrade", "--agents", "agents"], project, home);
      expect(json.managedBy).toBeNull();
      expect(json.targets[0]).toMatchObject({ state: "current", action: "updated" });
      expect(fs.readFileSync(skillAt(project, ".agents"), "utf-8")).toBe(shipped.content);
    });

    describe("a lock that exists but cannot be understood", () => {
      const asRoot = process.getuid?.() === 0;
      const problemFor = (reason: string): { lockFile: string; reason: string } => ({ lockFile: lockPath(), reason });

      it.each([
        ["is not valid JSON", "{ not json"],
        ["is not a JSON object", "[]"],
        ["has a skills value that is not an object", '{"version":2,"skills":[]}'],
        ["lists codebase-intelligence as something other than an object", '{"version":2,"skills":{"codebase-intelligence":true}}'],
      ])("upgrade leaves an outdated copy alone when the lock %s, and says why", (reason, text) => {
        put(skillAt(project, ".agents"), older);
        fs.writeFileSync(lockPath(), text);

        const { result, json } = runJson(["skills", "upgrade", "--agents", "agents"], project, home);
        expect(result.status).toBe(0);
        expect(json.managedBy).toBeNull();
        expect(json.lockProblem).toEqual(problemFor(reason));
        expect(json.targets[0]).toMatchObject({ state: "outdated", action: "skipped" });
        expect(json.fixes).toEqual([]);
        expect(fs.readFileSync(skillAt(project, ".agents"), "utf-8")).toBe(older);

        const textOut = run(["skills", "upgrade", "--agents", "agents"], project, home).stdout;
        expect(textOut).toContain(`Lock: ${lockPath()} ${reason}`);
        expect(textOut).toContain("--force");
      });

      (asRoot ? it.skip : it)("upgrade leaves the copy alone when the lock is a valid file the user cannot read", () => {
        seedProject(older);
        fs.chmodSync(lockPath(), 0o000);
        try {
          const { result, json } = runJson(["skills", "upgrade", "--agents", "agents"], project, home);
          expect(result.status).toBe(0);
          expect(json.lockProblem).toEqual(problemFor("could not be read (EACCES)"));
          expect(json.targets[0]).toMatchObject({ state: "outdated", action: "skipped" });
          expect(fs.readFileSync(skillAt(project, ".agents"), "utf-8")).toBe(older);
        } finally {
          fs.chmodSync(lockPath(), 0o644);
        }
      });

      it("install does not create a missing copy either", () => {
        fs.writeFileSync(lockPath(), "{ not json");
        const { result, json } = runJson(["skills", "install", "--agents", "agents"], project, home);
        expect(result.status).toBe(0);
        expect(json.targets[0]).toMatchObject({ state: "missing", action: "skipped" });
        expect(fs.existsSync(path.join(project, ".agents"))).toBe(false);
      });

      it("status reports the problem and recommends no command that would be refused", () => {
        put(skillAt(project, ".agents"), older);
        fs.writeFileSync(lockPath(), "{ not json");
        const { json } = runJson(["skills", "status", "--agents", "agents"], project, home);
        expect(json.lockProblem).toEqual(problemFor("is not valid JSON"));
        expect(json.fixes).toEqual([]);
      });

      it("upgrade --force is the explicit override", () => {
        put(skillAt(project, ".agents"), older);
        fs.writeFileSync(lockPath(), "{ not json");
        const { json } = runJson(["skills", "upgrade", "--agents", "agents", "--force"], project, home);
        expect(json.targets[0]).toMatchObject({ state: "current", action: "updated" });
        expect(fs.readFileSync(skillAt(project, ".agents"), "utf-8")).toBe(shipped.content);
      });

      it("reads a lock under the user scope the same way", () => {
        put(skillAt(home, ".agents"), older);
        fs.mkdirSync(path.join(home, ".agents"), { recursive: true });
        fs.writeFileSync(path.join(home, ".agents", ".skill-lock.json"), "{ not json");
        const { json } = runJson(["skills", "upgrade", "--scope", "user", "--agents", "agents"], project, home);
        expect(json.lockProblem).toEqual({ lockFile: path.join(home, ".agents", ".skill-lock.json"), reason: "is not valid JSON" });
        expect(json.targets[0]).toMatchObject({ state: "outdated", action: "skipped" });
      });

      it("doctor warns and names the lock instead of recommending a command that would be skipped", () => {
        put(skillAt(project, ".agents"), older);
        fs.writeFileSync(lockPath(), "{ not json");
        const res = run(["doctor", project, "--json"], project, home);
        const parsed: { checks: Array<{ id: string; level: string; fix?: string; evidence: string[] }> } = JSON.parse(res.stdout);
        const check = parsed.checks.find((c) => c.id === "agent.skill");
        expect(check?.level).toBe("warn");
        expect(check?.evidence).toContain(`project: skills lock ${lockPath()} is not valid JSON`);
        expect(check?.fix).toContain(lockPath());
        expect(check?.fix).toContain("--force");
      });

      it("treats a missing lock file as not managed, and still upgrades", () => {
        put(skillAt(project, ".agents"), older);
        const { json } = runJson(["skills", "upgrade", "--agents", "agents"], project, home);
        expect(json.lockProblem).toBeNull();
        expect(json.targets[0]).toMatchObject({ action: "updated" });
      });
    });

    it("manages nothing without a lock, even with the same layout", () => {
      put(skillAt(project, ".agents"), older);
      linkClaude(project);
      const { json } = runJson(["skills", "upgrade"], project, home);
      expect(json.managedBy).toBeNull();
      expect(json.targets.map((t) => [t.state, t.action])).toEqual([
        ["current", "updated"],
        ["symlink", "skipped"],
      ]);
    });

    it("doctor warns with the Vercel update command", () => {
      fs.writeFileSync(path.join(project, "tsconfig.json"), "{}\n");
      fs.mkdirSync(path.join(project, "src"), { recursive: true });
      fs.writeFileSync(path.join(project, "src", "index.ts"), "export const a = 1;\n");
      seedProject(older);
      const res = run(["doctor", project, "--json"], project, home);
      const parsed: { checks: Array<{ id: string; level: string; fix?: string; evidence: string[] }> } = JSON.parse(res.stdout);
      const check = parsed.checks.find((c) => c.id === "agent.skill");
      expect(check?.level).toBe("warn");
      expect(check?.fix).toBe("npx skills update codebase-intelligence --project --yes");
      expect(check?.evidence).toContain("project/agents: outdated (0.0.1)");
    });
  });

  describe("user scope", () => {
    it("reads ~/.agents/.skill-lock.json and recommends the global update", () => {
      seedGlobal(older);
      const { json } = runJson(["skills", "status", "--scope", "user"], project, home);
      expect(json.managedBy).toEqual({
        tool: "skills-cli",
        lockFile: path.join(home, ".agents", ".skill-lock.json"),
        sourceType: "github",
        source: "bntvllnt/codebase-intelligence",
      });
      expect(json.targets.map((t) => [t.agent, t.state])).toEqual([
        ["agents", "outdated"],
        ["claude", "symlink"],
      ]);
      expect(json.fixes).toEqual(["npx skills update codebase-intelligence --global --yes"]);
    });

    it("upgrade leaves the global install and its lock alone", () => {
      seedGlobal(older);
      const before = snapshotTree(home);
      const { json } = runJson(["skills", "upgrade", "--scope", "user"], project, home);
      expect(json.targets.map((t) => t.action)).toEqual(["skipped", "skipped"]);
      expect(snapshotTree(home)).toEqual(before);
    });

    it("init --skill leaves a managed copy alone", () => {
      put(skillAt(home, ".claude"), older);
      fs.mkdirSync(path.join(home, ".agents"), { recursive: true });
      fs.writeFileSync(
        path.join(home, ".agents", ".skill-lock.json"),
        `${JSON.stringify({ dismissed: {}, skills: { [SKILL]: { ...globalGithubEntry, installMode: "copy" } }, version: 3 }, null, 2)}\n`,
      );
      const { status, stdout } = run(["init", "--agents", "", "--skill", project], project, home);
      expect(status).toBe(0);
      expect(stdout).toContain(`skipped   ${skillAt(home, ".claude")}  (managed by the skills CLI (${path.join(home, ".agents", ".skill-lock.json")}))`);
      expect(fs.readFileSync(skillAt(home, ".claude"), "utf-8")).toBe(older);
    });

    it("follows XDG_STATE_HOME exactly as the skills CLI does", () => {
      const state = path.join(home, "state");
      const xdgLock = path.join(state, "skills", ".skill-lock.json");
      seedGlobal(older, xdgLock);

      const withXdg = runJson(["skills", "status", "--scope", "user"], project, home, { XDG_STATE_HOME: state }).json;
      expect(withXdg.managedBy).toMatchObject({ lockFile: xdgLock });

      const withoutXdg = runJson(["skills", "status", "--scope", "user"], project, home).json;
      expect(withoutXdg.managedBy).toBeNull();
    });

    it("ignores the home lock while XDG_STATE_HOME points elsewhere", () => {
      seedGlobal(older);
      const { json } = runJson(["skills", "status", "--scope", "user"], project, home, { XDG_STATE_HOME: path.join(home, "state") });
      expect(json.managedBy).toBeNull();
    });

    it("does not treat the project lock as the user lock", () => {
      put(skillAt(home, ".agents"), older);
      fs.writeFileSync(path.join(home, "skills-lock.json"), `${JSON.stringify({ skills: { [SKILL]: githubEntry }, version: 2 })}\n`);
      expect(runJson(["skills", "status", "--scope", "user"], project, home).json.managedBy).toBeNull();
    });
  });
});
