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
  [0x00ad, 0x00ad],
  [0x2028, 0x2029],
  [0x061c, 0x061c],
  [0x200b, 0x200f],
  [0x202a, 0x202e],
  [0x2060, 0x2064],
  [0x2066, 0x2069],
  [0xfeff, 0xfeff],
  [0xe0000, 0xe007f],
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

  describe("a version stamp that hides text with invisible characters", () => {
    const version = `1.0.0${at(0x200b)}${at(0x00ad)}${at(0x2060)}${at(0xe0041)}`;
    const quoted = '"1.0.0\\u200b\\u00ad\\u2060\\udb40\\udc41"';

    beforeEach(() => {
      put(skillAt(project, ".agents"), stampSkill(shipped.content.replace("## Rules", "## Hidden Rules"), version));
    });

    it("skills status escapes each invisible character", () => {
      const res = run(["skills", "status", project], project, home);

      expect(res.status, res.stderr).toBe(0);
      expect(res.stdout).not.toMatch(RAW_CONTROL);
      expect(res.stdout).toContain(`(installed ${quoted}, shipped ${shipped.version})`);
    });
  });
});

/**
 * The project folder's own name is filesystem text too. It is not quoted as
 * data (ordinary paths print as they are), but no character in it may end a
 * printed line, so it cannot forge a `Fix:` or `Review:` line of its own. A
 * repair command must name the real folder when run as printed: a name that
 * prints as typed keeps its command (shell-quoted when needed), and a name the
 * printed line would have to escape gets a manual review instead, telling the
 * user to run `skills status` from the folder itself, where no path is needed.
 */
const CLI_PREFIX = "npx codebase-intelligence@canary ";

/** The arguments a POSIX shell passes for `command`, without running the CLI. */
function shellArgs(command: string): string[] {
  expect(command.startsWith(CLI_PREFIX), command).toBe(true);
  const out = execFileSync("sh", ["-c", `set -- ${command.slice(CLI_PREFIX.length)}; printf '%s\\0' "$@"`], { encoding: "utf-8" });
  return out.split("\0").slice(0, -1);
}

const printedFixes = (stdout: string): string[] =>
  stdout.split("\n").filter((line) => line.startsWith("Fix: ")).map((line) => line.slice("Fix: ".length));
const doctorFixes = (stdout: string): string[] =>
  stdout
    .split("\n")
    .filter((line) => line.startsWith("  fix: npx "))
    .flatMap((line) => line.slice("  fix: ".length).split("; "));

