import { execFileSync, execSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { loadShippedSkill } from "../src/install/skills.js";
import { snapshotRealHome, type HomeSnapshot } from "./helpers/home-guard.js";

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

interface SkillsJson {
  scope: string;
  root: string;
  shipped: { version: string; source: string };
  targets: Array<{ agent: string; path: string; state: string; installedVersion: string | null; action?: string }>;
  summary: Record<string, number>;
}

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

  it("upgrade replaces an older-version copy, keeps an edited copy and leaves a symlink alone", () => {
    const olderVersion = repoSkill.replace(`version: "${pkg.version}"`, 'version: "0.0.1"');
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

  it("a copy installed by one canary is outdated under another, in both directions, and upgrade aligns it", () => {
    const sha = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678";
    const packed = runCanaryJob(stepScript("Stamp the canary"), sha);
    const project = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ci-skills-canary-proj-")));
    const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ci-skills-canary-home-")));
    try {
      const cliOf = (dir: string): string => path.join(dir, "dist", "cli.js");
      const runWith = (cli: string, ...args: string[]): SkillsJson => {
        const res = spawnSync("node", [cli, "skills", ...args, "--json"], {
          cwd: project,
          env: { ...process.env, HOME: home, USERPROFILE: home, XDG_STATE_HOME: "" },
          encoding: "utf-8",
        });
        expect(res.status, res.stderr).toBe(0);
        return JSON.parse(res.stdout);
      };

      const newer = cliOf(packed.packageDir);
      const committed = cliOf(repoRoot);

      runWith(newer, "install", "--agents", "agents");
      expect(runWith(newer, "status", "--agents", "agents").targets[0]).toMatchObject({ state: "current" });

      const backwards = runWith(committed, "status", "--agents", "agents").targets[0];
      expect(backwards).toMatchObject({ state: "outdated", installedVersion: packed.packageVersion });
      expect(runWith(committed, "upgrade", "--agents", "agents").targets[0]).toMatchObject({ action: "updated", state: "current" });

      const forwards = runWith(newer, "status", "--agents", "agents").targets[0];
      expect(forwards).toMatchObject({ state: "outdated", installedVersion: pkg.version });
      expect(runWith(newer, "upgrade", "--agents", "agents").targets[0]).toMatchObject({ action: "updated", state: "current" });
    } finally {
      fs.rmSync(project, { recursive: true, force: true });
      fs.rmSync(home, { recursive: true, force: true });
    }
  }, 180_000);
});
