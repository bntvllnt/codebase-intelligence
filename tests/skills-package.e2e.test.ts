import { execFileSync, execSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { loadShippedSkill, stampSkill } from "../src/install/skills.js";
import { snapshotRealHome, type HomeSnapshot } from "./helpers/home-guard.js";
import type { SkillsJson } from "./helpers/skills-cli.js";

/**
 * Real tarball test. `pnpm pack` builds the tarball npm would publish; it is
 * unpacked into a temp project's node_modules, the bin is linked the way npm
 * links it, and `skills status|install|upgrade` runs from there. This proves
 * `files` ships `skills/`, and that the CLI resolves the skill relative to the
 * installed package (dist/ -> ../skills) instead of the source tree.
 *
 * Runtime dependencies are shared from the repo's node_modules through a
 * symlink, so the test needs no network.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..");
const repoSkill = fs.readFileSync(path.join(repoRoot, "skills", "codebase-intelligence", "SKILL.md"), "utf-8");
const pkg: { version: string } = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf-8"));

let work: string;
let packageDir: string;
let tarballEntries: string[];
let homeBefore: HomeSnapshot;

beforeAll(() => {
  homeBefore = snapshotRealHome();
  if (!fs.existsSync(path.join(repoRoot, "dist", "cli.js"))) execSync("pnpm build", { cwd: repoRoot, stdio: "inherit" });

  work = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ci-skills-pack-")));
  const packDir = path.join(work, "pack");
  fs.mkdirSync(packDir);
  execFileSync("pnpm", ["pack", "--pack-destination", packDir], { cwd: repoRoot, stdio: "pipe" });
  const tarball = path.join(packDir, fs.readdirSync(packDir).filter((name) => name.endsWith(".tgz"))[0]);
  tarballEntries = execFileSync("tar", ["-tzf", tarball], { encoding: "utf-8" }).split("\n").filter(Boolean);

  const extractDir = path.join(work, "extract");
  fs.mkdirSync(extractDir);
  execFileSync("tar", ["-xzf", tarball, "-C", extractDir]);
  packageDir = path.join(work, "installed", "node_modules", "codebase-intelligence");
  fs.mkdirSync(path.dirname(packageDir), { recursive: true });
  fs.renameSync(path.join(extractDir, "package"), packageDir);
  fs.symlinkSync(path.join(repoRoot, "node_modules"), path.join(packageDir, "node_modules"), "dir");
}, 180_000);

afterAll(() => {
  fs.rmSync(work, { recursive: true, force: true });
  expect(snapshotRealHome()).toEqual(homeBefore);
});

describe("packed tarball", () => {
  let project: string;
  let home: string;
  let bin: string;

  beforeEach(() => {
    project = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ci-skills-pkgproj-")));
    home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ci-skills-pkghome-")));
    fs.writeFileSync(path.join(project, "package.json"), '{"name":"consumer","private":true}\n');
    execFileSync("git", ["init", "-q", project]);
    fs.mkdirSync(path.join(project, "node_modules", ".bin"), { recursive: true });
    fs.symlinkSync(packageDir, path.join(project, "node_modules", "codebase-intelligence"), "dir");
    bin = path.join(project, "node_modules", ".bin", "codebase-intelligence");
    fs.symlinkSync(path.join("..", "codebase-intelligence", "dist", "cli.js"), bin);
  });
  afterEach(() => {
    fs.rmSync(project, { recursive: true, force: true });
    fs.rmSync(home, { recursive: true, force: true });
  });

  const skills = (action: string, ...flags: string[]): { status: number | null; json: SkillsJson } => {
    const res = spawnSync("node", [bin, "skills", action, ...flags, "--json"], {
      cwd: project,
      env: { ...process.env, HOME: home, USERPROFILE: home, XDG_STATE_HOME: "" },
      encoding: "utf-8",
    });
    return { status: res.status, json: JSON.parse(res.stdout) };
  };
  const target = (agent: ".agents" | ".claude"): string => path.join(project, agent, "skills", "codebase-intelligence", "SKILL.md");
  const put = (file: string, content: string): void => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content, "utf-8");
  };

  it("ships skills/ and the package files it needs", () => {
    expect(tarballEntries).toContain("package/skills/codebase-intelligence/SKILL.md");
    expect(tarballEntries).toContain("package/dist/cli.js");
    expect(tarballEntries).toContain("package/dist/install/skills.js");
    expect(fs.readFileSync(path.join(packageDir, "skills", "codebase-intelligence", "SKILL.md"), "utf-8")).toBe(repoSkill);
  });

  it("status reads the skill from the installed package, not the source tree", () => {
    const { status, json } = skills("status");
    expect(status).toBe(0);
    const expectedSource = path.join(packageDir, "skills", "codebase-intelligence", "SKILL.md");
    expect(json.shipped.source).toBe(expectedSource);
    expect(json.shipped.source.startsWith(repoRoot + path.sep)).toBe(false);
    expect(json.shipped.version).toBe(pkg.version);
    expect(json.scope).toBe("project");
    expect(json.root).toBe(project);
    expect(json.summary.missing).toBe(2);
  });

  it("install copies the packaged file byte for byte and is idempotent", () => {
    const first = skills("install");
    expect(first.status).toBe(0);
    expect(first.json.targets.map((t) => t.action)).toEqual(["created", "created"]);
    for (const agent of [".agents", ".claude"] as const) {
      expect(fs.readFileSync(target(agent), "utf-8")).toBe(repoSkill);
    }
    const mtimes = [".agents", ".claude"].map((agent) => fs.statSync(target(agent as ".agents")).mtimeMs);

    const second = skills("install");
    expect(second.json.targets.map((t) => t.action)).toEqual(["unchanged", "unchanged"]);
    expect([".agents", ".claude"].map((agent) => fs.statSync(target(agent as ".agents")).mtimeMs)).toEqual(mtimes);
    expect(fs.readFileSync(target(".claude"), "utf-8")).toBe(repoSkill);
  });

  it("upgrade replaces an older copy, keeps an edited copy and leaves a symlink alone", () => {
    const olderVersion = stampSkill(repoSkill.replace("## Rules", "## Older Rules"), "0.0.1");
    put(target(".agents"), olderVersion);
    expect(skills("status", "--agents", "agents").json.targets[0]).toMatchObject({ state: "outdated", installedVersion: "0.0.1" });

    const upgraded = skills("upgrade", "--agents", "agents");
    expect(upgraded.status).toBe(0);
    expect(upgraded.json.targets[0]).toMatchObject({ action: "updated", state: "current" });
    expect(fs.readFileSync(target(".agents"), "utf-8")).toBe(repoSkill);

    const edited = `${olderVersion}\nTeam rule: ask before refactoring.\n`;
    put(target(".claude"), edited);
    const kept = skills("upgrade", "--agents", "claude");
    expect(kept.json.targets[0]).toMatchObject({ action: "skipped", state: "customized" });
    expect(fs.readFileSync(target(".claude"), "utf-8")).toBe(edited);

    const vendored = path.join(project, "vendored");
    put(path.join(vendored, "SKILL.md"), olderVersion);
    fs.rmSync(path.join(project, ".agents"), { recursive: true });
    fs.mkdirSync(path.join(project, ".agents", "skills"), { recursive: true });
    fs.symlinkSync(vendored, path.join(project, ".agents", "skills", "codebase-intelligence"), "dir");
    const linked = skills("upgrade", "--agents", "agents", "--force");
    expect(linked.json.targets[0]).toMatchObject({ action: "skipped", state: "symlink" });
    expect(fs.lstatSync(path.join(project, ".agents", "skills", "codebase-intelligence")).isSymbolicLink()).toBe(true);
    expect(fs.readFileSync(path.join(vendored, "SKILL.md"), "utf-8")).toBe(olderVersion);
  });

  it("user scope writes only into the injected HOME", () => {
    const { json } = skills("install", "--scope", "user");
    expect(json.root).toBe(home);
    expect(fs.readFileSync(path.join(home, ".claude", "skills", "codebase-intelligence", "SKILL.md"), "utf-8")).toBe(repoSkill);
    expect(fs.existsSync(path.join(project, ".claude"))).toBe(false);
  });
});

/**
 * Canary publish flow. The publish job bumps package.json to
 * `3.0.0-canary.<sha>` with `npm version` and then packs. The shipped skill
 * records the package version, so the job must restamp it; a tarball whose
 * skill still says `3.0.0-canary.0` is what a user would see as an install that
 * is "outdated" the moment it is written. These tests run the real step text
 * from .github/workflows/publish.yml in a temp copy of the package, pack it,
 * and read the version back from the packed skill and the packed CLI.
 */
describe("canary publish flow", () => {
  const workflow = fs.readFileSync(path.join(repoRoot, ".github", "workflows", "publish.yml"), "utf-8").split("\n");
  const indentOf = (line: string): number => line.length - line.trimStart().length;

  const stepNames = (): string[] =>
    workflow.filter((line) => line.trim().startsWith("- name: ")).map((line) => line.trim().slice("- name: ".length));

  const stepScript = (name: string): string => {
    const start = workflow.findIndex((line) => line.trim() === `- name: ${name}`);
    if (start === -1) throw new Error(`publish.yml has no step "${name}"`);
    const runAt = workflow.findIndex((line, index) => index > start && line.trim() === "run: |");
    const nextStep = workflow.findIndex((line, index) => index > start && line.trim().startsWith("- name: "));
    if (runAt === -1 || (nextStep !== -1 && nextStep < runAt)) throw new Error(`step "${name}" has no run block`);
    const bodyIndent = indentOf(workflow[runAt]) + 2;
    const body: string[] = [];
    for (const line of workflow.slice(runAt + 1)) {
      if (line.trim() !== "" && indentOf(line) < bodyIndent) break;
      body.push(line.slice(bodyIndent));
    }
    return body.join("\n");
  };

  interface Packed {
    packageVersion: string;
    skillVersion: string;
    cliVersion: string;
    shippedVersion: string;
    packageDir: string;
  }

  let counter = 0;
  const runCanaryJob = (script: string, sha: string): Packed => {
    counter += 1;
    const dir = path.join(work, `canary-${String(counter)}`);
    const isolatedHome = path.join(dir, "home");
    const source = path.join(dir, "source");
    fs.mkdirSync(isolatedHome, { recursive: true });
    fs.mkdirSync(source);
    for (const entry of ["package.json", "dist", "skills", "tools"]) {
      fs.cpSync(path.join(repoRoot, entry), path.join(source, entry), { recursive: true });
    }

    const env = {
      PATH: process.env.PATH ?? "",
      HOME: isolatedHome,
      USERPROFILE: isolatedHome,
      GITHUB_SHA: sha,
      npm_config_cache: path.join(isolatedHome, ".npm"),
      npm_config_update_notifier: "false",
    };
    const stamped = spawnSync("bash", ["-c", script], { cwd: source, env, encoding: "utf-8" });
    expect(stamped.status, `${stamped.stdout}\n${stamped.stderr}`).toBe(0);

    const packDir = path.join(dir, "pack");
    fs.mkdirSync(packDir);
    execFileSync("pnpm", ["pack", "--pack-destination", packDir], { cwd: source, env, stdio: "pipe" });
    const tarball = path.join(packDir, fs.readdirSync(packDir).filter((name) => name.endsWith(".tgz"))[0]);
    const extractDir = path.join(dir, "extract");
    fs.mkdirSync(extractDir);
    execFileSync("tar", ["-xzf", tarball, "-C", extractDir]);
    const packageDir = path.join(extractDir, "package");
    fs.symlinkSync(path.join(repoRoot, "node_modules"), path.join(packageDir, "node_modules"), "dir");

    const packedPkg: { version: string } = JSON.parse(fs.readFileSync(path.join(packageDir, "package.json"), "utf-8"));
    const packedSkill = loadShippedSkill(path.join(packageDir, "skills", "codebase-intelligence", "SKILL.md"));
    const emptyProject = path.join(dir, "project");
    fs.mkdirSync(emptyProject);
    const cliEnv = { ...env, XDG_STATE_HOME: "" };
    const version = spawnSync("node", [path.join(packageDir, "dist", "cli.js"), "--version"], { cwd: emptyProject, env: cliEnv, encoding: "utf-8" });
    const status = spawnSync("node", [path.join(packageDir, "dist", "cli.js"), "skills", "status", "--json"], {
      cwd: emptyProject,
      env: cliEnv,
      encoding: "utf-8",
    });
    const statusJson: SkillsJson = JSON.parse(status.stdout);
    return {
      packageVersion: packedPkg.version,
      skillVersion: packedSkill.version,
      cliVersion: version.stdout.trim(),
      shippedVersion: statusJson.shipped.version,
      packageDir,
    };
  };

  it("runs the stamp before the package check and the packed-CLI check", () => {
    const names = stepNames();
    const stamp = names.indexOf("Stamp the canary");
    expect(stamp).toBeGreaterThan(-1);
    expect(names.indexOf("Check package contents")).toBeGreaterThan(stamp);
    expect(names.indexOf("Pack and verify CLI")).toBeGreaterThan(stamp);
  });

  it.each([
    ["a1b2c3d4e5f60718293a4b5c6d7e8f9012345678", "3.0.0-canary.a1b2c3d"],
    ["0123456789abcdef0123456789abcdef01234567", "3.0.0-canary.g0123456"],
  ])("packs a skill whose version is the canary version (sha %s)", (sha, expected) => {
    const packed = runCanaryJob(stepScript("Stamp the canary"), sha);
    expect(packed.packageVersion).toBe(expected);
    expect(packed.skillVersion).toBe(expected);
    expect(packed.cliVersion).toBe(expected);
    expect(packed.shippedVersion).toBe(packed.cliVersion);
  }, 180_000);

  it("without the restamp the packed skill keeps the committed version (the failure being guarded)", () => {
    const withoutStamp = stepScript("Stamp the canary")
      .split("\n")
      .filter((line) => !line.includes("stamp-skill"))
      .join("\n");
    const packed = runCanaryJob(withoutStamp, "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678");
    expect(packed.packageVersion).toBe("3.0.0-canary.a1b2c3d");
    expect(packed.skillVersion).toBe(pkg.version);
    expect(packed.shippedVersion).not.toBe(packed.cliVersion);
  }, 180_000);

  describe("a release-stamped CLI and the committed skill", () => {
    const sha = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678";
    let release: Packed;
    let project: string;
    let home: string;

    beforeAll(() => {
      release = runCanaryJob(stepScript("Stamp the canary"), sha);
    }, 180_000);
    beforeEach(() => {
      project = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ci-skills-canary-proj-")));
      home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ci-skills-canary-home-")));
      execFileSync("git", ["init", "-q", project]);
      fs.writeFileSync(path.join(project, "tsconfig.json"), "{}\n");
      fs.mkdirSync(path.join(project, "src"));
      fs.writeFileSync(path.join(project, "src", "index.ts"), "export const answer = 42;\n");
    });
    afterEach(() => {
      fs.rmSync(project, { recursive: true, force: true });
      fs.rmSync(home, { recursive: true, force: true });
    });

    const cliOf = (dir: string): string => path.join(dir, "dist", "cli.js");
    const exec = (cli: string, args: string[], env: Record<string, string> = {}): { status: number | null; stdout: string; stderr: string } =>
      spawnSync("node", [cli, ...args], {
        cwd: project,
        env: { ...process.env, HOME: home, USERPROFILE: home, XDG_STATE_HOME: "", ...env },
        encoding: "utf-8",
      });
    const skillsJson = (cli: string, ...args: string[]): SkillsJson => {
      const res = exec(cli, ["skills", ...args, "--json"]);
      expect(res.status, res.stderr).toBe(0);
      return JSON.parse(res.stdout);
    };
    const agentsCopy = (): string => path.join(project, ".agents", "skills", "codebase-intelligence", "SKILL.md");

    it("same content under a different version stamp is current both ways, and upgrade leaves it alone", () => {
      const newer = cliOf(release.packageDir);
      const committed = cliOf(repoRoot);
      expect(release.packageVersion).not.toBe(pkg.version);

      skillsJson(newer, "install", "--agents", "agents");
      expect(skillsJson(newer, "status", "--agents", "agents").targets[0]).toMatchObject({ state: "current" });
      const backwards = skillsJson(committed, "status", "--agents", "agents").targets[0];
      expect(backwards).toMatchObject({ state: "current", installedVersion: release.packageVersion });
      const stampedBytes = fs.readFileSync(agentsCopy(), "utf-8");
      const stampedMtime = fs.statSync(agentsCopy()).mtimeMs;
      expect(skillsJson(committed, "upgrade", "--agents", "agents").targets[0]).toMatchObject({ action: "unchanged", state: "current" });
      expect(fs.readFileSync(agentsCopy(), "utf-8")).toBe(stampedBytes);
      expect(fs.statSync(agentsCopy()).mtimeMs).toBe(stampedMtime);

      fs.writeFileSync(agentsCopy(), repoSkill);
      const forwards = skillsJson(newer, "status", "--agents", "agents").targets[0];
      expect(forwards).toMatchObject({ state: "current", installedVersion: pkg.version });
      expect(skillsJson(newer, "upgrade", "--agents", "agents").targets[0]).toMatchObject({ action: "unchanged", state: "current" });
      expect(fs.readFileSync(agentsCopy(), "utf-8")).toBe(repoSkill);
    }, 180_000);

    it("a copy whose content differs is outdated under either CLI, and upgrade aligns it", () => {
      const newer = cliOf(release.packageDir);
      const committed = cliOf(repoRoot);
      const differentContent = (version: string): string => stampSkill(repoSkill.replace("## Rules", "## Older Rules"), version);

      fs.mkdirSync(path.dirname(agentsCopy()), { recursive: true });
      fs.writeFileSync(agentsCopy(), differentContent("0.9.0"));
      expect(skillsJson(newer, "status", "--agents", "agents").targets[0]).toMatchObject({ state: "outdated", installedVersion: "0.9.0" });
      expect(skillsJson(newer, "upgrade", "--agents", "agents").targets[0]).toMatchObject({ action: "updated", state: "current" });
      expect(loadShippedSkill(agentsCopy()).version).toBe(release.packageVersion);

      fs.writeFileSync(agentsCopy(), differentContent(release.packageVersion));
      expect(skillsJson(committed, "status", "--agents", "agents").targets[0]).toMatchObject({ state: "outdated", installedVersion: release.packageVersion });
      expect(skillsJson(committed, "upgrade", "--agents", "agents").targets[0]).toMatchObject({ action: "updated", state: "current" });
      expect(fs.readFileSync(agentsCopy(), "utf-8")).toBe(repoSkill);
    }, 180_000);

    describe("installed by the skills CLI from the committed repo source", () => {
      const SKILL = "codebase-intelligence";

      /** The files `skills add <repo> --skill codebase-intelligence --agent codex claude-code --yes` leaves in a project. */
      const addFromRepoSource = (content: string): void => {
        fs.rmSync(path.join(project, ".agents"), { recursive: true, force: true });
        fs.rmSync(path.join(project, ".claude"), { recursive: true, force: true });
        fs.mkdirSync(path.dirname(agentsCopy()), { recursive: true });
        fs.writeFileSync(agentsCopy(), content);
        fs.mkdirSync(path.join(project, ".claude", "skills"), { recursive: true });
        fs.symlinkSync(path.join("..", "..", ".agents", "skills", SKILL), path.join(project, ".claude", "skills", SKILL), "dir");
        const entry = { computedHash: "4d1ae930e14eaa8342b96456499786ba6d98cd318147f087cb26c7fc847d6cfe", source: path.relative(project, repoRoot), sourceType: "local" };
        fs.writeFileSync(path.join(project, "skills-lock.json"), `${JSON.stringify({ skills: { [SKILL]: entry }, version: 2 }, null, 2)}\n`);
      };
      const doctorSkill = (): { level: string; evidence: string[]; fix?: string } => {
        const res = exec(cliOf(release.packageDir), ["doctor", ".", "--json"]);
        const parsed: { checks: Array<{ id: string; level: string; evidence: string[]; fix?: string }> } = JSON.parse(res.stdout);
        const check = parsed.checks.find((c) => c.id === "agent.skill");
        if (!check) throw new Error(`agent.skill check missing: ${res.stdout}`);
        return check;
      };

      it("is current, with nothing to fix and a passing doctor, and stays so after the skills CLI adds it again", () => {
        const statusAfter = (): SkillsJson => skillsJson(cliOf(release.packageDir), "status");
        for (const attempt of ["first add", "second add"]) {
          addFromRepoSource(repoSkill);
          const json = statusAfter();
          expect(json.shipped.version, attempt).toBe(release.packageVersion);
          expect(json.targets.map((t) => [t.agent, t.state, t.installedVersion]), attempt).toEqual([
            ["agents", "current", pkg.version],
            ["claude", "symlink", null],
          ]);
          expect(json.managedBy, attempt).toMatchObject({ sourceType: "local" });
          expect(json.fixes, attempt).toEqual([]);
          expect(doctorSkill().level, attempt).toBe("pass");
        }
      }, 180_000);

      it("still reports a genuine content change, and shows the lock source as data to review instead of a command", () => {
        addFromRepoSource(stampSkill(repoSkill.replace("## Rules", "## Older Rules"), "0.9.0"));
        const json = skillsJson(cliOf(release.packageDir), "status");
        expect(json.targets[0]).toMatchObject({ agent: "agents", state: "outdated", installedVersion: "0.9.0" });
        expect(json.fixes).toEqual([]);
        expect(json.manualReview).toHaveLength(1);
        expect(json.manualReview[0]).toContain("That text comes from the lock, not from this CLI, so no command is built from it");
        expect(json.manualReview[0]).not.toContain("npx skills add");
        expect(doctorSkill().level).toBe("warn");
      }, 180_000);

      it("keeps a user-edited copy as it is", () => {
        const edited = `${repoSkill}\nTeam rule: ask before refactoring.\n`;
        addFromRepoSource(edited);
        const json = skillsJson(cliOf(release.packageDir), "status");
        expect(json.targets[0]).toMatchObject({ state: "customized" });
        expect(skillsJson(cliOf(release.packageDir), "upgrade").targets[0]).toMatchObject({ action: "skipped", state: "customized" });
        expect(fs.readFileSync(agentsCopy(), "utf-8")).toBe(edited);
      }, 180_000);
    });

    describe("a skills lock with no skills map", () => {
      const olderCopy = stampSkill(repoSkill.replace("## Rules", "## Older Rules"), "0.9.0");
      const layouts = [
        {
          name: "project",
          flags: [] as string[],
          scopeName: "project",
          base: (): string => project,
          lock: (): string => path.join(project, "skills-lock.json"),
          env: (): Record<string, string> => ({}),
          versionOnly: '{"version":2}',
          emptyMap: '{"version":2,"skills":{}}',
        },
        {
          name: "user, home lock",
          flags: ["--scope", "user"],
          scopeName: "user",
          base: (): string => home,
          lock: (): string => path.join(home, ".agents", ".skill-lock.json"),
          env: (): Record<string, string> => ({}),
          versionOnly: '{"version":3}',
          emptyMap: '{"version":3,"skills":{}}',
        },
        {
          name: "user, XDG lock",
          flags: ["--scope", "user"],
          scopeName: "user",
          base: (): string => home,
          lock: (): string => path.join(home, "state", "skills", ".skill-lock.json"),
          env: (): Record<string, string> => ({ XDG_STATE_HOME: path.join(home, "state") }),
          versionOnly: '{"version":3}',
          emptyMap: '{"version":3,"skills":{}}',
        },
      ];

      describe.each(layouts)("$name", (layout) => {
        const copy = (): string => path.join(layout.base(), ".agents", "skills", "codebase-intelligence", "SKILL.md");
        const seed = (lockText: string | null): void => {
          fs.mkdirSync(path.dirname(copy()), { recursive: true });
          fs.writeFileSync(copy(), olderCopy);
          if (lockText === null) return;
          fs.mkdirSync(path.dirname(layout.lock()), { recursive: true });
          fs.writeFileSync(layout.lock(), lockText);
        };
        const json = (action: string, ...extra: string[]): SkillsJson => {
          const res = exec(cliOf(release.packageDir), ["skills", action, ...layout.flags, "--agents", "agents", ...extra, "--json"], layout.env());
          expect(res.status, res.stderr).toBe(0);
          return JSON.parse(res.stdout);
        };

        it.each([
          ["a version and no skills map", (): string => layout.versionOnly],
          ["an empty object", (): string => "{}"],
        ])("fails closed on %s: status, upgrade and doctor leave the copy alone and suggest no repair", (_name, text) => {
          seed(text());
          const reason = "has no skills map";

          const status = json("status");
          expect(status.shipped.version).toBe(release.packageVersion);
          expect(status.lockProblem).toEqual({ lockFile: layout.lock(), reason });
          expect(status.targets[0]).toMatchObject({ state: "outdated", installedVersion: "0.9.0" });
          expect(status.fixes).toEqual([]);
          expect(status.manualReview).toHaveLength(1);
          expect(status.manualReview[0]).not.toMatch(/--force|\brm\b|npx/);

          expect(json("upgrade").targets[0]).toMatchObject({ action: "skipped", state: "outdated" });
          expect(fs.readFileSync(copy(), "utf-8")).toBe(olderCopy);

          const res = exec(cliOf(release.packageDir), ["doctor", ".", "--json"], layout.env());
          const parsed: { checks: Array<{ id: string; level: string; evidence: string[]; fix?: string }> } = JSON.parse(res.stdout);
          const check = parsed.checks.find((c) => c.id === "agent.skill");
          expect(check?.level).toBe("warn");
          expect(check?.evidence).toContainEqual(expect.stringContaining(`${layout.scopeName}: needs a manual review: The skills lock ${layout.lock()} ${reason}.`));
          expect(check?.fix).not.toMatch(/--force|skills (install|upgrade)|\brm\b|--scope/);
          expect(fs.readFileSync(copy(), "utf-8")).toBe(olderCopy);

          expect(json("upgrade", "--force").targets[0]).toMatchObject({ action: "updated" });
          expect(loadShippedSkill(copy()).version).toBe(release.packageVersion);
        }, 180_000);

        it.each([
          ["no lock file", (): null => null],
          ["a valid empty skills map", (): string => layout.emptyMap],
        ])("still upgrades with %s", (_name, text) => {
          seed(text());
          const upgrade = json("upgrade");
          expect(upgrade.lockProblem).toBeNull();
          expect(upgrade.targets[0]).toMatchObject({ action: "updated" });
          expect(loadShippedSkill(copy()).version).toBe(release.packageVersion);
        }, 180_000);
      });
    });

    describe("a skills lock owns the directory of the copy, whichever scope runs", () => {
      const SKILL = "codebase-intelligence";
      const olderCopy = stampSkill(repoSkill.replace("## Rules", "## Older Rules"), "0.9.0");
      const projectLockText = `${JSON.stringify(
        { skills: { [SKILL]: { computedHash: "c80ceec304cb50e356b9f29b60dd2f6b977e8fbdc04946db101504823decceb7", skillPath: "skills/codebase-intelligence/SKILL.md", source: "owner/repo", sourceType: "github" } }, version: 2 },
        null,
        2,
      )}\n`;
      const userLockText = `${JSON.stringify(
        {
          dismissed: {},
          skills: {
            [SKILL]: {
              installedAt: "2026-01-01T00:00:00.000Z",
              skillFolderHash: "c80ceec304cb50e356b9f29b60dd2f6b977e8fbdc04946db101504823decceb7",
              skillPath: "skills/codebase-intelligence/SKILL.md",
              source: "owner/repo",
              sourceType: "github",
              sourceUrl: "https://github.com/owner/repo.git",
              updatedAt: "2026-01-01T00:00:00.000Z",
            },
          },
          version: 3,
        },
        null,
        2,
      )}\n`;
      let inner: string;

      const projectLock = (): string => path.join(home, "skills-lock.json");
      const userLock = (): string => path.join(home, ".agents", ".skill-lock.json");
      const homeCopy = (agent: string): string => path.join(home, agent, "skills", SKILL, "SKILL.md");
      const write = (file: string, text: string): void => {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, text);
      };
      const at = (cwd: string, args: string[], env: Record<string, string> = {}): { status: number | null; stdout: string; stderr: string } =>
        spawnSync("node", [cliOf(release.packageDir), ...args], {
          cwd,
          env: { ...process.env, HOME: home, USERPROFILE: home, XDG_STATE_HOME: "", ...env },
          encoding: "utf-8",
        });
      const skillsAt = (cwd: string, ...args: string[]): SkillsJson => {
        const res = at(cwd, ["skills", ...args, "--json"]);
        expect(res.status, res.stderr).toBe(0);
        return JSON.parse(res.stdout);
      };
      const copiesKept = (): void => {
        for (const agent of [".agents", ".claude"]) expect(fs.readFileSync(homeCopy(agent), "utf-8")).toBe(olderCopy);
      };
      const doctorFix = (cwd: string, target: string): string | undefined => {
        const res = at(cwd, ["doctor", target, "--json"]);
        const parsed: { checks: Array<{ id: string; level: string; fix?: string }> } = JSON.parse(res.stdout);
        const check = parsed.checks.find((c) => c.id === "agent.skill");
        expect(check?.level).toBe("warn");
        return check?.fix;
      };

      beforeEach(() => {
        execFileSync("git", ["init", "-q", home]);
        inner = path.join(home, "other");
        fs.mkdirSync(inner);
        for (const agent of [".agents", ".claude"]) write(homeCopy(agent), olderCopy);
      });

      it("a project run rooted at HOME answers to the global lock, and writes nothing", () => {
        write(userLock(), userLockText);

        const status = skillsAt(home, "status");
        expect(status.scope).toBe("project");
        expect(status.managedBy).toMatchObject({ lockFile: userLock(), sourceType: "github", source: "owner/repo" });
        expect(status.fixes).toEqual([`npx skills update ${SKILL} --global --yes`]);
        expect(skillsAt(home, "upgrade").targets.map((t) => t.action)).toEqual(["skipped", "skipped"]);
        copiesKept();
        expect(doctorFix(project, home)).toContain(`npx skills update ${SKILL} --global --yes`);
      }, 180_000);

      it("a user run answers to the project lock at HOME, and so do upgrade and init --skill", () => {
        write(projectLock(), projectLockText);

        const status = skillsAt(inner, "status", "--scope", "user");
        expect(status.managedBy).toMatchObject({ lockFile: projectLock(), sourceType: "github", source: "owner/repo" });
        expect(status.fixes).toEqual([]);
        expect(status.manualReview).toHaveLength(1);
        expect(status.manualReview[0]).toContain(`The skills lock ${projectLock()} records ${SKILL} as coming from github "owner/repo"`);
        expect(status.manualReview[0]).not.toMatch(/npx skills/);
        expect(skillsAt(inner, "upgrade", "--scope", "user").targets.map((t) => t.action)).toEqual(["skipped", "skipped"]);
        copiesKept();

        const init = at(project, ["init", "--agents", "", "--skill", project]);
        expect(init.status, init.stderr).toBe(0);
        expect(init.stdout).toContain(`skipped   ${homeCopy(".claude")}  (managed by the skills CLI (${projectLock()}))`);
        copiesKept();
        const fix = doctorFix(project, inner);
        expect(fix).toMatch(/^Review what the evidence marks as needing a manual review/);
        expect(fix).not.toMatch(/npx skills/);
      }, 180_000);

      it.each([
        ["both locks list the skill", (): void => { write(projectLock(), projectLockText); write(userLock(), userLockText); }, /so it is unclear which one owns the install/],
        ["one lock is malformed and the other lists the skill", (): void => { write(projectLock(), "{ not json"); write(userLock(), userLockText); }, /./],
        ["the project lock is a link to a file that does not exist", (): void => { fs.symlinkSync("missing-lock.json", projectLock()); }, /is a link to a file that does not exist/],
      ])("fails closed when %s, in both scopes, with no command to run", (_name, seed, reason) => {
        seed();

        const runs: Array<{ cwd: string; flags: string[] }> = [
          { cwd: home, flags: [] },
          { cwd: inner, flags: ["--scope", "user"] },
        ];
        for (const { cwd, flags } of runs) {
          const status = skillsAt(cwd, "status", ...flags);
          expect(status.managedBy).toBeNull();
          expect(status.lockProblem?.reason).toMatch(reason);
          expect(status.fixes).toEqual([]);
          expect(status.manualReview.join(" ")).not.toMatch(/--force|\brm\b|npx/);
          expect(skillsAt(cwd, "upgrade", ...flags).targets.map((t) => t.action)).toEqual(["skipped", "skipped"]);
        }
        const init = at(project, ["init", "--agents", "", "--skill", project]);
        expect(init.stdout).toContain(`skipped   ${homeCopy(".claude")}`);
        copiesKept();
        expect(doctorFix(project, home)).not.toMatch(/skills (install|upgrade)|--force|\brm\b/);
      }, 180_000);

      it("a separate project keeps its own lock only, so the global lock does not hold it back", () => {
        write(userLock(), userLockText);
        write(path.join(project, ".agents", "skills", SKILL, "SKILL.md"), olderCopy);

        const status = skillsAt(project, "status", "--agents", "agents");
        expect(status.managedBy).toBeNull();
        expect(status.lockProblem).toBeNull();
        expect(skillsAt(project, "upgrade", "--agents", "agents").targets[0]).toMatchObject({ action: "updated", state: "current" });
        expect(loadShippedSkill(path.join(project, ".agents", "skills", SKILL, "SKILL.md")).version).toBe(release.packageVersion);
        copiesKept();
      }, 180_000);

      describe("with XDG_STATE_HOME set, which hides the default lock from the skills CLI but not the copies it described", () => {
        const xdgEnv = (): Record<string, string> => ({ XDG_STATE_HOME: path.join(home, "state") });
        const xdgLock = (): string => path.join(home, "state", "skills", ".skill-lock.json");
        const otherSkillLock = `${JSON.stringify({ dismissed: {}, skills: { "some-other-skill": { source: "owner/other", sourceType: "github" } }, version: 3 })}\n`;
        const emptyLock = `${JSON.stringify({ dismissed: {}, skills: {}, version: 3 })}\n`;
        const runs = (): Array<{ cwd: string; flags: string[] }> => [
          { cwd: home, flags: [] },
          { cwd: inner, flags: ["--scope", "user"] },
        ];
        const skillsXdg = (cwd: string, ...args: string[]): SkillsJson => {
          const res = at(cwd, ["skills", ...args, "--json"], xdgEnv());
          expect(res.status, res.stderr).toBe(0);
          return JSON.parse(res.stdout);
        };
        const initXdg = (cwd: string, agents: string): string => {
          const res = at(cwd, ["init", "--agents", agents, "--skill", cwd], xdgEnv());
          expect(res.status, res.stderr).toBe(0);
          return res.stdout;
        };
        const doctorXdg = (): { level: string; evidence: string[]; fix?: string } | undefined => {
          const res = at(project, ["doctor", home, "--json"], xdgEnv());
          const parsed: { checks: Array<{ id: string; level: string; evidence: string[]; fix?: string }> } = JSON.parse(res.stdout);
          return parsed.checks.find((c) => c.id === "agent.skill");
        };
        const skipped = (): string[] => ["skipped", "skipped"];

        it("the default lock owns the copy while the skills CLI reads another lock: nothing is overwritten and no command is printed", () => {
          write(userLock(), userLockText);
          const review = `The skills lock ${userLock()} lists ${SKILL}, but with XDG_STATE_HOME set the skills CLI reads ${xdgLock()} instead`;

          for (const { cwd, flags } of runs()) {
            const status = skillsXdg(cwd, "status", ...flags);
            expect(status.managedBy).toMatchObject({ lockFile: userLock(), sourceType: "github", source: "owner/repo" });
            expect(status.lockProblem).toBeNull();
            expect(status.fixes).toEqual([]);
            expect(status.manualReview).toHaveLength(1);
            expect(status.manualReview[0]).toContain(review);
            expect(status.manualReview[0]).not.toMatch(/npx skills (update|install|sync)/);
            expect(skillsXdg(cwd, "upgrade", ...flags).targets.map((t) => t.action)).toEqual(skipped());
            copiesKept();
          }

          const inits: Array<{ cwd: string; agents: string }> = [
            { cwd: project, agents: "" },
            { cwd: inner, agents: "claude" },
          ];
          for (const { cwd, agents } of inits) {
            expect(initXdg(cwd, agents)).toContain(`skipped   ${homeCopy(".claude")}  (managed by the skills CLI (${userLock()}))`);
            copiesKept();
          }

          const check = doctorXdg();
          expect(check?.level).toBe("warn");
          expect(check?.evidence).toContainEqual(`user: managed by the skills CLI (${userLock()})`);
          expect(check?.evidence).toContainEqual(expect.stringContaining(`user: needs a manual review: ${review}`));
          expect(check?.fix).toMatch(/^Review what the evidence marks as needing a manual review/);
          expect(check?.fix).not.toMatch(/skills (install|upgrade|update)/);
          copiesKept();
        }, 180_000);

        it("the XDG lock owns the copy and the default lock lists another skill: the global command is the right one", () => {
          write(xdgLock(), userLockText);
          write(userLock(), otherSkillLock);

          for (const { cwd, flags } of runs()) {
            const status = skillsXdg(cwd, "status", ...flags);
            expect(status.managedBy).toMatchObject({ lockFile: xdgLock(), source: "owner/repo" });
            expect(status.fixes).toEqual([`npx skills update ${SKILL} --global --yes`]);
            expect(status.manualReview).toEqual([]);
            expect(skillsXdg(cwd, "upgrade", ...flags).targets.map((t) => t.action)).toEqual(skipped());
            copiesKept();
          }
          expect(initXdg(project, "")).toContain(`skipped   ${homeCopy(".claude")}  (managed by the skills CLI (${xdgLock()}))`);
          copiesKept();
          expect(doctorXdg()?.fix).toContain(`npx skills update ${SKILL} --global --yes`);
        }, 180_000);

        it.each([
          [
            "both user locks list the skill and agree about the source",
            (): void => { write(xdgLock(), userLockText); write(userLock(), userLockText); },
            (): string => xdgLock(),
            /and so does the skills lock .+, so it is unclear which one owns the install/,
          ],
          [
            "both user locks list the skill and disagree about the source",
            (): void => { write(xdgLock(), userLockText.replace("owner/repo", "someone-else/other")); write(userLock(), userLockText); },
            (): string => xdgLock(),
            /and so does the skills lock .+, so it is unclear which one owns the install/,
          ],
          [
            "the default lock is malformed and the XDG lock lists the skill",
            (): void => { write(userLock(), "{ not json"); write(xdgLock(), userLockText); },
            (): string => userLock(),
            /is not valid JSON/,
          ],
          [
            "the XDG lock is malformed and the default lock lists the skill",
            (): void => { write(xdgLock(), "{ not json"); write(userLock(), userLockText); },
            (): string => xdgLock(),
            /is not valid JSON/,
          ],
          [
            "the project lock at HOME and the default lock both list the skill",
            (): void => { write(projectLock(), projectLockText); write(userLock(), userLockText); },
            (): string => projectLock(),
            /and so does the skills lock .+, so it is unclear which one owns the install/,
          ],
        ])("fails closed when %s, in both scopes, with no command to run", (_name, seed, flagged, reason) => {
          seed();

          for (const { cwd, flags } of runs()) {
            const status = skillsXdg(cwd, "status", ...flags);
            expect(status.managedBy).toBeNull();
            expect(status.lockProblem?.lockFile).toBe(flagged());
            expect(status.lockProblem?.reason).toMatch(reason);
            expect(status.fixes).toEqual([]);
            expect(status.manualReview.join(" ")).not.toMatch(/--force|\brm\b|npx/);
            expect(skillsXdg(cwd, "upgrade", ...flags).targets.map((t) => t.action)).toEqual(skipped());
          }
          expect(initXdg(project, "")).toContain(`skipped   ${homeCopy(".claude")}`);
          copiesKept();
          expect(doctorXdg()?.fix).not.toMatch(/skills (install|upgrade)|--force|\brm\b/);
        }, 180_000);

        it("counts one lock once when the XDG lock is the default lock reached through a link", () => {
          write(userLock(), userLockText);
          fs.mkdirSync(path.join(home, "state"), { recursive: true });
          fs.symlinkSync(path.join(home, ".agents"), path.join(home, "state", "skills"), "dir");

          for (const { cwd, flags } of runs()) {
            const status = skillsXdg(cwd, "status", ...flags);
            expect(status.lockProblem).toBeNull();
            expect(status.managedBy).toMatchObject({ lockFile: xdgLock() });
            expect(status.fixes).toEqual([`npx skills update ${SKILL} --global --yes`]);
            expect(status.manualReview).toEqual([]);
            expect(skillsXdg(cwd, "upgrade", ...flags).targets.map((t) => t.action)).toEqual(skipped());
          }
          copiesKept();
        }, 180_000);

        it("treats an XDG_STATE_HOME that is a link to ~/.agents as another place, so the default lock is unseen", () => {
          write(userLock(), userLockText);
          fs.symlinkSync(path.join(home, ".agents"), path.join(home, "state"), "dir");

          for (const { cwd, flags } of runs()) {
            const status = skillsXdg(cwd, "status", ...flags);
            expect(status.managedBy).toMatchObject({ lockFile: userLock() });
            expect(status.fixes).toEqual([]);
            expect(status.manualReview[0]).toContain(`the skills CLI reads ${xdgLock()} instead`);
            expect(skillsXdg(cwd, "upgrade", ...flags).targets.map((t) => t.action)).toEqual(skipped());
          }
          copiesKept();
        }, 180_000);

        it("treats a relative XDG_STATE_HOME as ambiguous: the default lock is not trusted and nothing is written", () => {
          write(userLock(), userLockText);
          const reads = path.join(fs.realpathSync(inner), "state", "skills", ".skill-lock.json");

          const res = at(inner, ["skills", "status", "--scope", "user", "--json"], { XDG_STATE_HOME: "state" });
          expect(res.status, res.stderr).toBe(0);
          const status: SkillsJson = JSON.parse(res.stdout);
          expect(status.managedBy).toBeNull();
          expect(status.lockProblem?.lockFile).toBe(userLock());
          expect(status.lockProblem?.reason).toContain('XDG_STATE_HOME is the relative path "state"');
          expect(status.lockProblem?.reason).toContain(`the skills CLI reads ${JSON.stringify(reads)} from the folder it runs in`);
          expect(status.lockProblem?.reason).toContain(`ignores a relative path and reads ${userLock()}`);
          expect(status.fixes).toEqual([]);
          expect(status.manualReview.join(" ")).not.toMatch(/--force|\brm\b|npx/);

          const upgrade = at(inner, ["skills", "upgrade", "--scope", "user", "--json"], { XDG_STATE_HOME: "state" });
          const applied: SkillsJson = JSON.parse(upgrade.stdout);
          expect(applied.targets.map((t) => t.action)).toEqual(skipped());
          copiesKept();
        }, 180_000);

        it("a relative XDG_STATE_HOME with a lock in neither place still upgrades", () => {
          const upgrade = at(inner, ["skills", "upgrade", "--scope", "user", "--agents", "agents", "--json"], { XDG_STATE_HOME: "state" });
          expect(upgrade.status, upgrade.stderr).toBe(0);
          const applied: SkillsJson = JSON.parse(upgrade.stdout);
          expect(applied.lockProblem).toBeNull();
          expect(applied.targets[0]).toMatchObject({ action: "updated" });
        }, 180_000);

        it("a separate project keeps its own lock only, so neither user lock holds it back", () => {
          write(userLock(), userLockText);
          write(xdgLock(), userLockText);
          write(path.join(project, ".agents", "skills", SKILL, "SKILL.md"), olderCopy);

          const status = skillsXdg(project, "status", "--agents", "agents");
          expect(status.managedBy).toBeNull();
          expect(status.lockProblem).toBeNull();
          expect(skillsXdg(project, "upgrade", "--agents", "agents").targets[0]).toMatchObject({ action: "updated", state: "current" });
          expect(loadShippedSkill(path.join(project, ".agents", "skills", SKILL, "SKILL.md")).version).toBe(release.packageVersion);
          copiesKept();
        }, 180_000);

        it.each([
          ["no lock anywhere", (): void => undefined],
          [
            "both user locks listing another skill only",
            (): void => { write(userLock(), otherSkillLock); write(xdgLock(), otherSkillLock); },
          ],
          [
            "both user locks with an empty skills map",
            (): void => { write(userLock(), emptyLock); write(xdgLock(), emptyLock); },
          ],
        ])("still upgrades with %s", (_name, seed) => {
          seed();

          for (const { cwd, flags } of runs()) expect(skillsXdg(cwd, "status", ...flags).lockProblem).toBeNull();
          const upgrade = skillsXdg(inner, "upgrade", "--scope", "user", "--agents", "agents");
          expect(upgrade.lockProblem).toBeNull();
          expect(upgrade.targets[0]).toMatchObject({ action: "updated" });
          expect(loadShippedSkill(homeCopy(".agents")).version).toBe(release.packageVersion);
        }, 180_000);
      });
    });
  });
});
