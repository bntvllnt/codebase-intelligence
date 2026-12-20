import { execFileSync, execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { snapshotRealHome, type HomeSnapshot } from "./helpers/home-guard.js";
import { modeBitsApply } from "./helpers/permissions.js";
import {
  cli,
  customized,
  legacy,
  mkTemp,
  older,
  put,
  repoRoot,
  run,
  runFix,
  runJson,
  shipped,
  skillAt,
  snapshotTree,
} from "./helpers/skills-cli.js";

/**
 * Regression tests for the write-safety, input and recommendation bugs found
 * in review: parent symlinks, duplicate agents, non-git paths, dangling links,
 * recommendation commands that must work as printed, and the user-scope
 * migration from the skill `init --skill` used to embed.
 */

const STACK_FRAME = /\n\s+at /;

let homeBefore: HomeSnapshot;

beforeAll(() => {
  homeBefore = snapshotRealHome();
  if (!fs.existsSync(cli)) execSync("pnpm build", { cwd: repoRoot, stdio: "inherit" });
}, 120_000);

afterAll(() => {
  expect(snapshotRealHome()).toEqual(homeBefore);
});

describe("skills safety (e2e)", () => {
  let project: string;
  let home: string;
  let outside: string;
  let bin: string;

  beforeEach(() => {
    project = mkTemp("ci-skills-safe-proj-");
    home = mkTemp("ci-skills-safe-home-");
    outside = mkTemp("ci-skills-safe-outside-");
    bin = mkTemp("ci-skills-safe-bin-");
    execFileSync("git", ["init", "-q", project]);
  });
  afterEach(() => {
    for (const dir of [project, home, outside, bin]) fs.rmSync(dir, { recursive: true, force: true });
  });

  describe("parents are guarded before any write", () => {
    interface Layout {
      name: string;
      agentDir: ".agents" | ".claude";
      agent: "agents" | "claude";
      link: string[];
      kind: string;
      build: () => string;
    }
    const layouts: Layout[] = [
      {
        name: ".agents is a link to an empty directory",
        agentDir: ".agents",
        agent: "agents",
        link: [".agents"],
        kind: "symlink-without-skill",
        build: () => {
          fs.symlinkSync(outside, path.join(project, ".agents"), "dir");
          return outside;
        },
      },
      {
        name: ".claude is a link to an empty directory",
        agentDir: ".claude",
        agent: "claude",
        link: [".claude"],
        kind: "symlink-without-skill",
        build: () => {
          fs.symlinkSync(outside, path.join(project, ".claude"), "dir");
          return outside;
        },
      },
      {
        name: ".agents/skills is a link to an empty directory",
        agentDir: ".agents",
        agent: "agents",
        link: [".agents", "skills"],
        kind: "symlink-without-skill",
        build: () => {
          fs.mkdirSync(path.join(project, ".agents"));
          fs.symlinkSync(outside, path.join(project, ".agents", "skills"), "dir");
          return outside;
        },
      },
      {
        name: "the codebase-intelligence directory is a link to an empty directory",
        agentDir: ".agents",
        agent: "agents",
        link: [".agents", "skills", "codebase-intelligence"],
        kind: "symlink-without-skill",
        build: () => {
          fs.mkdirSync(path.join(project, ".agents", "skills"), { recursive: true });
          fs.symlinkSync(outside, path.join(project, ".agents", "skills", "codebase-intelligence"), "dir");
          return outside;
        },
      },
      {
        name: ".agents is a dangling link",
        agentDir: ".agents",
        agent: "agents",
        link: [".agents"],
        kind: "dangling-symlink",
        build: () => {
          fs.symlinkSync(path.join(outside, "missing"), path.join(project, ".agents"), "dir");
          return outside;
        },
      },
      {
        name: ".claude is a link to itself",
        agentDir: ".claude",
        agent: "claude",
        link: [".claude"],
        kind: "symlink-loop",
        build: () => {
          fs.symlinkSync(".claude", path.join(project, ".claude"), "dir");
          return outside;
        },
      },
      {
        name: ".agents is a link to a directory that holds an outdated skill",
        agentDir: ".agents",
        agent: "agents",
        link: [".agents"],
        kind: "symlink",
        build: () => {
          put(skillAt(outside), older);
          fs.symlinkSync(outside, path.join(project, ".agents"), "dir");
          return outside;
        },
      },
    ];

    it.each(layouts)("never writes through: $name", ({ agent, link, kind, build }) => {
      build();
      const linkPath = path.join(project, ...link);
      const linkTarget = fs.readlinkSync(linkPath);
      const before = snapshotTree(outside);

      for (const args of [["install"], ["upgrade"], ["upgrade", "--force"], ["status"]]) {
        const { result, json } = runJson(["skills", ...args, "--agents", agent], project, home);
        expect(result.status, `${args.join(" ")}: ${result.stderr}`).toBe(0);
        expect(result.stderr).not.toMatch(STACK_FRAME);
        expect(json.targets[0].state).toBe("symlink");
        expect(json.targets[0].entry).toEqual({ path: linkPath, kind, detail: linkTarget });
        if (args[0] !== "status") expect(json.targets[0].action).toBe("skipped");
      }

      expect(snapshotTree(outside)).toEqual(before);
      expect(fs.lstatSync(linkPath).isSymbolicLink()).toBe(true);
      expect(fs.readlinkSync(linkPath)).toBe(linkTarget);
    });

    it("never creates the missing target of a dangling link", () => {
      fs.symlinkSync(path.join(outside, "missing"), path.join(project, ".agents"), "dir");
      run(["skills", "install", "--agents", "agents"], project, home);
      run(["skills", "upgrade", "--agents", "agents", "--force"], project, home);
      expect(fs.existsSync(path.join(outside, "missing"))).toBe(false);
      expect(fs.readdirSync(outside)).toEqual([]);
    });

    it("protects a dangling SKILL.md link inside a real directory", () => {
      const file = skillAt(project, ".claude");
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.symlinkSync(path.join(outside, "gone.md"), file);
      const { result, json } = runJson(["skills", "upgrade", "--agents", "claude", "--force"], project, home);
      expect(result.status).toBe(0);
      expect(json.targets[0]).toMatchObject({ state: "symlink", action: "skipped", entry: { path: file, kind: "dangling-symlink" } });
      expect(fs.existsSync(path.join(outside, "gone.md"))).toBe(false);
    });

    it("keeps the other targets working when one parent is a link", () => {
      fs.symlinkSync(outside, path.join(project, ".agents"), "dir");
      const { json } = runJson(["skills", "install"], project, home);
      expect(json.targets.map((t) => [t.agent, t.state, t.action])).toEqual([
        ["agents", "symlink", "skipped"],
        ["claude", "current", "created"],
      ]);
      expect(fs.readFileSync(skillAt(project, ".claude"), "utf-8")).toBe(shipped.content);
      expect(fs.readdirSync(outside)).toEqual([]);
    });

    it("init --skill does not write through a linked ~/.claude", () => {
      fs.symlinkSync(outside, path.join(home, ".claude"), "dir");
      const before = snapshotTree(outside);
      const { status, stdout, stderr } = run(["init", "--agents", "", "--skill", project], project, home);
      expect(status).toBe(0);
      expect(stderr).not.toMatch(STACK_FRAME);
      expect(stdout).toContain(`skipped   ${skillAt(home, ".claude")}  (${path.join(home, ".claude")} links to ${JSON.stringify(outside)}, which has no skill; left alone)`);
      expect(snapshotTree(outside)).toEqual(before);
      expect(fs.lstatSync(path.join(home, ".claude")).isSymbolicLink()).toBe(true);
    });

    it("replaces files through a temp file and leaves nothing behind", () => {
      run(["skills", "install"], project, home);
      put(skillAt(project, ".agents"), older);
      run(["skills", "upgrade"], project, home);
      for (const agent of [".agents", ".claude"] as const) {
        expect(fs.readdirSync(path.dirname(skillAt(project, agent)))).toEqual(["SKILL.md"]);
        expect(fs.readFileSync(skillAt(project, agent), "utf-8")).toBe(shipped.content);
      }
    });

    it("keeps a customized copy intact next to a guarded parent", () => {
      put(skillAt(project, ".claude"), customized);
      fs.symlinkSync(outside, path.join(project, ".agents"), "dir");
      run(["skills", "upgrade", "--force"], project, home);
      expect(fs.readdirSync(outside)).toEqual([]);
      expect(fs.readFileSync(skillAt(project, ".claude"), "utf-8")).toBe(shipped.content);

      put(skillAt(project, ".claude"), customized);
      run(["skills", "upgrade"], project, home);
      expect(fs.readFileSync(skillAt(project, ".claude"), "utf-8")).toBe(customized);
    });
  });

  describe("duplicate agents", () => {
    it.each([["agents,agents"], ["agents, agents"], ["claude,agents,claude,agents"]])("--agents %s writes each target once and never throws", (list) => {
      const { result, json } = runJson(["skills", "install", "--agents", list], project, home);
      expect(result.status).toBe(0);
      expect(result.stderr).toBe("");
      expect(json.targets.map((t) => [t.agent, t.action])).toEqual(
        list.startsWith("claude")
          ? [
              ["claude", "created"],
              ["agents", "created"],
            ]
          : [["agents", "created"]],
      );
      expect(fs.readFileSync(skillAt(project, ".agents"), "utf-8")).toBe(shipped.content);
    });

    it("de-duplicates for status and upgrade too", () => {
      put(skillAt(project, ".agents"), older);
      expect(runJson(["skills", "status", "--agents", "agents,agents"], project, home).json.targets).toHaveLength(1);
      const { result, json } = runJson(["skills", "upgrade", "--agents", "agents,agents"], project, home);
      expect(result.status).toBe(0);
      expect(json.targets).toHaveLength(1);
      expect(json.summary).toEqual({ created: 0, updated: 1, unchanged: 0, skipped: 0, failed: 0 });
    });

    it("never shows a stack trace for invalid input", () => {
      for (const args of [
        ["skills", "status", "--agents", "agents,nope"],
        ["skills", "bogus"],
        ["skills", "status", "--scope", "everywhere"],
        ["skills", "status", path.join(project, "missing-dir")],
      ]) {
        const { status, stderr } = run(args, project, home);
        expect(status).toBe(2);
        expect(stderr).toMatch(/^Error: /);
        expect(stderr).not.toMatch(STACK_FRAME);
        expect(stderr).not.toContain("Fatal");
      }
    });
  });

  describe("a write that fails", () => {
    const refused = modeBitsApply();
    const claudeDir = (): string => path.join(project, ".claude");
    const lockDir = (): void => {
      fs.mkdirSync(claudeDir());
      fs.chmodSync(claudeDir(), 0o555);
    };
    afterEach(() => {
      if (fs.existsSync(claudeDir())) fs.chmodSync(claudeDir(), 0o755);
    });

    it("--json still prints one result per target and names the failure when the write is refused, and prints no failure when it is allowed", () => {
      lockDir();
      const result = run(["skills", "install", project, "--json"], project, home);
      const json = JSON.parse(result.stdout) as {
        targets: Array<{ agent: string; action: string; state: string; error: string | null }>;
        summary: Record<string, number>;
      };
      const byAgent = Object.fromEntries(json.targets.map((t) => [t.agent, t]));
      expect(byAgent.agents).toMatchObject({ action: "created", state: "current", error: null });
      expect(fs.readFileSync(skillAt(project, ".agents"), "utf-8")).toBe(shipped.content);
      expect(result.stderr).not.toMatch(STACK_FRAME);
      if (refused) {
        expect(result.status).toBe(1);
        expect(byAgent.claude).toMatchObject({ action: "failed", state: "missing" });
        expect(byAgent.claude.error).toMatch(/EACCES/);
        expect(json.summary).toEqual({ created: 1, updated: 0, unchanged: 0, skipped: 0, failed: 1 });
        expect(fs.existsSync(skillAt(project, ".claude"))).toBe(false);
        expect(result.stderr).toMatch(/^Error: 1 target could not be written/);
      } else {
        expect(result.status).toBe(0);
        expect(byAgent.claude).toMatchObject({ action: "created", state: "current", error: null });
        expect(json.summary).toEqual({ created: 2, updated: 0, unchanged: 0, skipped: 0, failed: 0 });
        expect(fs.readFileSync(skillAt(project, ".claude"), "utf-8")).toBe(shipped.content);
        expect(result.stderr).toBe("");
      }
    });

    it("text output lists the failed target with its error and exits 1 when the write is refused, and lists it as created when it is allowed", () => {
      lockDir();
      const { status, stdout, stderr } = run(["skills", "install", project], project, home);
      expect(stdout).toMatch(new RegExp(`created\\s+agents\\s+${skillAt(project, ".agents")}`));
      if (refused) {
        expect(status).toBe(1);
        expect(stdout).toMatch(new RegExp(`failed\\s+claude\\s+${skillAt(project, ".claude")}\\s+\\(EACCES`));
        expect(stderr).toMatch(/^Error: 1 target could not be written/);
      } else {
        expect(status).toBe(0);
        expect(stdout).toMatch(new RegExp(`created\\s+claude\\s+${skillAt(project, ".claude")}`));
        expect(stderr).toBe("");
      }
    });

    it("upgrade reports a failed replacement and keeps the old copy when the write is refused, and replaces the copy when it is allowed", () => {
      put(skillAt(project, ".claude"), older);
      const folder = path.dirname(skillAt(project, ".claude"));
      fs.chmodSync(folder, 0o555);
      try {
        const { result, json } = runJson(["skills", "upgrade", project], project, home);
        expect(result.status).toBe(refused ? 1 : 0);
        expect(json.targets.map((t) => [t.agent, t.action])).toEqual([
          ["agents", "unchanged"],
          ["claude", refused ? "failed" : "updated"],
        ]);
        expect(fs.readFileSync(skillAt(project, ".claude"), "utf-8")).toBe(refused ? older : shipped.content);
      } finally {
        fs.chmodSync(folder, 0o755);
      }
    });

    it("exits 0 and reports no failure when every write succeeds", () => {
      const { result, json } = runJson(["skills", "install", project], project, home);
      expect(result.status).toBe(0);
      expect(result.stderr).toBe("");
      expect(json.summary).toMatchObject({ created: 2, failed: 0 });
    });
  });

  describe("an explicit directory that is not a git repository", () => {
    let plain: string;
    beforeEach(() => {
      plain = mkTemp("ci-skills-plain-");
    });
    afterEach(() => {
      fs.rmSync(plain, { recursive: true, force: true });
    });

    it("is used as the project root, never silently falling back to user scope", () => {
      const before = snapshotTree(home);
      const { result, json } = runJson(["skills", "install", plain], outside, home);
      expect(result.status).toBe(0);
      expect(json.scope).toBe("project");
      expect(json.root).toBe(plain);
      expect(json.targets.map((t) => t.path)).toEqual([skillAt(plain, ".agents"), skillAt(plain, ".claude")]);
      expect(fs.readFileSync(skillAt(plain, ".agents"), "utf-8")).toBe(shipped.content);
      expect(snapshotTree(home)).toEqual(before);
      expect(fs.readdirSync(home)).toEqual([]);
    });

    it("applies to status, upgrade and the current directory", () => {
      const status = runJson(["skills", "status", plain], outside, home).json;
      expect(status).toMatchObject({ scope: "project", root: plain });

      const cwdStatus = runJson(["skills", "status"], plain, home).json;
      expect(cwdStatus).toMatchObject({ scope: "project", root: plain });

      put(skillAt(plain, ".claude"), older);
      const upgraded = runJson(["skills", "upgrade", plain, "--agents", "claude"], outside, home).json;
      expect(upgraded.targets[0]).toMatchObject({ action: "updated", state: "current" });
      expect(fs.readdirSync(home)).toEqual([]);
    });

    it("uses the given directory itself, not a parent, when nested", () => {
      const nested = path.join(plain, "a", "b");
      fs.mkdirSync(nested, { recursive: true });
      const { json } = runJson(["skills", "status", nested], outside, home);
      expect(json).toMatchObject({ scope: "project", root: nested });
    });

    it("still reaches user scope when asked", () => {
      const { json } = runJson(["skills", "status", plain, "--scope", "user"], outside, home);
      expect(json).toMatchObject({ scope: "user", root: home });
    });

    it("still walks up to the repo root inside a repo", () => {
      const nested = path.join(project, "packages", "app");
      fs.mkdirSync(nested, { recursive: true });
      expect(runJson(["skills", "status", nested], outside, home).json.root).toBe(project);
    });
  });

  describe("a git repository in the home directory (a dotfiles repo)", () => {
    let proj: string;
    beforeEach(() => {
      execFileSync("git", ["init", "-q", home]);
      proj = path.join(home, "work", "proj");
      fs.mkdirSync(proj, { recursive: true });
    });

    it("is not the project root: the given directory is, and nothing lands in the home directory", () => {
      const { result, json } = runJson(["skills", "install", proj], outside, home);
      expect(result.status).toBe(0);
      expect(json).toMatchObject({ scope: "project", root: proj });
      expect(fs.readFileSync(skillAt(proj, ".agents"), "utf-8")).toBe(shipped.content);
      expect(fs.readFileSync(skillAt(proj, ".claude"), "utf-8")).toBe(shipped.content);
      expect(fs.existsSync(path.join(home, ".agents"))).toBe(false);
      expect(fs.existsSync(path.join(home, ".claude"))).toBe(false);
    });

    it("also holds for status, from inside the directory, and for a nested path", () => {
      expect(runJson(["skills", "status"], proj, home).json.root).toBe(proj);
      const nested = path.join(proj, "packages", "app");
      fs.mkdirSync(nested, { recursive: true });
      expect(runJson(["skills", "status", nested], outside, home).json.root).toBe(nested);
    });

    it("still finds a repository that sits below the home directory", () => {
      const repo = path.join(home, "work", "repo");
      fs.mkdirSync(path.join(repo, "src"), { recursive: true });
      execFileSync("git", ["init", "-q", repo]);
      expect(runJson(["skills", "status", path.join(repo, "src")], outside, home).json.root).toBe(repo);
    });

    it("gives doctor the same project root, so its fix does not name the home directory", () => {
      const res = run(["doctor", proj, "--json"], proj, home);
      const check = (JSON.parse(res.stdout) as { checks: Array<{ id: string; fix?: string }> }).checks.find((c) => c.id === "agent.skill");
      expect(check?.fix).toBeDefined();
      expect(check?.fix).not.toContain(home);
    });
  });

  describe("recommended commands work exactly as printed", () => {
    const fixesOf = (...args: string[]): string[] => runJson(["skills", "status", ...args], project, home).json.fixes;

    it("recommends nothing when every target is current, edited or a live link", () => {
      expect(fixesOf()).toEqual(["npx codebase-intelligence@canary skills install --scope project --agents agents,claude"]);
      run(["skills", "install"], project, home);
      expect(fixesOf()).toEqual([]);

      put(skillAt(project, ".claude"), customized);
      expect(fixesOf()).toEqual([]);
      expect(run(["skills", "status"], project, home).stdout).toContain("skills upgrade --force");
    });

    it("targets only the agents that need it, in the scope and path asked for", () => {
      run(["skills", "install"], project, home);
      put(skillAt(project, ".claude"), older);
      expect(fixesOf()).toEqual(["npx codebase-intelligence@canary skills upgrade --scope project --agents claude"]);

      const fromElsewhere = runJson(["skills", "status", project], outside, home).json.fixes;
      expect(fromElsewhere).toEqual([`npx codebase-intelligence@canary skills upgrade ${project} --scope project --agents claude`]);
    });

    it("repairs a project from another directory without touching anything else", () => {
      put(skillAt(project, ".claude"), older);
      const homeBefore = snapshotTree(home);
      const outsideBefore = snapshotTree(outside);

      const { fixes } = runJson(["skills", "status", project], outside, home).json;
      expect(fixes.length).toBeGreaterThan(0);
      for (const fix of fixes) {
        const res = runFix(fix, outside, home, bin);
        expect(res.status, `${fix}\n${res.stderr}`).toBe(0);
      }

      const after = runJson(["skills", "status", project], outside, home).json;
      expect(after.targets.map((t) => t.state)).toEqual(["current", "current"]);
      expect(after.fixes).toEqual([]);
      expect(snapshotTree(home)).toEqual(homeBefore);
      expect(snapshotTree(outside)).toEqual(outsideBefore);
    });

    it("targets user scope without a path", () => {
      const { fixes } = runJson(["skills", "status", "--scope", "user", project], outside, home).json;
      expect(fixes).toEqual(["npx codebase-intelligence@canary skills install --scope user --agents agents,claude"]);
      const res = runFix(fixes[0], outside, home, bin);
      expect(res.status).toBe(0);
      expect(fs.readFileSync(skillAt(home, ".claude"), "utf-8")).toBe(shipped.content);
      expect(fs.existsSync(path.join(project, ".claude"))).toBe(false);
    });

    it("never recommends a command for a blocked or linked target, and says why", () => {
      fs.writeFileSync(path.join(project, ".claude"), "not a directory\n");
      fs.symlinkSync(outside, path.join(project, ".agents"), "dir");
      const { json } = runJson(["skills", "status"], project, home);
      expect(json.targets.map((t) => [t.state, t.entry?.kind])).toEqual([
        ["symlink", "symlink-without-skill"],
        ["blocked", "unexpected-type"],
      ]);
      expect(json.fixes).toEqual([]);

      const text = run(["skills", "status"], project, home).stdout;
      expect(text).toContain(path.join(project, ".claude"));
      expect(text).toMatch(/is not a directory; left alone/);
      expect(text).toMatch(/links to .* which has no skill/);
      expect(text).not.toContain("Fix:");
    });

    it("says which type was expected where an unexpected entry sits", () => {
      fs.writeFileSync(path.join(project, ".claude"), "not a directory\n");
      fs.mkdirSync(skillAt(project, ".agents"), { recursive: true });

      const { json } = runJson(["skills", "status"], project, home);
      expect(json.targets[0].entry).toEqual({ path: skillAt(project, ".agents"), kind: "unexpected-type", detail: "file" });
      expect(json.targets[1].entry).toEqual({ path: path.join(project, ".claude"), kind: "unexpected-type", detail: "directory" });

      const text = run(["skills", "status"], project, home).stdout;
      expect(text).toContain(`${skillAt(project, ".agents")} is not a regular file; left alone`);
      expect(text).toContain(`${path.join(project, ".claude")} is not a directory; left alone`);
      expect(text).not.toContain("regular file or directory");
    });

    it("hands a dangling link to manual review: no printed command removes it, and the link stays", () => {
      const file = skillAt(project, ".agents");
      const gone = path.join(outside, "gone.md");
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.symlinkSync(gone, file);
      const outsideBefore = snapshotTree(outside);

      const { json } = runJson(["skills", "status", project], outside, home);
      expect(json.targets[0]).toMatchObject({ state: "symlink", entry: { path: file, kind: "dangling-symlink" } });
      expect(json.fixes).toEqual([`npx codebase-intelligence@canary skills install ${project} --scope project --agents claude`]);
      expect(json.manualReview).toEqual([
        `${file} is a link that points to ${JSON.stringify(gone)}, which does not exist. Nothing here changes it: repair or replace it yourself, then run \`skills status\` again.`,
      ]);
      for (const printed of [...json.fixes, ...json.manualReview]) expect(printed).not.toMatch(/(^|[\s;&|])rm(\s|$)/);

      const text = run(["skills", "status", project], outside, home).stdout;
      expect(text).toContain(`Review: ${json.manualReview[0]}`);
      expect(text).not.toMatch(/Fix: .*\brm\b/);

      for (const fix of json.fixes) {
        const res = runFix(fix, outside, home, bin);
        expect(res.status, `${fix}\n${res.stderr}`).toBe(0);
      }
      expect(fs.lstatSync(file).isSymbolicLink()).toBe(true);
      expect(fs.readlinkSync(file)).toBe(gone);
      expect(fs.readFileSync(skillAt(project, ".claude"), "utf-8")).toBe(shipped.content);
      expect(snapshotTree(outside)).toEqual(outsideBefore);
    });

    describe("a dangling or looping parent is never deleted, by a command or by a suggestion", () => {
      const parents: Array<{ name: string; kind: string; build: (link: string) => void }> = [
        { name: "a dangling .claude", kind: "dangling-symlink", build: (link) => fs.symlinkSync(path.join(outside, "missing"), link, "dir") },
        { name: "a .claude that links to itself", kind: "symlink-loop", build: (link) => fs.symlinkSync(".claude", link, "dir") },
      ];

      it.each(parents)("$name", ({ kind, build }) => {
        const claude = path.join(project, ".claude");
        build(claude);
        const detail = fs.readlinkSync(claude);
        const outsideBefore = snapshotTree(outside);

        const status = runJson(["skills", "status", project], outside, home).json;
        const claudeTarget = status.targets.find((t) => t.agent === "claude");
        expect(claudeTarget).toMatchObject({ state: "symlink", entry: { path: claude, kind, detail } });
        expect(status.manualReview).toHaveLength(1);
        expect(status.manualReview[0]).toContain(claude);
        expect(status.manualReview[0]).not.toContain("does not exist; left alone");

        const printed = [...status.fixes, ...status.manualReview];
        for (const mode of [["status"], ["install"], ["upgrade", "--force"]]) {
          const { result, json } = runJson(["skills", ...mode, project], outside, home);
          expect(result.status, `${mode.join(" ")}: ${result.stderr}`).toBe(0);
          printed.push(...json.fixes, ...json.manualReview);
        }
        for (const line of printed) {
          expect(line).not.toMatch(/(^|[\s;&|])rm(\s|$)/);
          expect(line).not.toMatch(/--force/);
        }
        expect(status.fixes.every((fix) => !fix.includes(claude))).toBe(true);

        for (const fix of status.fixes) expect(runFix(fix, outside, home, bin).status).toBe(0);
        expect(fs.lstatSync(claude).isSymbolicLink()).toBe(true);
        expect(fs.readlinkSync(claude)).toBe(detail);
        expect(snapshotTree(outside)).toEqual(outsideBefore);
      });
    });

    it("prints the same commands in text output", () => {
      put(skillAt(project, ".claude"), older);
      const text = run(["skills", "status"], project, home).stdout;
      expect(text).toContain("Fix: npx codebase-intelligence@canary skills upgrade --scope project --agents claude");
      expect(text).toContain("Fix: npx codebase-intelligence@canary skills install --scope project --agents agents");
    });
  });

  describe("doctor", () => {
    interface DoctorJson {
      checks: Array<{ id: string; level: string; evidence: string[]; fix?: string }>;
    }
    const skillCheck = (cwd: string): DoctorJson["checks"][number] => {
      const res = run(["doctor", project, "--json"], cwd, home);
      const parsed: DoctorJson = JSON.parse(res.stdout);
      const check = parsed.checks.find((c) => c.id === "agent.skill");
      if (!check) throw new Error(`agent.skill check missing: ${res.stdout}`);
      return check;
    };

    beforeEach(() => {
      fs.writeFileSync(path.join(project, "tsconfig.json"), "{}\n");
      fs.mkdirSync(path.join(project, "src"), { recursive: true });
      fs.writeFileSync(path.join(project, "src", "index.ts"), "export const a = 1;\n");
    });

    it("warns when the only skill is a dangling SKILL.md link, names it for manual review and recommends neither removing it nor an install that leaves the warning", () => {
      const file = skillAt(project, ".agents");
      const gone = path.join(outside, "gone.md");
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.symlinkSync(gone, file);

      const check = skillCheck(outside);
      expect(check.level).toBe("warn");
      expect(check.evidence).toContain("project/agents: symlink (dangling-symlink)");
      expect(check.evidence).toContain(
        `project: needs a manual review: ${file} is a link that points to ${JSON.stringify(gone)}, which does not exist. Nothing here changes it: repair or replace it yourself, then run \`skills status\` again.`,
      );
      // Installing the missing .claude copy would leave this warning in place
      // (the dangling link is still there), so the fix is the manual review.
      expect(check.fix).toMatch(/^Review what the evidence marks as needing a manual review yourself/);
      expect(check.fix).not.toContain("skills install");
      expect(fs.lstatSync(file).isSymbolicLink()).toBe(true);
      expect(fs.existsSync(skillAt(project, ".claude"))).toBe(false);
    });

    it("sends the user to the evidence, not to a command, when the only problems are links to review", () => {
      put(skillAt(home, ".claude"), shipped.content);
      fs.symlinkSync(path.join(outside, "missing-a"), path.join(project, ".agents"), "dir");
      fs.symlinkSync(".claude", path.join(project, ".claude"), "dir");

      const check = skillCheck(outside);
      expect(check.level).toBe("warn");
      expect(check.evidence).toContain("project/agents: symlink (dangling-symlink)");
      expect(check.evidence).toContain("project/claude: symlink (symlink-loop)");
      expect(check.evidence.filter((line) => line.startsWith("project: needs a manual review: "))).toHaveLength(2);
      expect(check.fix).toMatch(/^Review what the evidence marks as needing a manual review yourself/);
      expect(check.fix).not.toMatch(/\brm\b/);
    });

    it("warns when a linked parent leads nowhere", () => {
      fs.symlinkSync(outside, path.join(project, ".agents"), "dir");
      fs.symlinkSync(outside, path.join(project, ".claude"), "dir");
      const check = skillCheck(project);
      expect(check.level).toBe("warn");
      expect(check.evidence).toContain("project/agents: symlink (symlink-without-skill)");
    });

    it("passes for a live link to a real skill", () => {
      put(skillAt(outside), shipped.content);
      fs.symlinkSync(outside, path.join(project, ".agents"), "dir");
      const check = skillCheck(project);
      expect(check.level).toBe("pass");
      expect(check.evidence).toContain("project/agents: symlink");
    });

    it("gives a path-qualified fix when run from another directory", () => {
      const check = skillCheck(outside);
      expect(check.fix).toBe(`npx codebase-intelligence@canary skills install ${project} --scope project --agents agents,claude`);
      const res = runFix(check.fix ?? "", outside, home, bin);
      expect(res.status).toBe(0);
      expect(skillCheck(outside).level).toBe("pass");
      expect(fs.readdirSync(outside)).toEqual([]);
    });

    it("only fixes what is outdated", () => {
      run(["skills", "install"], project, home);
      put(skillAt(project, ".claude"), older);
      const check = skillCheck(project);
      expect(check.level).toBe("warn");
      expect(check.fix).toBe("npx codebase-intelligence@canary skills upgrade --scope project --agents claude");
    });
  });

  describe("migration from the skill embedded by earlier releases", () => {
    it("detects the unmodified user-scope Claude copy as outdated, not customized, and upgrades it cleanly", () => {
      const file = skillAt(home, ".claude");
      put(file, legacy);

      const status = runJson(["skills", "status", "--scope", "user", "--agents", "claude"], project, home).json;
      expect(status.targets[0]).toMatchObject({ state: "outdated", installedVersion: null });
      expect(status.fixes).toEqual(["npx codebase-intelligence@canary skills upgrade --scope user --agents claude"]);

      const res = runFix(status.fixes[0], project, home, bin);
      expect(res.status, res.stderr).toBe(0);
      expect(fs.readFileSync(file, "utf-8")).toBe(shipped.content);
      expect(fs.readdirSync(path.dirname(file))).toEqual(["SKILL.md"]);
      expect(runJson(["skills", "status", "--scope", "user", "--agents", "claude"], project, home).json.targets[0].state).toBe("current");
    });

    it("keeps the copy when the old text was edited", () => {
      const file = skillAt(home, ".claude");
      put(file, `${legacy}\nMy own rule.\n`);
      const { json } = runJson(["skills", "upgrade", "--scope", "user", "--agents", "claude"], project, home);
      expect(json.targets[0]).toMatchObject({ state: "customized", action: "skipped" });
      expect(fs.readFileSync(file, "utf-8")).toBe(`${legacy}\nMy own rule.\n`);
    });

    it("init --skill upgrades the old copy the same way", () => {
      const file = skillAt(home, ".claude");
      put(file, legacy);
      const { stdout } = run(["init", "--agents", "", "--skill", project], project, home);
      expect(stdout).toContain(`updated   ${file}`);
      expect(fs.readFileSync(file, "utf-8")).toBe(shipped.content);
    });
  });
});
