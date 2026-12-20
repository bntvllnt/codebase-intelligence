import { execFileSync, execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { stampSkill } from "../src/install/skills.js";
import { snapshotRealHome, type HomeSnapshot } from "./helpers/home-guard.js";
import { cli, mkTemp, put, repoRoot, run, shipped, skillAt } from "./helpers/skills-cli.js";

/**
 * `doctor`'s agent.skill fix must repair what it warns about. When a copy is
 * outdated or a link is broken and no command can repair it from where doctor
 * runs (the project path cannot be printed as typed, or only a person can
 * resolve a link), the fix is the manual review, never an install of other
 * copies that leaves the warning in place. When nothing is installed anywhere,
 * an install that makes the skill usable is still offered.
 */

const CLI_PREFIX = "npx codebase-intelligence@canary ";
const TAB = String.fromCodePoint(0x09);

interface DoctorCheckJson {
  id: string;
  level: string;
  evidence: string[];
  fix?: string;
}

/** The arguments a POSIX shell passes for `command`, without running anything. */
function shellArgs(command: string): string[] {
  expect(command.startsWith(CLI_PREFIX), command).toBe(true);
  const out = execFileSync("sh", ["-c", `set -- ${command.slice(CLI_PREFIX.length)}; printf '%s\\0' "$@"`], { encoding: "utf-8" });
  return out.split("\0").slice(0, -1);
}

function skillCheck(cwd: string, home: string, target: string): DoctorCheckJson {
  const res = run(["doctor", target, "--json"], cwd, home);
  const checks = (JSON.parse(res.stdout) as { checks: DoctorCheckJson[] }).checks;
  const check = checks.find((item) => item.id === "agent.skill");
  if (check === undefined) throw new Error(`no agent.skill check: ${res.stdout}`);
  return check;
}

const textFix = (stdout: string): string | undefined => {
  const lines = stdout.split("\n");
  const at = lines.findIndex((line) => line.includes("agent.skill"));
  return lines.slice(at + 1).find((line) => line.startsWith("  fix: "))?.slice("  fix: ".length);
};

const commands = (fix: string | undefined): string[] => (fix ?? "").split("; ").filter((part) => part.startsWith(CLI_PREFIX));

let homeBefore: HomeSnapshot;

beforeAll(() => {
  homeBefore = snapshotRealHome();
  if (!fs.existsSync(cli)) execSync("pnpm build", { cwd: repoRoot, stdio: "inherit" });
}, 120_000);

afterAll(() => {
  expect(snapshotRealHome()).toEqual(homeBefore);
});

describe("doctor's agent.skill fix repairs what it warns about (e2e)", () => {
  let home: string;
  let parent: string;

  const makeProject = (name: string): string => {
    const project = path.join(parent, name);
    fs.mkdirSync(project);
    execFileSync("git", ["init", "-q", project]);
    return project;
  };
  const outdatedAgentsCopy = (project: string): void => {
    put(skillAt(project, ".agents"), stampSkill(shipped.content.replace("## Rules", "## Older Rules"), "0.0.1"));
  };

  beforeEach(() => {
    home = mkTemp("ci-doctor-fix-home-");
    parent = mkTemp("ci-doctor-fix-parent-");
  });
  afterEach(() => {
    for (const dir of [home, parent]) fs.rmSync(dir, { recursive: true, force: true });
  });

  describe("an outdated project copy in a folder whose name holds a tab, run from outside", () => {
    let project: string;

    beforeEach(() => {
      project = makeProject(`tab${TAB}project`);
      outdatedAgentsCopy(project);
    });

    it("text: the fix is the manual review, with no install of other copies", () => {
      const res = run(["doctor", project], parent, home);

      const fix = textFix(res.stdout);
      expect(fix).toBeDefined();
      expect(commands(fix)).toEqual([]);
      expect(fix).toContain("manual review");
      expect(res.stdout).toContain("from that folder itself");
    });

    it("json: warns with the manual review as the fix, and the evidence says to run status from the folder itself", () => {
      const check = skillCheck(parent, home, project);

      expect(check.level).toBe("warn");
      expect(commands(check.fix)).toEqual([]);
      expect(check.fix).toContain("manual review");
      expect(check.evidence.some((line) => line.includes("from that folder itself"))).toBe(true);
    });

    it("from inside the folder, the printed fix upgrades the copy and doctor then passes", () => {
      const before = skillCheck(project, home, ".");
      const fixes = commands(before.fix);
      expect(fixes.map(shellArgs)).toEqual([["skills", "upgrade", "--scope", "project", "--agents", "agents"]]);

      for (const fix of fixes) expect(run(shellArgs(fix), project, home).status).toBe(0);

      expect(skillCheck(project, home, ".").level).toBe("pass");
      expect(fs.existsSync(skillAt(home, ".agents"))).toBe(false);
    });
  });

  it.each([
    ["dangling", (link: string) => fs.symlinkSync("missing-target", link)],
    ["looping", (link: string) => fs.symlinkSync(path.basename(link), link)],
  ])("a %s .claude link with every other copy missing gets the manual review, not an install", (_kind, makeLink) => {
    const project = makeProject("plain");
    makeLink(path.join(project, ".claude"));

    const check = skillCheck(parent, home, project);

    expect(check.level).toBe("warn");
    expect(commands(check.fix)).toEqual([]);
    expect(check.fix).toContain("manual review");
  });

  describe("controls", () => {
    it("an ordinary folder name keeps the upgrade command that names it, run from outside", () => {
      const project = makeProject("plain name");
      outdatedAgentsCopy(project);

      const check = skillCheck(parent, home, project);

      expect(commands(check.fix).map(shellArgs)).toEqual([["skills", "upgrade", project, "--scope", "project", "--agents", "agents"]]);
    });

    it("nothing installed anywhere, tab in the name: the user install is offered and makes doctor pass", () => {
      const project = makeProject(`tab${TAB}project`);

      const check = skillCheck(parent, home, project);
      const fixes = commands(check.fix);
      expect(fixes.map(shellArgs)).toEqual([["skills", "install", "--scope", "user", "--agents", "agents,claude"]]);

      for (const fix of fixes) expect(run(shellArgs(fix), parent, home).status).toBe(0);

      expect(skillCheck(parent, home, project).level).toBe("pass");
    });

    it("nothing installed anywhere, ordinary name: the project install names the real folder", () => {
      const project = makeProject("plain");

      const check = skillCheck(parent, home, project);

      expect(commands(check.fix).map(shellArgs)).toEqual([["skills", "install", project, "--scope", "project", "--agents", "agents,claude"]]);
    });
  });
});
