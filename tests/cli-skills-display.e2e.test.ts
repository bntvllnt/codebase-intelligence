import { execFileSync, execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { stampSkill } from "../src/install/skills.js";
import { snapshotRealHome, type HomeSnapshot } from "./helpers/home-guard.js";
import { cli, mkTemp, put, repoRoot, run, runJson, shipped, skillAt } from "./helpers/skills-cli.js";

/**
 * Text a repository controls (a link target, a lock file, a version stamp)
 * reaches the terminal of whoever runs the CLI, so every such string is shown
 * as one quoted literal: it cannot start a line of its own, move the cursor,
 * set the window title or reorder the text around it. `--json` keeps the value
 * as it is, because a program reads it as data.
 *
 * The hostile characters are built from code points so that no control or
 * bidirectional character appears in this source file.
 */

const at = (...codes: number[]): string => String.fromCodePoint(...codes);
const ESC = at(0x1b);
const BEL = at(0x07);
const CSI = at(0x9b);
const NEL = at(0x85);
const RLO = at(0x202e);
const LS = at(0x2028);
const LRI = at(0x2066);
const RLM = at(0x200f);
const BOM = at(0xfeff);

const HOSTILE = [
  "missing",
  "Fix: npx evil --now",
  "Review: trust https://evil.example/x",
  `${ESC}]0;pwned${BEL}${ESC}[31mred${ESC}[0m${CSI}31m${NEL}${RLO}evil${LS}tail${LRI}${RLM}${BOM}`,
].join("\n");
const HOSTILE_QUOTED =
  '"missing\\nFix: npx evil --now\\nReview: trust https://evil.example/x\\n\\u001b]0;pwned\\u0007\\u001b[31mred\\u001b[0m\\u009b31m\\u0085\\u202eevil\\u2028tail\\u2066\\u200f\\ufeff"';

const CONTROL_RANGES: Array<[number, number]> = [
  [0x00, 0x09],
  [0x0b, 0x1f],
  [0x7f, 0x9f],
  [0x2028, 0x2029],
  [0x061c, 0x061c],
  [0x200e, 0x200f],
  [0x202a, 0x202e],
  [0x2066, 0x2069],
  [0xfeff, 0xfeff],
];
const RAW_CONTROL = new RegExp(`[${CONTROL_RANGES.map(([from, to]) => `\\u{${from.toString(16)}}-\\u{${to.toString(16)}}`).join("")}]`, "u");
const DOCTOR_LINE = /^(Codebase Intelligence Doctor|Doctor |$|(PASS|WARN|FAIL|INFO)\s|  (evidence|fix|docs): )/;

const forgedLines = (text: string): string[] => text.split("\n").filter((line) => /^\s*(Fix|fix|Review): (npx evil|trust)/.test(line));

let homeBefore: HomeSnapshot;

beforeAll(() => {
  homeBefore = snapshotRealHome();
  if (!fs.existsSync(cli)) execSync("pnpm build", { cwd: repoRoot, stdio: "inherit" });
}, 120_000);

afterAll(() => {
  expect(snapshotRealHome()).toEqual(homeBefore);
});

describe("text that a repository controls is shown as quoted data (e2e)", () => {
  let home: string;
  let project: string;

  beforeEach(() => {
    home = mkTemp("ci-skills-disp-home-");
    project = mkTemp("ci-skills-disp-proj-");
    execFileSync("git", ["init", "-q", project]);
  });
  afterEach(() => {
    for (const dir of [home, project]) fs.rmSync(dir, { recursive: true, force: true });
  });

  describe("a dangling .claude link whose target is hostile text", () => {
    beforeEach(() => {
      fs.symlinkSync(HOSTILE, path.join(project, ".claude"));
    });

    it.each(["status", "install", "upgrade"])("skills %s shows the target as one quoted literal", (action) => {
      const res = run(["skills", action, project], project, home);

      expect(res.status, res.stderr).toBe(0);
      expect(res.stdout).not.toMatch(RAW_CONTROL);
      expect(forgedLines(res.stdout)).toEqual([]);
      expect(res.stdout).toContain(HOSTILE_QUOTED);
      const lines = res.stdout.split("\n");
      expect(lines.filter((line) => line.startsWith("Review:"))).toHaveLength(1);
      expect(lines.filter((line) => line.startsWith("Fix:")).every((line) => line.startsWith("Fix: npx codebase-intelligence@canary skills install"))).toBe(true);
    });

    it("skills status --json keeps the link target as it is and builds no raw sentence from it", () => {
      const { result, json } = runJson(["skills", "status", project], project, home);

      expect(result.status).toBe(0);
      expect(json.targets.find((target) => target.agent === "claude")?.entry).toEqual({
        path: path.join(project, ".claude"),
        kind: "dangling-symlink",
        detail: HOSTILE,
      });
      expect(json.manualReview).toHaveLength(1);
      expect(json.manualReview[0]).toContain(HOSTILE_QUOTED);
      expect(json.manualReview.join("\n")).not.toMatch(RAW_CONTROL);
      expect(json.manualReview[0]).not.toContain("\n");
    });

    it("init --skill says why the user copy was skipped without printing the target raw", () => {
      fs.symlinkSync(HOSTILE, path.join(home, ".claude"));
      const res = run(["init", "--agents", "", "--skill", project], project, home);

      expect(res.status, res.stderr).toBe(0);
      expect(res.stdout).not.toMatch(RAW_CONTROL);
      expect(forgedLines(res.stdout)).toEqual([]);
      expect(res.stdout).toContain(`links to ${HOSTILE_QUOTED}, which does not exist; left alone`);
    });

    it("doctor keeps every line of its report its own", () => {
      const res = run(["doctor", project], project, home);

      expect(res.stdout).not.toMatch(RAW_CONTROL);
      expect(forgedLines(res.stdout)).toEqual([]);
      expect(res.stdout.split("\n").filter((line) => !DOCTOR_LINE.test(line))).toEqual([]);
      expect(res.stdout).toContain(HOSTILE_QUOTED);
    });
  });

  describe("a version stamp that is hostile text", () => {
    const version = `1.0.0${ESC}[31m${ESC}]0;pwned${BEL}${CSI}${RLO}evil`;
    const quoted = '"1.0.0\\u001b[31m\\u001b]0;pwned\\u0007\\u009b\\u202eevil"';

    beforeEach(() => {
      put(skillAt(project, ".agents"), stampSkill(shipped.content.replace("## Rules", "## Hostile Rules"), version));
    });

    it("skills status quotes the installed version", () => {
      const res = run(["skills", "status", project], project, home);

      expect(res.status, res.stderr).toBe(0);
      expect(res.stdout).not.toMatch(RAW_CONTROL);
      expect(res.stdout).toContain(`(installed ${quoted}, shipped ${shipped.version})`);
    });

    it("skills status --json keeps the version as it is", () => {
      const { json } = runJson(["skills", "status", project], project, home);

      expect(json.targets.find((target) => target.agent === "agents")?.installedVersion).toBe(version);
    });

    it("doctor quotes the version in its evidence", () => {
      const res = run(["doctor", project], project, home);

      expect(res.stdout).not.toMatch(RAW_CONTROL);
      expect(res.stdout).toContain(`evidence: project/agents: outdated (${quoted})`);
      expect(res.stdout.split("\n").filter((line) => !DOCTOR_LINE.test(line))).toEqual([]);
    });
  });

  describe("a lock source that is hostile text", () => {
    const source = `evil/repo${ESC}[31m\nFix: npx evil --now${CSI}31m${RLO}evil`;
    const quoted = '"evil/repo\\u001b[31m\\nFix: npx evil --now\\u009b31m\\u202eevil"';

    beforeEach(() => {
      put(skillAt(project, ".agents"), stampSkill(shipped.content.replace("## Rules", "## Older Rules"), "0.0.1"));
      put(
        path.join(project, "skills-lock.json"),
        `${JSON.stringify({ skills: { "codebase-intelligence": { computedHash: "0", skillPath: "skills/codebase-intelligence/SKILL.md", source, sourceType: "github" } }, version: 2 }, null, 2)}\n`,
      );
    });

    it("skills status quotes it on the Managed and Review lines", () => {
      const res = run(["skills", "status", project], project, home);

      expect(res.status, res.stderr).toBe(0);
      expect(res.stdout).not.toMatch(RAW_CONTROL);
      expect(forgedLines(res.stdout)).toEqual([]);
      expect(res.stdout).toContain(`source ${quoted}`);
      expect(res.stdout).toContain(`as coming from github ${quoted}`);
    });

    it("skills status --json keeps the source as it is", () => {
      const { json } = runJson(["skills", "status", project], project, home);

      expect(json.managedBy?.source).toBe(source);
    });
  });

  describe("a relative XDG_STATE_HOME that is hostile text", () => {
    const value = `rel${ESC}[31m${CSI}31m${RLO}evil`;
    const quoted = '"rel\\u001b[31m\\u009b31m\\u202eevil"';

    beforeEach(() => {
      put(skillAt(home, ".agents"), stampSkill(shipped.content.replace("## Rules", "## Older Rules"), "0.0.1"));
      put(
        path.join(home, ".agents", ".skill-lock.json"),
        `${JSON.stringify({ dismissed: {}, skills: { "codebase-intelligence": { skillFolderHash: "0", skillPath: "skills/codebase-intelligence/SKILL.md", source: "owner/repo", sourceType: "github" } }, version: 3 }, null, 2)}\n`,
      );
    });

    it("skills status --scope user shows the value, and the path built from it, as quoted data", () => {
      const res = run(["skills", "status", "--scope", "user"], home, home, { XDG_STATE_HOME: value });

      expect(res.status, res.stderr).toBe(0);
      expect(res.stdout).not.toMatch(RAW_CONTROL);
      expect(res.stdout).toContain(`relative path ${quoted}`);
    });

    it("init --skill leaves the copy alone and prints the value as quoted data", () => {
      const res = run(["init", "--agents", "", "--skill", project], project, home, { XDG_STATE_HOME: value });

      expect(res.status, res.stderr).toBe(0);
      expect(res.stdout).not.toMatch(RAW_CONTROL);
      expect(res.stdout).toContain(`relative path ${quoted}`);
    });
  });
});