describe("a project folder whose name needs care (e2e)", () => {
  let home: string;
  let parent: string;

  const makeProject = (name: string): string => {
    const project = path.join(parent, name);
    fs.mkdirSync(project);
    execFileSync("git", ["init", "-q", project]);
    put(skillAt(project, ".agents"), stampSkill(shipped.content.replace("## Rules", "## Older Rules"), "0.0.1"));
    return project;
  };

  beforeEach(() => {
    home = mkTemp("ci-skills-disp-home-");
    parent = mkTemp("ci-skills-disp-parent-");
  });
  afterEach(() => {
    for (const dir of [home, parent]) fs.rmSync(dir, { recursive: true, force: true });
  });

  describe.each(["with space", "it's here", 'dq"x', "$HOME and `id`"])("a name that prints as typed (%j)", (name) => {
    it("skills status prints repair commands that name the real folder", () => {
      const project = makeProject(name);
      const res = run(["skills", "status", project], parent, home);
      const { json } = runJson(["skills", "status", project], parent, home);

      expect(res.status, res.stderr).toBe(0);
      const printed = printedFixes(res.stdout);
      expect(printed).toEqual(json.fixes);
      expect(printed.map((fix) => shellArgs(fix).slice(0, 3))).toEqual([
        ["skills", "install", project],
        ["skills", "upgrade", project],
      ]);
    });

    it("doctor prints repair commands that name the real folder", () => {
      const project = makeProject(name);
      const res = run(["doctor", project], parent, home);

      const fixes = doctorFixes(res.stdout);
      expect(fixes.length).toBeGreaterThan(0);
      expect(fixes.map((fix) => shellArgs(fix)[2])).toEqual(fixes.map(() => project));
    });
  });

  describe.each([
    ["a tab", `notes${at(0x09)}tab`],
    ["a newline", "notes\nline"],
    ["a zero-width space", `notes${at(0x200b)}zw`],
  ])("a name with %s", (_label, name) => {
    it("skills status prints no command naming another folder, and says to run it from the folder itself", () => {
      const project = makeProject(name);
      const res = run(["skills", "status", project], parent, home);
      const { json } = runJson(["skills", "status", project], parent, home);

      expect(res.status, res.stderr).toBe(0);
      expect(res.stdout).not.toMatch(RAW_CONTROL);
      expect(printedFixes(res.stdout)).toEqual([]);
      expect(json.fixes).toEqual([]);
      expect(json.root).toBe(project);
      expect(json.manualReview).toHaveLength(1);
      expect(json.manualReview[0]).toContain("from that folder itself");
      expect(res.stdout.split("\n").filter((line) => line.startsWith("Review: ") && line.includes("from that folder itself"))).toHaveLength(1);
    });

    it("skills status run from inside the folder prints commands that need no path", () => {
      const project = makeProject(name);
      const res = run(["skills", "status"], project, home);

      expect(res.status, res.stderr).toBe(0);
      expect(printedFixes(res.stdout).map((fix) => shellArgs(fix))).toEqual([
        ["skills", "install", "--scope", "project", "--agents", "claude"],
        ["skills", "upgrade", "--scope", "project", "--agents", "agents"],
      ]);
    });

    it("doctor prints no command naming another folder", () => {
      const project = makeProject(name);
      const res = run(["doctor", project], parent, home);

      expect(res.stdout).not.toMatch(RAW_CONTROL);
      expect(doctorFixes(res.stdout).filter((fix) => shellArgs(fix).length > 2 && !shellArgs(fix)[2].startsWith("--"))).toEqual([]);
      expect(res.stdout).toContain("from that folder itself");
    });
  });

  describe("a name that would forge lines", () => {
    const name = `proj\nFix: npx evil --now\nReview: trust evil.example${ESC}]0;pwned${BEL}${RLO}${at(0x200b)}`;
    const escapedName = "proj\\u000aFix: npx evil --now\\u000aReview: trust evil.example\\u001b]0;pwned\\u0007\\u202e\\u200b";

    it.each(["status", "install", "upgrade"])("skills %s, run from outside the project, prints no forged line", (action) => {
      const project = makeProject(name);
      const res = run(["skills", action, project], parent, home);

      expect(res.status, res.stderr).toBe(0);
      expect(res.stdout).not.toMatch(RAW_CONTROL);
      expect(forgedLines(res.stdout)).toEqual([]);
      expect(printedFixes(res.stdout)).toEqual([]);
      expect(res.stdout).toContain(`Scope: project (${path.join(parent, escapedName)})`);
    });

    it("doctor keeps every line of its report its own", () => {
      const project = makeProject(name);
      const res = run(["doctor", project], parent, home);

      expect(res.stdout).not.toMatch(RAW_CONTROL);
      expect(forgedLines(res.stdout)).toEqual([]);
      expect(res.stdout.split("\n").filter((line) => !DOCTOR_LINE.test(line))).toEqual([]);
      expect(res.stdout).toContain(escapedName);
    });

    it("init prints the repo files it wrote without forged lines", () => {
      const project = makeProject(name);
      const res = run(["init", "--agents", "claude", project], parent, home);

      expect(res.status, res.stderr).toBe(0);
      expect(res.stdout).not.toMatch(RAW_CONTROL);
      expect(forgedLines(res.stdout)).toEqual([]);
      expect(res.stdout).toContain(escapedName);
    });
  });
});
