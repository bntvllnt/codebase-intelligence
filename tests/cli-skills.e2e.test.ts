import { execFileSync, execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { snapshotRealHome, type HomeSnapshot } from "./helpers/home-guard.js";
import { modeBitsApply } from "./helpers/permissions.js";
import { cli, customized, newer, older, olderRelease, otherCanary, repoRoot, run, runJson, shipped, type RunResult } from "./helpers/skills-cli.js";

/**
 * End-to-end tests for `skills status|install|upgrade`, `doctor`'s skill check
 * and `init --skill`. They spawn the compiled binary with a temp HOME passed
 * explicitly and assert stdout, exit codes and the files written. The shipped
 * skill is read from the repo, and a guard proves the real home is untouched.
 */

const pkg: { version: string } = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf-8"));

let homeBefore: HomeSnapshot;

beforeAll(() => {
  homeBefore = snapshotRealHome();
  if (!fs.existsSync(cli)) execSync("pnpm build", { cwd: repoRoot, stdio: "inherit" });
}, 120_000);

afterAll(() => {
  expect(snapshotRealHome()).toEqual(homeBefore);
});

describe("skills command (e2e)", () => {
  let project: string;
  let home: string;

  beforeEach(() => {
    project = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ci-skills-proj-")));
    home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ci-skills-home-")));
    execFileSync("git", ["init", "-q", project]);
  });
  afterEach(() => {
    fs.rmSync(project, { recursive: true, force: true });
    fs.rmSync(home, { recursive: true, force: true });
  });

  const skillAt = (...segments: string[]): string => path.join(...segments, "skills", "codebase-intelligence", "SKILL.md");
  const projectSkill = (agent: ".agents" | ".claude"): string => skillAt(project, agent);
  const put = (file: string, content: string): void => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content, "utf-8");
  };

  describe("help", () => {
    it("lists skills once in the command list and documents actions, scopes and targets", () => {
      const top = run(["--help"], project, home);
      expect(top.stdout.split("\n").filter((line) => /^\s+skills\b/.test(line))).toHaveLength(1);

      const { stdout, status } = run(["skills", "--help"], project, home);
      expect(status).toBe(0);
      for (const text of ["status", "install", "upgrade", "--scope", "--agents", "--force", "--json", ".agents/skills", ".claude/skills"]) {
        expect(stdout).toContain(text);
      }
    });

    it("states the real exit codes and shows the default path once", () => {
      const flat = run(["skills", "--help"], project, home).stdout.replace(/\s+/g, " ");
      expect(flat).not.toContain("Always exits 0");
      expect(flat).toContain("Exit codes: 0 done (a skipped target is not an error), 1 a write failed or the skill could not be read, 2 invalid input.");
      expect(flat).toContain("A path inside the repo (default: current directory)");
      expect(flat).not.toContain('(default: ".")');
    });

    it("documents the project root rule, the user-scope agent paths, skills CLI ownership and the version rule", () => {
      const { stdout } = run(["skills", "--help"], project, home);
      for (const text of [
        "Outside a repository, <path> itself is the root",
        "User scope writes only ~/.agents/skills (Codex) and ~/.claude/skills (Claude Code)",
        "npx skills add -g",
        "An install owned by the skills CLI",
        "A copy is current when its content matches this CLI's, whatever version stamp it carries.",
        "An untouched copy with different content is outdated, or newer when its version is provably",
        "codebase-intelligence skills upgrade --scope user --agents claude",
      ]) {
        expect(stdout).toContain(text);
      }
    });
  });

  describe("status", () => {
    it("reports every target missing, exits 0, and has a stable JSON shape", () => {
      const { result, json } = runJson(["skills", "status"], project, home);
      expect(result.status).toBe(0);
      expect(Object.keys(json)).toEqual(["cliVersion", "command", "scope", "root", "shipped", "targets", "summary", "managedBy", "lockProblem", "fixes", "manualReview"]);
      expect(json.cliVersion).toBe(pkg.version);
      expect(json.command).toBe("status");
      expect(json.scope).toBe("project");
      expect(json.root).toBe(project);
      expect(json.shipped.version).toBe(shipped.version);
      expect(json.shipped.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(json.shipped.source).toBe(path.join(repoRoot, "skills", "codebase-intelligence", "SKILL.md"));
      expect(json.targets).toEqual([
        { agent: "agents", path: projectSkill(".agents"), state: "missing", installedVersion: null, entry: null },
        { agent: "claude", path: projectSkill(".claude"), state: "missing", installedVersion: null, entry: null },
      ]);
      expect(json.summary).toEqual({ missing: 2, current: 0, outdated: 0, newer: 0, customized: 0, symlink: 0, blocked: 0 });
      expect(json.managedBy).toBeNull();
      expect(json.fixes).toEqual(["npx codebase-intelligence@canary skills install --scope project --agents agents,claude"]);
    });

    it("reports each state per target and still exits 0", () => {
      put(projectSkill(".agents"), older);
      put(projectSkill(".claude"), customized);
      const { result, json } = runJson(["skills", "status"], project, home);
      expect(result.status).toBe(0);
      expect(json.targets.map((t) => [t.agent, t.state, t.installedVersion])).toEqual([
        ["agents", "outdated", "0.0.1"],
        ["claude", "customized", shipped.version],
      ]);
    });

    it("prints a readable table with the fix command", () => {
      put(projectSkill(".agents"), older);
      const { stdout, status } = run(["skills", "status"], project, home);
      expect(status).toBe(0);
      expect(stdout).toContain("Codebase Intelligence — skills status");
      expect(stdout).toContain("outdated");
      expect(stdout).toContain('installed "0.0.1"');
      expect(stdout).toContain("Fix: npx codebase-intelligence@canary skills upgrade --scope project --agents agents");
      expect(stdout).toContain("Fix: npx codebase-intelligence@canary skills install --scope project --agents claude");
    });

    it("walks up from a subdirectory to the repo root", () => {
      const nested = path.join(project, "packages", "app");
      fs.mkdirSync(nested, { recursive: true });
      const { json } = runJson(["skills", "status"], nested, home);
      expect(json.root).toBe(project);
    });

    it("defaults to project scope outside a git repo, using that directory as the root, and --scope user still reaches the home", () => {
      const plain = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ci-skills-plain-")));
      try {
        const { result, json } = runJson(["skills", "status"], plain, home);
        expect(result.status).toBe(0);
        expect(json.scope).toBe("project");
        expect(json.root).toBe(plain);

        expect(runJson(["skills", "status", "--scope", "project"], plain, home).json).toMatchObject({ scope: "project", root: plain });
        expect(runJson(["skills", "status", "--scope", "user"], plain, home).json).toMatchObject({ scope: "user", root: home });
      } finally {
        fs.rmSync(plain, { recursive: true, force: true });
      }
    });

    it("honors --scope user and --agents", () => {
      const { json } = runJson(["skills", "status", "--scope", "user", "--agents", "claude"], project, home);
      expect(json.scope).toBe("user");
      expect(json.root).toBe(home);
      expect(json.targets.map((t) => t.agent)).toEqual(["claude"]);
      expect(json.targets[0].path).toBe(skillAt(home, ".claude"));
    });

    it("collects a repeated --agents flag into one list, the same as a comma list", () => {
      const repeated = runJson(["skills", "status", "--agents", "agents", "--agents", "claude"], project, home);
      const commas = runJson(["skills", "status", "--agents", "agents,claude"], project, home);
      expect(repeated.json.targets.map((t) => t.agent)).toEqual(["agents", "claude"]);
      expect(repeated.json.targets).toEqual(commas.json.targets);
    });

    it("counts an agent once however often it is repeated, across and inside flags", () => {
      const { json } = runJson(
        ["skills", "status", "--agents", "claude", "--agents", "claude,agents", "--agents", "agents"],
        project,
        home,
      );
      expect(json.targets.map((t) => t.agent)).toEqual(["claude", "agents"]);
    });

    it("install writes every agent named by repeated --agents flags", () => {
      const { status } = run(["skills", "install", "--agents", "agents", "--agents", "claude"], project, home);
      expect(status).toBe(0);
      for (const agent of [".agents", ".claude"] as const) {
        expect(fs.readFileSync(projectSkill(agent), "utf-8")).toBe(shipped.content);
      }
    });

    it.each([
      [["skills", "bogus"], "skills action must be status, install, or upgrade"],
      [["skills", "status", "--scope", "both"], "--scope must be project or user"],
      [["skills", "status", "--agents", "claude,cursor"], "Unknown agents: cursor. Available: agents, claude"],
      [["skills", "status", "--agents", "cursor", "--agents", "claude"], "Unknown agents: cursor. Available: agents, claude"],
      [["skills", "status", "--agents", ""], "--agents needs at least one of: agents, claude"],
      [["skills", "status", "--agents", "", "--agents", "claude"], "--agents needs at least one of: agents, claude"],
      [["skills", "status", "--force"], "--force only applies to `skills upgrade`"],
      [["skills", "install", "--force"], "--force only applies to `skills upgrade`"],
      [["skills", "status", "does-not-exist-zzz"], "Path does not exist"],
    ])("exits 2 on invalid input: %j", (args, message) => {
      const { status, stderr, stdout } = run(args, project, home);
      expect(status).toBe(2);
      expect(stderr).toContain(message);
      expect(stdout).toBe("");
    });
  });

  describe("install", () => {
    it("writes the shipped bytes to both project targets and is idempotent", () => {
      const first = runJson(["skills", "install"], project, home);
      expect(first.result.status).toBe(0);
      expect(first.json.command).toBe("install");
      expect(first.json.targets.map((t) => [t.agent, t.action, t.state, t.installedVersion])).toEqual([
        ["agents", "created", "current", shipped.version],
        ["claude", "created", "current", shipped.version],
      ]);
      expect(first.json.summary).toEqual({ created: 2, updated: 0, unchanged: 0, skipped: 0, failed: 0 });
      for (const agent of [".agents", ".claude"] as const) {
        expect(fs.readFileSync(projectSkill(agent), "utf-8")).toBe(shipped.content);
      }

      const before = [".agents", ".claude"].map((agent) => fs.statSync(projectSkill(agent as ".agents")).mtimeMs);
      const second = runJson(["skills", "install"], project, home);
      expect(second.result.status).toBe(0);
      expect(second.json.summary).toEqual({ created: 0, updated: 0, unchanged: 2, skipped: 0, failed: 0 });
      expect(second.json.targets.every((t) => t.state === "current")).toBe(true);
      expect([".agents", ".claude"].map((agent) => fs.statSync(projectSkill(agent as ".agents")).mtimeMs)).toEqual(before);
      for (const agent of [".agents", ".claude"] as const) {
        expect(fs.readFileSync(projectSkill(agent), "utf-8")).toBe(shipped.content);
      }
    });

    it("says unchanged on the second text run", () => {
      expect(run(["skills", "install"], project, home).stdout).toContain("created");
      const second = run(["skills", "install"], project, home);
      expect(second.stdout).toContain("unchanged");
      expect(second.stdout).not.toContain("created");
    });

    it("--agents claude touches only the Claude directory", () => {
      run(["skills", "install", "--agents", "claude"], project, home);
      expect(fs.existsSync(projectSkill(".claude"))).toBe(true);
      expect(fs.existsSync(path.join(project, ".agents"))).toBe(false);
    });

    it("--scope user writes only under the injected HOME", () => {
      const { json } = runJson(["skills", "install", "--scope", "user"], project, home);
      expect(json.scope).toBe("user");
      expect(fs.readFileSync(skillAt(home, ".agents"), "utf-8")).toBe(shipped.content);
      expect(fs.readFileSync(skillAt(home, ".claude"), "utf-8")).toBe(shipped.content);
      expect(fs.existsSync(path.join(project, ".agents"))).toBe(false);
      expect(fs.existsSync(path.join(project, ".claude"))).toBe(false);
    });

    it("never changes an existing file, even an outdated or edited one", () => {
      put(projectSkill(".agents"), older);
      put(projectSkill(".claude"), customized);
      const { json } = runJson(["skills", "install"], project, home);
      expect(json.summary.unchanged).toBe(2);
      expect(fs.readFileSync(projectSkill(".agents"), "utf-8")).toBe(older);
      expect(fs.readFileSync(projectSkill(".claude"), "utf-8")).toBe(customized);
    });
  });

  describe("upgrade", () => {
    it("replaces an outdated, unmodified skill and nothing else", () => {
      put(projectSkill(".agents"), older);
      put(projectSkill(".claude"), olderRelease);
      fs.writeFileSync(path.join(project, "AGENTS.md"), "mine\n");
      put(path.join(project, ".claude", "skills", "other", "SKILL.md"), "other skill\n");

      const { result, json } = runJson(["skills", "upgrade"], project, home);
      expect(result.status).toBe(0);
      expect(json.command).toBe("upgrade");
      expect(json.targets.map((t) => [t.action, t.state])).toEqual([
        ["updated", "current"],
        ["updated", "current"],
      ]);
      expect(fs.readFileSync(projectSkill(".agents"), "utf-8")).toBe(shipped.content);
      expect(fs.readFileSync(projectSkill(".claude"), "utf-8")).toBe(shipped.content);
      expect(fs.readFileSync(path.join(project, "AGENTS.md"), "utf-8")).toBe("mine\n");
      expect(fs.readFileSync(path.join(project, ".claude", "skills", "other", "SKILL.md"), "utf-8")).toBe("other skill\n");
    });

    it("upgrades a skill installed by an earlier release (no markers)", () => {
      put(projectSkill(".claude"), fs.readFileSync(path.join(repoRoot, "tests", "skill-fixtures", "legacy-SKILL.md"), "utf-8"));
      const { json } = runJson(["skills", "upgrade", "--agents", "claude"], project, home);
      expect(json.targets[0]).toMatchObject({ action: "updated", state: "current" });
      expect(fs.readFileSync(projectSkill(".claude"), "utf-8")).toBe(shipped.content);
    });

    it("does not create missing skills", () => {
      const { json } = runJson(["skills", "upgrade"], project, home);
      expect(json.summary).toEqual({ created: 0, updated: 0, unchanged: 2, skipped: 0, failed: 0 });
      expect(fs.existsSync(path.join(project, ".agents"))).toBe(false);
    });

    it("keeps a customized skill unless --force", () => {
      put(projectSkill(".agents"), customized);
      const kept = runJson(["skills", "upgrade", "--agents", "agents"], project, home);
      expect(kept.result.status).toBe(0);
      expect(kept.json.targets[0]).toMatchObject({ action: "skipped", state: "customized" });
      expect(fs.readFileSync(projectSkill(".agents"), "utf-8")).toBe(customized);
      expect(run(["skills", "upgrade", "--agents", "agents"], project, home).stdout).toContain("skills upgrade --force");

      const forced = runJson(["skills", "upgrade", "--agents", "agents", "--force"], project, home);
      expect(forced.json.targets[0]).toMatchObject({ action: "updated", state: "current" });
      expect(fs.readFileSync(projectSkill(".agents"), "utf-8")).toBe(shipped.content);
    });

    it("leaves symlinks and their targets untouched, even with --force", () => {
      const outside = path.join(project, "vendored-skill");
      put(path.join(outside, "SKILL.md"), older);
      fs.mkdirSync(path.join(project, ".agents", "skills"), { recursive: true });
      fs.symlinkSync(outside, path.join(project, ".agents", "skills", "codebase-intelligence"), "dir");
      put(path.join(outside, "SKILL-claude.md"), older);
      fs.mkdirSync(path.dirname(projectSkill(".claude")), { recursive: true });
      fs.symlinkSync(path.join(outside, "SKILL-claude.md"), projectSkill(".claude"));

      const { result, json } = runJson(["skills", "upgrade", "--force"], project, home);
      expect(result.status).toBe(0);
      expect(json.targets.map((t) => [t.action, t.state])).toEqual([
        ["skipped", "symlink"],
        ["skipped", "symlink"],
      ]);
      expect(fs.lstatSync(path.join(project, ".agents", "skills", "codebase-intelligence")).isSymbolicLink()).toBe(true);
      expect(fs.lstatSync(projectSkill(".claude")).isSymbolicLink()).toBe(true);
      expect(fs.readFileSync(path.join(outside, "SKILL.md"), "utf-8")).toBe(older);
      expect(fs.readFileSync(path.join(outside, "SKILL-claude.md"), "utf-8")).toBe(older);
    });
  });

  describe("a copy written by a newer CLI", () => {
    const doctorSkill = (): { level: string; evidence: string[]; fix?: string } => {
      const res = run(["doctor", project, "--json"], project, home);
      const parsed: { checks: Array<{ id: string; level: string; evidence: string[]; fix?: string }> } = JSON.parse(res.stdout);
      const check = parsed.checks.find((c) => c.id === "agent.skill");
      if (!check) throw new Error(`agent.skill check missing: ${res.stdout}`);
      return check;
    };

    it("is reported as newer, with no fix and no doctor warning", () => {
      put(projectSkill(".agents"), newer);
      const { json } = runJson(["skills", "status", "--agents", "agents"], project, home);
      expect(json.targets[0]).toMatchObject({ state: "newer", installedVersion: "99.0.0" });
      expect(json.summary.newer).toBe(1);
      expect(json.fixes).toEqual([]);
      expect(run(["skills", "status", "--agents", "agents"], project, home).stdout).toContain("newer than this CLI's");

      const check = doctorSkill();
      expect(check.level).toBe("pass");
      expect(check.evidence).toContain('project/agents: newer ("99.0.0")');
    });

    it("is kept by upgrade, and replaced only by upgrade --force", () => {
      put(projectSkill(".agents"), newer);
      const kept = runJson(["skills", "upgrade", "--agents", "agents"], project, home).json;
      expect(kept.targets[0]).toMatchObject({ state: "newer", action: "skipped" });
      expect(fs.readFileSync(projectSkill(".agents"), "utf-8")).toBe(newer);

      const forced = runJson(["skills", "upgrade", "--agents", "agents", "--force"], project, home).json;
      expect(forced.targets[0]).toMatchObject({ state: "current", action: "updated" });
      expect(fs.readFileSync(projectSkill(".agents"), "utf-8")).toBe(shipped.content);
    });

    it("is untouched by install", () => {
      put(projectSkill(".agents"), newer);
      const { json } = runJson(["skills", "install", "--agents", "agents"], project, home);
      expect(json.targets[0]).toMatchObject({ state: "newer", action: "unchanged" });
      expect(fs.readFileSync(projectSkill(".agents"), "utf-8")).toBe(newer);
    });

    it("does not change what happens to an older copy or to a canary that cannot be ordered", () => {
      put(projectSkill(".agents"), older);
      put(projectSkill(".claude"), otherCanary);
      const { json } = runJson(["skills", "upgrade"], project, home);
      expect(json.targets.map((t) => [t.agent, t.action, t.state])).toEqual([
        ["agents", "updated", "current"],
        ["claude", "updated", "current"],
      ]);
    });
  });

  describe("doctor", () => {
    interface DoctorJson {
      checks: Array<{ id: string; level: string; evidence: string[]; fix?: string; docs?: string }>;
    }
    const skillCheck = (): DoctorJson["checks"][number] => {
      const res = run(["doctor", project, "--json"], project, home);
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

    it("warns with an install fix when the skill is nowhere", () => {
      const check = skillCheck();
      expect(check.level).toBe("warn");
      expect(check.fix).toBe("npx codebase-intelligence@canary skills install --scope project --agents agents,claude");
      expect(check.docs).toBe("docs/cli-reference.md#skills");
      expect(check.evidence).toContain("project/agents: missing");
      expect(check.evidence).toContain("user/claude: missing");
    });

    it("passes once a current copy exists in either scope", () => {
      run(["skills", "install", "--scope", "user", "--agents", "claude"], project, home);
      expect(skillCheck().level).toBe("pass");
    });

    it("warns with an upgrade fix for the scope that is outdated", () => {
      put(projectSkill(".claude"), older);
      put(skillAt(home, ".agents"), olderRelease);
      const check = skillCheck();
      expect(check.level).toBe("warn");
      expect(check.fix).toBe(
        "npx codebase-intelligence@canary skills upgrade --scope project --agents claude; npx codebase-intelligence@canary skills upgrade --scope user --agents agents",
      );
      expect(check.evidence).toContain('project/claude: outdated ("0.0.1")');

      run(["skills", "upgrade", "--scope", "project"], project, home);
      run(["skills", "upgrade", "--scope", "user"], project, home);
      expect(skillCheck().level).toBe("pass");
    });

    it("does not warn about customized or symlinked copies", () => {
      put(projectSkill(".claude"), customized);
      expect(skillCheck().level).toBe("pass");
    });
  });

  describe("init --skill", () => {
    const userClaude = (): string => skillAt(home, ".claude");
    const init = (): RunResult => run(["init", "--agents", "", "--skill", project], project, home);

    it("installs the user-scope Claude skill with the same output as before", () => {
      const { status, stdout } = init();
      expect(status).toBe(0);
      expect(stdout).toContain("Global skill:");
      expect(stdout).toContain(`created   ${userClaude()}`);
      expect(fs.readFileSync(userClaude(), "utf-8")).toBe(shipped.content);
      expect(fs.existsSync(skillAt(home, ".agents"))).toBe(false);
      expect(init().stdout).toContain(`unchanged ${userClaude()}`);
    });

    it("updates an untouched older copy", () => {
      put(userClaude(), older);
      expect(init().stdout).toContain(`updated   ${userClaude()}`);
      expect(fs.readFileSync(userClaude(), "utf-8")).toBe(shipped.content);
    });

    it("no longer overwrites an edited copy or a symlink, and says it skipped them and why", () => {
      put(userClaude(), customized);
      const edited = init();
      expect(edited.status).toBe(0);
      expect(edited.stdout).toContain(`skipped   ${userClaude()}  (edited locally)`);
      expect(edited.stdout).not.toContain(`unchanged ${userClaude()}`);
      expect(fs.readFileSync(userClaude(), "utf-8")).toBe(customized);

      fs.rmSync(userClaude());
      const target = path.join(home, "elsewhere.md");
      fs.writeFileSync(target, older, "utf-8");
      fs.symlinkSync(target, userClaude());
      const linked = init();
      expect(linked.status).toBe(0);
      expect(linked.stdout).toContain(`skipped   ${userClaude()}  (${userClaude()} links to ${JSON.stringify(target)}; left alone)`);
      expect(fs.lstatSync(userClaude()).isSymbolicLink()).toBe(true);
      expect(fs.readFileSync(target, "utf-8")).toBe(older);
    });

    it("--json reports the skill result in the existing shape", () => {
      const { stdout } = run(["init", "--agents", "", "--skill", "--json", project], project, home);
      expect(JSON.parse(stdout).skill).toEqual({ path: userClaude(), action: "created" });
    });

    it("--json reports a skipped copy as skipped with its reason", () => {
      put(userClaude(), customized);
      const { status, stdout } = run(["init", "--agents", "", "--skill", "--json", project], project, home);
      expect(status).toBe(0);
      expect(JSON.parse(stdout).skill).toEqual({ path: userClaude(), action: "skipped", reason: "edited locally" });
    });

    it("a refused write is reported as failed with its error and exits 1, and an allowed one is reported as created and exits 0", () => {
      fs.mkdirSync(path.join(home, ".claude"));
      fs.chmodSync(path.join(home, ".claude"), 0o555);
      try {
        const refused = modeBitsApply();
        const text = init();
        expect(text.stderr).not.toMatch(/\n\s+at /);
        if (refused) {
          expect(text.status).toBe(1);
          expect(text.stdout).toMatch(new RegExp(`failed\\s+${userClaude()}  \\(EACCES`));
          expect(text.stderr).toMatch(/^Error: the global skill could not be written/);
        } else {
          expect(text.status).toBe(0);
          expect(text.stdout).toMatch(new RegExp(`created\\s+${userClaude()}`));
          expect(text.stderr).toBe("");
          fs.rmSync(path.join(home, ".claude"), { recursive: true, force: true });
        }

        const json = run(["init", "--agents", "", "--skill", "--json", project], project, home);
        const skill = JSON.parse(json.stdout).skill as { path: string; action: string; reason?: string };
        if (refused) {
          expect(json.status).toBe(1);
          expect(skill).toMatchObject({ path: userClaude(), action: "failed" });
          expect(skill.reason).toMatch(/EACCES/);
        } else {
          expect(json.status).toBe(0);
          expect(skill).toEqual({ path: userClaude(), action: "created" });
        }
      } finally {
        fs.chmodSync(path.join(home, ".claude"), 0o755);
      }
    });
  });
});
