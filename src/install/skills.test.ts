import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { snapshotRealHome, type HomeSnapshot } from "../../tests/helpers/home-guard.js";
import { modeBitsApply } from "../../tests/helpers/permissions.js";
import type { ShippedSkill, SkillAgentId, SkillEntryKind, SkillsApplyReport, SkillsStatusReport } from "../types/index.js";
import {
  SKILL_AGENT_IDS,
  applySkills,
  describeSkillEntry,
  findRepoRoot,
  isSkillAgentId,
  isSkillScope,
  loadShippedSkill,
  quoteForDisplay,
  skillsCliLockFile,
  skillsStatus,
  stampSkill,
} from "./skills.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const unrelatedHome = path.join(os.tmpdir(), "ci-skills-unrelated-home");
const repoRoot = path.resolve(here, "..", "..");
const pkg: { version: string } = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf-8"));
const legacy = fs.readFileSync(path.join(repoRoot, "tests", "skill-fixtures", "legacy-SKILL.md"), "utf-8");
const withOlderBody = (content: string, version: string): string => stampSkill(content.replace("## Rules", "## Older Rules"), version);

let homeBefore: HomeSnapshot;
beforeAll(() => {
  homeBefore = snapshotRealHome();
});
afterAll(() => {
  expect(snapshotRealHome()).toEqual(homeBefore);
});

describe("the shipped skill file", () => {
  const shipped = loadShippedSkill();

  it("is the single copy, read from the package skills directory", () => {
    expect(shipped.source).toBe(path.join(repoRoot, "skills", "codebase-intelligence", "SKILL.md"));
    expect(shipped.content).toBe(fs.readFileSync(shipped.source, "utf-8"));
  });

  it("keeps name and description first in the frontmatter", () => {
    const lines = shipped.content.split("\n");
    expect(lines[0]).toBe("---");
    expect(lines[1]).toBe("name: codebase-intelligence");
    expect(lines[2]).toMatch(/^description: .+/);
    expect(lines[3]).toBe("metadata:");
  });

  it("records the package version (fails when package.json moves without `pnpm skill:stamp`)", () => {
    expect(shipped.version).toBe(pkg.version);
    expect(stampSkill(shipped.content, pkg.version)).toBe(shipped.content);
  });

  it("detects a body edit that was not re-stamped", () => {
    const edited = `${shipped.content}\nunstamped edit\n`;
    expect(stampSkill(edited, pkg.version)).not.toBe(edited);
  });

  it("tells agents how to check staleness and recheck the canary", () => {
    expect(shipped.content).toContain("codebase-intelligence skills status");
    expect(shipped.content).toContain("codebase-intelligence doctor");
    expect(shipped.content).toContain("--min-score");
  });

  it("uses the canary tag the package is published on, never latest", () => {
    expect(shipped.content).toContain("npx codebase-intelligence@canary");
    expect(shipped.content).toContain("npx codebase-intelligence@canary skills upgrade");
    expect(shipped.content).not.toContain("@latest");
  });

  it("separates commands to run as printed from links the user must review", () => {
    const text = shipped.content.replace(/\s+/g, " ");
    expect(text).toContain("`fixes` are safe, non-destructive commands");
    expect(text).toContain("`npx codebase-intelligence@canary skills …`");
    expect(text).toContain("`manualReview` lists what the CLI never changes and a person must resolve: links");
    expect(text).toContain("a skills lock file (the Vercel skills CLI's `skills-lock.json` or `.skill-lock.json`) that is unreadable or malformed");
    expect(text).toContain("(no `skills` map, a link to a missing file, or two locks that both list this skill)");
    expect(text).toContain("shown as quoted data");
    expect(text).toContain("While a lock problem is listed, `fixes` is empty and writes are skipped");
    expect(text).toContain("never delete, move, edit or replace a link, directory or lock file to clear one, never run `rm` for it");
    expect(text).toContain("never build a command from a source a lock records");
    expect(text).toContain("None is built from what a skills lock says.");
    expect(text).not.toMatch(/(^|[;&|]\s*)rm\s+-/);
  });

  it("triggers on health, check and CI work and on its own install and upgrade", () => {
    const description = /^description: (.+)$/m.exec(shipped.content)?.[1] ?? "";
    for (const word of ["health", "check", "doctor", "CI", "--min-score", "skills status", "skills install", "skills upgrade"]) {
      expect(description).toContain(word);
    }
    expect(description).not.toMatch(/: | #/);
  });

  it("states the version rule, skills CLI coexistence and the user-scope agent paths", () => {
    const text = shipped.content.replace(/\s+/g, " ");
    expect(text).toContain('the content differs from this CLI\'s", not "older"');
    expect(text).toContain("same content under another stamp");
    expect(text).toContain("have no order");
    expect(shipped.content).toContain("managedBy");
    expect(shipped.content).toContain("npx skills add -g");
    expect(shipped.content).toContain("~/.agents/skills");
    expect(shipped.content).toContain("~/.claude/skills");
  });
});

describe("stampSkill", () => {
  const plain = "---\nname: demo\ndescription: Demo.\n---\n\nBody.\n";

  it("adds a metadata block after name and description", () => {
    const stamped = stampSkill(plain, "1.2.3");
    const lines = stamped.split("\n");
    expect(lines.slice(0, 3)).toEqual(["---", "name: demo", "description: Demo."]);
    expect(lines[3]).toBe("metadata:");
    expect(lines[4]).toBe('  version: "1.2.3"');
    expect(lines[5]).toMatch(/^ {2}content-sha256: "[0-9a-f]{64}"$/);
    expect(stamped.endsWith("---\n\nBody.\n")).toBe(true);
  });

  it("is idempotent and keeps other metadata keys", () => {
    const withOther = "---\nname: demo\ndescription: Demo.\nmetadata:\n  author: me\n---\nBody.\n";
    const once = stampSkill(withOther, "1.2.3");
    expect(once).toContain("  author: me");
    expect(stampSkill(once, "1.2.3")).toBe(once);
  });

  it("changes the hash with the body but not with the version", () => {
    const hash = (text: string): string => /content-sha256: "([0-9a-f]{64})"/.exec(text)?.[1] ?? "";
    expect(hash(stampSkill(plain, "1.0.0"))).toBe(hash(stampSkill(plain, "2.0.0")));
    expect(hash(stampSkill(plain, "1.0.0"))).not.toBe(hash(stampSkill(`${plain}more\n`, "1.0.0")));
  });

  it("rejects text without a frontmatter block", () => {
    expect(() => stampSkill("# no frontmatter\n", "1.0.0")).toThrow(/frontmatter/);
  });
});

describe("guards and repo discovery", () => {
  it("accepts only the two skill agents and scopes", () => {
    expect([...SKILL_AGENT_IDS]).toEqual(["agents", "claude"]);
    expect(isSkillAgentId("claude")).toBe(true);
    expect(isSkillAgentId("cursor")).toBe(false);
    expect(isSkillScope("user")).toBe(true);
    expect(isSkillScope("both")).toBe(false);
  });

  it("finds the repo root from a nested directory and returns null outside one", () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), "ci-skills-repo-"));
    try {
      fs.mkdirSync(path.join(base, "repo", ".git"), { recursive: true });
      fs.mkdirSync(path.join(base, "repo", "src", "deep"), { recursive: true });
      fs.mkdirSync(path.join(base, "plain"), { recursive: true });
      expect(findRepoRoot(path.join(base, "repo", "src", "deep"))).toBe(path.join(base, "repo"));
      expect(findRepoRoot(path.join(base, "plain"))).toBeNull();
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  });

  it("does not count the home directory as a repository when told which one it is", () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), "ci-skills-home-repo-"));
    try {
      const home = path.join(base, "home");
      fs.mkdirSync(path.join(home, ".git"), { recursive: true });
      fs.mkdirSync(path.join(home, "work", "proj", "src"), { recursive: true });
      fs.mkdirSync(path.join(home, "work", "repo", ".git"), { recursive: true });
      const proj = path.join(home, "work", "proj", "src");

      expect(findRepoRoot(proj)).toBe(home);
      expect(findRepoRoot(proj, home)).toBeNull();
      expect(findRepoRoot(home, home)).toBeNull();
      expect(findRepoRoot(path.join(home, "work", "repo"), home)).toBe(path.join(home, "work", "repo"));

      const homeLink = path.join(base, "home-link");
      fs.symlinkSync(home, homeLink, "dir");
      expect(findRepoRoot(proj, homeLink)).toBeNull();
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  });

  it("never reads the home directory itself: callers inject the base", () => {
    const source = fs.readFileSync(path.join(here, "skills.ts"), "utf-8");
    expect(source).not.toMatch(/homedir|process\.env|from "os"/);
  });
});

describe("skills engine", () => {
  const shipped = loadShippedSkill();
  const older = withOlderBody(shipped.content, "0.0.1");
  const olderRelease = withOlderBody(shipped.content, "0.9.0");
  const customized = `${shipped.content}\nTeam rule: ask before refactoring.\n`;

  let base: string;
  beforeEach(() => {
    base = fs.mkdtempSync(path.join(os.tmpdir(), "ci-skills-engine-"));
  });
  afterEach(() => {
    fs.rmSync(base, { recursive: true, force: true });
  });

  const skillFile = (agent: "agents" | "claude"): string =>
    path.join(base, agent === "agents" ? ".agents" : ".claude", "skills", "codebase-intelligence", "SKILL.md");
  const put = (agent: "agents" | "claude", content: string): void => {
    fs.mkdirSync(path.dirname(skillFile(agent)), { recursive: true });
    fs.writeFileSync(skillFile(agent), content, "utf-8");
  };
  const status = (agent: "agents" | "claude"): string =>
    skillsStatus(shipped, { home: unrelatedHome, scope: "project", base, agents: [agent] }).targets[0].state;
  const apply = (flags: { create?: boolean; update?: boolean; force?: boolean; agents?: readonly SkillAgentId[] } = {}): SkillsApplyReport =>
    applySkills(shipped, { home: unrelatedHome, scope: "project", base, create: false, update: false, force: false, ...flags });

  it("reports missing when nothing is installed", () => {
    const report = skillsStatus(shipped, { home: unrelatedHome, scope: "project", base });
    expect(report.targets.map((t) => [t.agent, t.state])).toEqual([
      ["agents", "missing"],
      ["claude", "missing"],
    ]);
    expect(report.summary.missing).toBe(2);
    expect(report.targets[0].path).toBe(skillFile("agents"));
  });

  it("classifies current, outdated, customized and legacy copies", () => {
    put("agents", shipped.content);
    expect(status("agents")).toBe("current");

    put("agents", older);
    expect(status("agents")).toBe("outdated");
    expect(skillsStatus(shipped, { home: unrelatedHome, scope: "project", base, agents: ["agents"] }).targets[0].installedVersion).toBe("0.0.1");

    put("agents", olderRelease);
    expect(status("agents")).toBe("outdated");

    put("agents", legacy);
    expect(status("agents")).toBe("outdated");

    put("agents", customized);
    expect(status("agents")).toBe("customized");

    put("agents", `${olderRelease}\nlocal edit\n`);
    expect(status("agents")).toBe("customized");

    put("agents", "# my own skill, no frontmatter\n");
    expect(status("agents")).toBe("customized");
  });

  it("treats a CRLF checkout of the shipped file as current", () => {
    put("agents", shipped.content.replace(/\n/g, "\r\n"));
    expect(status("agents")).toBe("current");
  });

  it("reports symlinks (file and directory) and blocked entries without following them", () => {
    const outside = path.join(base, "outside");
    fs.mkdirSync(outside, { recursive: true });
    fs.writeFileSync(path.join(outside, "SKILL.md"), older, "utf-8");

    fs.mkdirSync(path.join(base, ".agents", "skills"), { recursive: true });
    fs.symlinkSync(outside, path.join(base, ".agents", "skills", "codebase-intelligence"), "dir");
    expect(status("agents")).toBe("symlink");

    fs.mkdirSync(path.dirname(skillFile("claude")), { recursive: true });
    fs.symlinkSync(path.join(outside, "SKILL.md"), skillFile("claude"));
    expect(status("claude")).toBe("symlink");

    fs.rmSync(path.join(base, ".agents"), { recursive: true });
    fs.mkdirSync(path.join(base, ".agents", "skills"), { recursive: true });
    fs.writeFileSync(path.join(base, ".agents", "skills", "codebase-intelligence"), "a file, not a directory");
    expect(status("agents")).toBe("blocked");
  });

  it("install creates missing targets and is idempotent byte for byte", () => {
    const first = apply({ create: true });
    expect(first.targets.map((t) => t.action)).toEqual(["created", "created"]);
    expect(first.targets.every((t) => t.state === "current" && t.installedVersion === shipped.version)).toBe(true);
    expect(fs.readFileSync(skillFile("agents"), "utf-8")).toBe(shipped.content);
    const mtime = fs.statSync(skillFile("claude")).mtimeMs;

    const second = apply({ create: true });
    expect(second.targets.map((t) => t.action)).toEqual(["unchanged", "unchanged"]);
    expect(fs.readFileSync(skillFile("claude"), "utf-8")).toBe(shipped.content);
    expect(fs.statSync(skillFile("claude")).mtimeMs).toBe(mtime);
  });

  it("install leaves outdated and customized files alone", () => {
    put("agents", older);
    put("claude", customized);
    const report = apply({ create: true });
    expect(report.targets.map((t) => t.action)).toEqual(["unchanged", "unchanged"]);
    expect(fs.readFileSync(skillFile("agents"), "utf-8")).toBe(older);
    expect(fs.readFileSync(skillFile("claude"), "utf-8")).toBe(customized);
  });

  it("upgrade replaces outdated copies only and leaves missing ones missing", () => {
    put("agents", olderRelease);
    const report = apply({ update: true, agents: ["agents", "claude"] });
    expect(report.targets.map((t) => [t.agent, t.action, t.state])).toEqual([
      ["agents", "updated", "current"],
      ["claude", "unchanged", "missing"],
    ]);
    expect(fs.readFileSync(skillFile("agents"), "utf-8")).toBe(shipped.content);
    expect(fs.existsSync(skillFile("claude"))).toBe(false);
  });

  it("upgrade skips customized files unless forced", () => {
    put("agents", customized);
    const skipped = apply({ update: true });
    expect(skipped.targets[0]).toMatchObject({ action: "skipped", state: "customized" });
    expect(fs.readFileSync(skillFile("agents"), "utf-8")).toBe(customized);

    const forced = apply({ update: true, force: true });
    expect(forced.targets[0]).toMatchObject({ action: "updated", state: "current" });
    expect(fs.readFileSync(skillFile("agents"), "utf-8")).toBe(shipped.content);
  });

  it("never replaces or follows symlinks, even with force, and leaves their targets untouched", () => {
    const outside = path.join(base, "outside");
    fs.mkdirSync(outside, { recursive: true });
    fs.writeFileSync(path.join(outside, "SKILL.md"), older, "utf-8");
    fs.mkdirSync(path.join(base, ".agents", "skills"), { recursive: true });
    fs.symlinkSync(outside, path.join(base, ".agents", "skills", "codebase-intelligence"), "dir");
    put("claude", older);
    fs.rmSync(skillFile("claude"));
    fs.symlinkSync(path.join(outside, "SKILL.md"), skillFile("claude"));

    const report = apply({ create: true, update: true, force: true });
    expect(report.targets.map((t) => [t.action, t.state])).toEqual([
      ["skipped", "symlink"],
      ["skipped", "symlink"],
    ]);
    expect(fs.lstatSync(path.join(base, ".agents", "skills", "codebase-intelligence")).isSymbolicLink()).toBe(true);
    expect(fs.lstatSync(skillFile("claude")).isSymbolicLink()).toBe(true);
    expect(fs.readFileSync(path.join(outside, "SKILL.md"), "utf-8")).toBe(older);
  });

  it("writes nothing outside the skill files", () => {
    fs.mkdirSync(path.join(base, ".claude", "skills", "other"), { recursive: true });
    fs.writeFileSync(path.join(base, ".claude", "skills", "other", "SKILL.md"), "other skill\n");
    fs.writeFileSync(path.join(base, ".claude", "settings.json"), "{}\n");
    fs.writeFileSync(path.join(base, "AGENTS.md"), "mine\n");

    apply({ create: true });

    const written: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else written.push(path.relative(base, full));
      }
    };
    walk(base);
    expect(written.sort()).toEqual(
      [
        ".agents/skills/codebase-intelligence/SKILL.md",
        ".claude/settings.json",
        ".claude/skills/codebase-intelligence/SKILL.md",
        ".claude/skills/other/SKILL.md",
        "AGENTS.md",
      ].sort(),
    );
    expect(fs.readFileSync(path.join(base, ".claude", "settings.json"), "utf-8")).toBe("{}\n");
  });

  it("follows a newer shipped release: a current copy becomes outdated, and upgrade replaces it", () => {
    put("agents", shipped.content);
    const newerPath = path.join(base, "newer-SKILL.md");
    fs.writeFileSync(newerPath, stampSkill(shipped.content.replace("## Rules", "## Newer Rules"), "9.9.9"), "utf-8");
    const newer = loadShippedSkill(newerPath);

    expect(skillsStatus(newer, { home: unrelatedHome, scope: "project", base, agents: ["agents"] }).targets[0].state).toBe("outdated");
    applySkills(newer, { home: unrelatedHome, scope: "project", base, create: false, update: true, force: false, agents: ["agents"] });
    expect(fs.readFileSync(skillFile("agents"), "utf-8")).toBe(newer.content);
  });

  it("refuses a shipped file with no version marker", () => {
    const bare = path.join(base, "bare-SKILL.md");
    fs.writeFileSync(bare, "---\nname: x\ndescription: y\n---\nbody\n", "utf-8");
    expect(() => loadShippedSkill(bare)).toThrow(/metadata\.version/);
  });
});

interface Fixture {
  base: string;
  outside: string;
}

function listTree(dir: string): string[] {
  const out: string[] = [];
  const walk = (current: string): void => {
    for (const name of fs.readdirSync(current).sort()) {
      const full = path.join(current, name);
      const stat = fs.lstatSync(full);
      const rel = path.relative(dir, full);
      if (stat.isSymbolicLink()) out.push(`${rel} -> ${fs.readlinkSync(full)}`);
      else if (stat.isDirectory()) {
        out.push(`${rel}/`);
        walk(full);
      } else out.push(`${rel} ${fs.readFileSync(full, "utf-8").length.toString()}`);
    }
  };
  walk(dir);
  return out;
}

describe("content rule across version stamps", () => {
  const current = loadShippedSkill();
  let fixture: Fixture;

  beforeEach(() => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), "ci-skills-rule-"));
    fixture = { base, outside: path.join(base, "elsewhere") };
  });
  afterEach(() => {
    fs.rmSync(fixture.base, { recursive: true, force: true });
  });

  const skillFile = (): string => path.join(fixture.base, ".agents", "skills", "codebase-intelligence", "SKILL.md");
  const install = (content: string): void => {
    fs.mkdirSync(path.dirname(skillFile()), { recursive: true });
    fs.writeFileSync(skillFile(), content, "utf-8");
  };
  const canary = (sha: string, edit: (text: string) => string = (text) => text): ShippedSkill => {
    const file = path.join(fixture.base, `canary-${sha}.md`);
    fs.writeFileSync(file, stampSkill(edit(current.content), `3.0.0-canary.${sha}`), "utf-8");
    return loadShippedSkill(file);
  };
  const stateWith = (cli: ShippedSkill): string => skillsStatus(cli, { home: unrelatedHome, scope: "project", base: fixture.base, agents: ["agents"] }).targets[0].state;
  const upgradeWith = (cli: ShippedSkill): string =>
    applySkills(cli, { home: unrelatedHome, scope: "project", base: fixture.base, agents: ["agents"], create: false, update: true, force: false }).targets[0].action;

  it.each([current.version, "3.0.0-canary.aaaaaaa", "3.0.0-canary.zzzzzzz", "99.0.0", "0.0.1"])(
    "a copy with the shipped content under version %s is current",
    (version) => {
      install(stampSkill(current.content, version));
      expect(stateWith(current)).toBe("current");
    },
  );

  it("is current both ways between two canaries with the same content, and upgrade leaves the file alone", () => {
    const a = canary("aaaaaaa");
    const b = canary("zzzzzzz");
    install(a.content);
    const mtime = fs.statSync(skillFile()).mtimeMs;
    expect(stateWith(a)).toBe("current");
    expect(stateWith(b)).toBe("current");

    expect(upgradeWith(b)).toBe("unchanged");
    expect(fs.readFileSync(skillFile(), "utf-8")).toBe(a.content);
    expect(fs.statSync(skillFile()).mtimeMs).toBe(mtime);
  });

  it("is outdated in both directions when the content differs, and still customized once edited", () => {
    const a = canary("aaaaaaa", (text) => text.replace("## Rules", "## Rules (a)"));
    const b = canary("bbbbbbb", (text) => text.replace("## Rules", "## Rules (b)"));
    install(a.content);
    expect(stateWith(b)).toBe("outdated");
    install(b.content);
    expect(stateWith(a)).toBe("outdated");

    install(`${b.content}\nlocal rule\n`);
    expect(stateWith(a)).toBe("customized");
    expect(upgradeWith(a)).toBe("skipped");
  });

  describe("a copy written by a newer CLI", () => {
    const cliAt = (version: string): ShippedSkill => {
      const file = path.join(fixture.base, `cli-${version}.md`);
      fs.writeFileSync(file, stampSkill(current.content, version), "utf-8");
      return loadShippedSkill(file);
    };
    const copyAt = (version: string, edit = (text: string): string => text.replace("## Rules", "## Other Rules")): string =>
      stampSkill(edit(current.content), version);
    const applyWith = (cli: ShippedSkill, force: boolean): string =>
      applySkills(cli, { home: unrelatedHome, scope: "project", base: fixture.base, agents: ["agents"], create: true, update: true, force }).targets[0].action;

    it.each([
      ["3.0.0-canary.aaaaaaa", "3.1.0", "newer"],
      ["3.0.0-canary.aaaaaaa", "3.0.0", "newer"],
      ["3.0.0-canary.aaaaaaa", "4.0.0-canary.bbbbbbb", "newer"],
      ["3.0.0", "3.0.1", "newer"],
      ["3.0.0-canary.aaaaaaa", "2.9.9", "outdated"],
      ["3.0.0-canary.aaaaaaa", "3.0.0-canary.zzzzzzz", "outdated"],
      ["3.0.0", "3.0.0-canary.zzzzzzz", "outdated"],
      ["3.0.0", "3.0.0", "outdated"],
      ["3.1.0", "3.0.9", "outdated"],
      ["3.0.0", "not-a-version", "outdated"],
      ["not-a-version", "3.1.0", "outdated"],
    ])("with the CLI at %s, a copy at %s with other content is %s", (cliVersion, copyVersion, expected) => {
      install(copyAt(copyVersion));
      expect(stateWith(cliAt(cliVersion))).toBe(expected);
    });

    it("is never newer when the content is the same: that is current", () => {
      install(stampSkill(current.content, "9.9.9"));
      expect(stateWith(cliAt("3.0.0"))).toBe("current");
    });

    it("stays customized once edited, whatever its version", () => {
      install(`${copyAt("9.9.9")}\nlocal rule\n`);
      expect(stateWith(cliAt("3.0.0"))).toBe("customized");
    });

    it("is skipped by upgrade, untouched by install, and replaced only with force", () => {
      const copy = copyAt("3.1.0");
      install(copy);
      const cli = cliAt("3.0.0-canary.aaaaaaa");
      const mtime = fs.statSync(skillFile()).mtimeMs;

      expect(applyWith(cli, false)).toBe("skipped");
      expect(fs.readFileSync(skillFile(), "utf-8")).toBe(copy);
      expect(fs.statSync(skillFile()).mtimeMs).toBe(mtime);
      expect(skillsStatus(cli, { home: unrelatedHome, scope: "project", base: fixture.base, agents: ["agents"] }).fixes).toEqual([]);

      expect(applySkills(cli, { home: unrelatedHome, scope: "project", base: fixture.base, agents: ["agents"], create: true, update: false, force: false }).targets[0].action).toBe(
        "unchanged",
      );
      expect(fs.readFileSync(skillFile(), "utf-8")).toBe(copy);

      expect(applyWith(cli, true)).toBe("updated");
      expect(fs.readFileSync(skillFile(), "utf-8")).toBe(cli.content);
    });
  });
});

describe("agent selection and write safety", () => {
  const shipped = loadShippedSkill();
  let fixture: Fixture;

  beforeEach(() => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), "ci-skills-safety-"));
    fixture = { base, outside: fs.mkdtempSync(path.join(os.tmpdir(), "ci-skills-safety-out-")) };
  });
  afterEach(() => {
    fs.rmSync(fixture.base, { recursive: true, force: true });
    fs.rmSync(fixture.outside, { recursive: true, force: true });
  });

  const skillFile = (agent: "agents" | "claude"): string =>
    path.join(fixture.base, agent === "agents" ? ".agents" : ".claude", "skills", "codebase-intelligence", "SKILL.md");
  const writeAll = (agents: readonly SkillAgentId[]): SkillsApplyReport =>
    applySkills(shipped, { home: unrelatedHome, scope: "project", base: fixture.base, agents, create: true, update: true, force: true });

  it("ignores duplicate agents for status and for writes, keeping first-seen order", () => {
    const agents: SkillAgentId[] = ["claude", "agents", "claude", "agents"];
    expect(skillsStatus(shipped, { home: unrelatedHome, scope: "project", base: fixture.base, agents }).targets.map((t) => t.agent)).toEqual(["claude", "agents"]);

    const report = writeAll(agents);
    expect(report.targets.map((t) => [t.agent, t.action])).toEqual([
      ["claude", "created"],
      ["agents", "created"],
    ]);
    expect(report.summary).toEqual({ created: 2, updated: 0, unchanged: 0, skipped: 0, failed: 0 });
  });

  describe("a write that fails", () => {
    const refused = modeBitsApply();
    const claudeDir = (): string => path.join(fixture.base, ".claude");
    const apply = (flags: { create?: boolean; update?: boolean }): SkillsApplyReport =>
      applySkills(shipped, { home: unrelatedHome, scope: "project", base: fixture.base, agents: ["agents", "claude"], create: false, update: false, force: false, ...flags });

    it("is reported on its own target while the other targets are still written, and a write the folder allows is not reported as failed", () => {
      fs.mkdirSync(claudeDir());
      fs.chmodSync(claudeDir(), 0o555);
      try {
        const report = apply({ create: true });
        expect(report.targets[0].error).toBeNull();
        expect(fs.readFileSync(skillFile("agents"), "utf-8")).toBe(shipped.content);
        if (refused) {
          expect(report.targets.map((t) => [t.agent, t.action, t.state])).toEqual([
            ["agents", "created", "current"],
            ["claude", "failed", "missing"],
          ]);
          expect(report.targets[1].error).toMatch(/EACCES/);
          expect(report.summary).toEqual({ created: 1, updated: 0, unchanged: 0, skipped: 0, failed: 1 });
          expect(fs.existsSync(skillFile("claude"))).toBe(false);
        } else {
          expect(report.targets.map((t) => [t.agent, t.action, t.state])).toEqual([
            ["agents", "created", "current"],
            ["claude", "created", "current"],
          ]);
          expect(report.targets[1].error).toBeNull();
          expect(report.summary).toEqual({ created: 2, updated: 0, unchanged: 0, skipped: 0, failed: 0 });
          expect(fs.readFileSync(skillFile("claude"), "utf-8")).toBe(shipped.content);
        }
      } finally {
        fs.chmodSync(claudeDir(), 0o755);
      }
    });

    it("leaves an outdated copy and its folder untouched when the replacement cannot be written, and replaces it when the folder allows the write", () => {
      const older = withOlderBody(shipped.content, "0.0.1");
      fs.mkdirSync(path.dirname(skillFile("claude")), { recursive: true });
      fs.writeFileSync(skillFile("claude"), older, "utf-8");
      const folder = path.dirname(skillFile("claude"));
      fs.chmodSync(folder, 0o555);
      try {
        const report = apply({ update: true });
        if (refused) {
          expect(report.targets.map((t) => [t.agent, t.action, t.state])).toEqual([
            ["agents", "unchanged", "missing"],
            ["claude", "failed", "outdated"],
          ]);
          expect(report.targets[1].error).toMatch(/EACCES/);
          expect(report.summary.failed).toBe(1);
          expect(fs.readFileSync(skillFile("claude"), "utf-8")).toBe(older);
          expect(fs.readdirSync(folder)).toEqual(["SKILL.md"]);
        } else {
          expect(report.targets.map((t) => [t.agent, t.action, t.state])).toEqual([
            ["agents", "unchanged", "missing"],
            ["claude", "updated", "current"],
          ]);
          expect(report.summary.failed).toBe(0);
          expect(fs.readFileSync(skillFile("claude"), "utf-8")).toBe(shipped.content);
          expect(fs.readdirSync(folder)).toEqual(["SKILL.md"]);
        }
      } finally {
        fs.chmodSync(folder, 0o755);
      }
    });

    it("gives every target an error field that is null unless it failed", () => {
      const report = apply({ create: true });
      expect(report.targets.map((t) => t.error)).toEqual([null, null]);
    });
  });

  interface LinkCase {
    name: string;
    build: (fx: Fixture) => void;
    entry: (fx: Fixture) => { path: string; kind: SkillEntryKind };
    state: "symlink" | "blocked";
  }
  const agentsDir = (fx: Fixture): string => path.join(fx.base, ".agents");
  const skillsDir = (fx: Fixture): string => path.join(fx.base, ".agents", "skills");
  const skillDir = (fx: Fixture): string => path.join(fx.base, ".agents", "skills", "codebase-intelligence");
  const cases: LinkCase[] = [
    {
      name: ".agents links to an empty directory",
      build: (fx) => {
        fs.symlinkSync(fx.outside, agentsDir(fx), "dir");
      },
      entry: (fx) => ({ path: agentsDir(fx), kind: "symlink-without-skill" }),
      state: "symlink",
    },
    {
      name: ".agents/skills links to an empty directory",
      build: (fx) => {
        fs.mkdirSync(agentsDir(fx));
        fs.symlinkSync(fx.outside, skillsDir(fx), "dir");
      },
      entry: (fx) => ({ path: skillsDir(fx), kind: "symlink-without-skill" }),
      state: "symlink",
    },
    {
      name: "the skill directory links to an empty directory",
      build: (fx) => {
        fs.mkdirSync(skillsDir(fx), { recursive: true });
        fs.symlinkSync(fx.outside, skillDir(fx), "dir");
      },
      entry: (fx) => ({ path: skillDir(fx), kind: "symlink-without-skill" }),
      state: "symlink",
    },
    {
      name: ".agents is a dangling link",
      build: (fx) => {
        fs.symlinkSync(path.join(fx.outside, "missing"), agentsDir(fx), "dir");
      },
      entry: (fx) => ({ path: agentsDir(fx), kind: "dangling-symlink" }),
      state: "symlink",
    },
    {
      name: ".agents links to a directory that holds a skill",
      build: (fx) => {
        fs.mkdirSync(path.join(fx.outside, "skills", "codebase-intelligence"), { recursive: true });
        fs.writeFileSync(path.join(fx.outside, "skills", "codebase-intelligence", "SKILL.md"), "someone else's copy\n");
        fs.symlinkSync(fx.outside, agentsDir(fx), "dir");
      },
      entry: (fx) => ({ path: agentsDir(fx), kind: "symlink" }),
      state: "symlink",
    },
    {
      name: "SKILL.md is a dangling link inside a real directory",
      build: (fx) => {
        fs.mkdirSync(skillDir(fx), { recursive: true });
        fs.symlinkSync(path.join(fx.outside, "gone.md"), path.join(skillDir(fx), "SKILL.md"));
      },
      entry: (fx) => ({ path: path.join(skillDir(fx), "SKILL.md"), kind: "dangling-symlink" }),
      state: "symlink",
    },
    {
      name: ".agents is a regular file",
      build: (fx) => {
        fs.writeFileSync(agentsDir(fx), "not a directory\n");
      },
      entry: (fx) => ({ path: agentsDir(fx), kind: "unexpected-type", detail: "directory" }),
      state: "blocked",
    },
    {
      name: "SKILL.md is a directory",
      build: (fx) => {
        fs.mkdirSync(path.join(skillDir(fx), "SKILL.md"), { recursive: true });
      },
      entry: (fx) => ({ path: path.join(skillDir(fx), "SKILL.md"), kind: "unexpected-type", detail: "file" }),
      state: "blocked",
    },
  ];

  it.each(cases)("never writes through, even forced: $name", ({ build, entry, state }) => {
    build(fixture);
    const before = [listTree(fixture.base), listTree(fixture.outside)];
    const expected = entry(fixture);

    const status = skillsStatus(shipped, { home: unrelatedHome, scope: "project", base: fixture.base, agents: ["agents"] }).targets[0];
    expect(status.state).toBe(state);
    expect(status.entry).toMatchObject(expected);

    const report = writeAll(["agents"]);
    expect(report.targets[0]).toMatchObject({ action: "skipped", state });
    expect([listTree(fixture.base), listTree(fixture.outside)]).toEqual(before);
  });

  it("replaces a file through a temp file in the same directory, leaves nothing behind and keeps its permissions", () => {
    writeAll(["claude"]);
    const file = skillFile("claude");
    fs.writeFileSync(file, withOlderBody(shipped.content, "0.0.1"), "utf-8");
    fs.chmodSync(file, 0o600);

    const report = applySkills(shipped, { home: unrelatedHome, scope: "project", base: fixture.base, agents: ["claude"], create: false, update: true, force: false });
    expect(report.targets[0].action).toBe("updated");
    expect(fs.readdirSync(path.dirname(file))).toEqual(["SKILL.md"]);
    expect(fs.readFileSync(file, "utf-8")).toBe(shipped.content);
    if (process.platform !== "win32") expect(fs.statSync(file).mode & 0o777).toBe(0o600);
  });
});

describe("installs owned by the skills CLI", () => {
  const shipped = loadShippedSkill();
  const older = withOlderBody(shipped.content, "0.0.1");
  const entry = { computedHash: "c80ceec304cb50e356b9f29b60dd2f6b977e8fbdc04946db101504823decceb7", source: "bntvllnt/codebase-intelligence", sourceType: "github" };
  let fixture: Fixture;

  beforeEach(() => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), "ci skills owned-"));
    fixture = { base, outside: path.join(base, "unused") };
  });
  afterEach(() => {
    fs.rmSync(fixture.base, { recursive: true, force: true });
  });

  const writeLock = (file: string, skills: unknown): void => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, typeof skills === "string" ? skills : JSON.stringify({ version: 2, skills }));
  };
  const projectLock = (): string => path.join(fixture.base, "skills-lock.json");
  const installOlder = (): string => {
    const file = path.join(fixture.base, ".agents", "skills", "codebase-intelligence", "SKILL.md");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, older, "utf-8");
    return file;
  };
  const status = (extra: { scope?: "project" | "user"; cwd?: string; xdgStateHome?: string } = {}): SkillsStatusReport =>
    skillsStatus(shipped, { home: unrelatedHome, scope: "project", base: fixture.base, agents: ["agents"], ...extra });
  const lockReview = (lockFile: string, reason: string): string =>
    `The skills lock ${lockFile} ${reason}. Writes are skipped while it is unclear whether the skills CLI owns this install, and nothing here edits or removes the lock: review it yourself, then run \`skills status\` again.`;

  it("finds the lock exactly where the skills CLI writes it", () => {
    const repo = path.join(fixture.base, "repo");
    const userHome = path.join(fixture.base, "user-home");
    const state = path.join(fixture.base, "state");
    expect(skillsCliLockFile({ scope: "project", base: repo })).toBe(path.join(repo, "skills-lock.json"));
    expect(skillsCliLockFile({ scope: "user", base: userHome })).toBe(path.join(userHome, ".agents", ".skill-lock.json"));
    expect(skillsCliLockFile({ scope: "user", base: userHome, xdgStateHome: state })).toBe(path.join(state, "skills", ".skill-lock.json"));
    expect(skillsCliLockFile({ scope: "user", base: userHome, xdgStateHome: "" })).toBe(path.join(userHome, ".agents", ".skill-lock.json"));
  });

  it("reads the source facts from the lock entry", () => {
    writeLock(projectLock(), { "codebase-intelligence": entry });
    expect(status().managedBy).toEqual({
      tool: "skills-cli",
      lockFile: projectLock(),
      sourceType: "github",
      source: "bntvllnt/codebase-intelligence",
      updatable: false,
    });
  });

  it.each([
    ["github", "bntvllnt/codebase-intelligence", "skills/codebase-intelligence/SKILL.md", true],
    ["gitlab", "group/repo", "skills/codebase-intelligence/SKILL.md", true],
    ["git", "https://example.invalid/repo.git", "skills/codebase-intelligence/SKILL.md", true],
    ["github", "bntvllnt/codebase-intelligence", undefined, false],
    ["github", "bntvllnt/codebase-intelligence", "", false],
    ["github", undefined, "skills/codebase-intelligence/SKILL.md", false],
    ["local", "../src-skill", "skills/codebase-intelligence/SKILL.md", false],
    ["node_modules", "codebase-intelligence", "skills/codebase-intelligence/SKILL.md", false],
    ["well-known", "https://example.invalid", "skills/codebase-intelligence/SKILL.md", false],
    ["download", "https://example.invalid/skill.zip", "skills/codebase-intelligence/SKILL.md", false],
    [undefined, "bntvllnt/codebase-intelligence", "skills/codebase-intelligence/SKILL.md", false],
  ])("marks a %s source %s with skill path %s as updatable: %s", (sourceType, source, skillPath, updatable) => {
    writeLock(projectLock(), { "codebase-intelligence": { ...entry, sourceType, source, skillPath } });
    expect(status().managedBy?.updatable).toBe(updatable);
  });

  it.each([
    ["no lock file", undefined],
    ["a lock whose skills map is empty", JSON.stringify({ version: 2, skills: {} })],
    ["a lock with another skill only", JSON.stringify({ version: 2, skills: { other: entry } })],
  ])("treats %s as not managed, so upgrade works as usual", (_name, lock) => {
    if (lock !== undefined) writeLock(projectLock(), lock);
    const file = installOlder();
    expect(status().managedBy).toBeNull();
    expect(status().lockProblem).toBeNull();
    const report = applySkills(shipped, { home: unrelatedHome, scope: "project", base: fixture.base, agents: ["agents"], create: false, update: true, force: false });
    expect(report.targets[0].action).toBe("updated");
    expect(fs.readFileSync(file, "utf-8")).toBe(shipped.content);
  });

  it.each([
    ["a lock that is not JSON", "{ nope", "is not valid JSON"],
    ["a lock that is an array", "[]", "is not a JSON object"],
    ["a lock with a version and no skills map", JSON.stringify({ version: 2 }), "has no skills map"],
    ["a lock that is an empty object", "{}", "has no skills map"],
    ["a lock whose skills value is an array", JSON.stringify({ version: 2, skills: [] }), "has a skills value that is not an object"],
    [
      "a lock whose entry is not an object",
      JSON.stringify({ version: 2, skills: { "codebase-intelligence": "yes" } }),
      "lists codebase-intelligence as something other than an object",
    ],
  ])("fails closed on %s: nothing is written without force, and the problem is reported", (_name, lock, reason) => {
    writeLock(projectLock(), lock);
    const file = installOlder();
    const apply = (force: boolean): SkillsApplyReport =>
      applySkills(shipped, { home: unrelatedHome, scope: "project", base: fixture.base, agents: ["agents"], create: true, update: true, force });

    const review = lockReview(projectLock(), reason);

    expect(status().managedBy).toBeNull();
    expect(status().lockProblem).toEqual({ lockFile: projectLock(), reason });
    expect(status().fixes).toEqual([]);
    expect(status().manualReview).toEqual([review]);

    const skipped = apply(false);
    expect(skipped.targets[0].action).toBe("skipped");
    expect(skipped.lockProblem).toEqual({ lockFile: projectLock(), reason });
    expect(skipped.fixes).toEqual([]);
    expect(skipped.manualReview).toEqual([review]);
    expect(fs.readFileSync(file, "utf-8")).toBe(older);
    expect(review).not.toMatch(/--force|\brm\b|npx/);

    expect(apply(true).targets[0].action).toBe("updated");
    expect(fs.readFileSync(file, "utf-8")).toBe(shipped.content);
  });

  it.each([
    ["a lock with a version and no skills map", JSON.stringify({ version: 3 })],
    ["a lock that is an empty object", "{}"],
  ])("fails closed in user scope on %s, in the home lock and in the XDG lock", (_name, text) => {
    const xdgStateHome = path.join(fixture.base, "state");
    const locations = [
      { xdg: undefined, lock: path.join(fixture.base, ".agents", ".skill-lock.json") },
      { xdg: xdgStateHome, lock: path.join(xdgStateHome, "skills", ".skill-lock.json") },
    ];
    for (const { xdg, lock } of locations) {
      writeLock(lock, text);
      const file = installOlder();
      const options = { scope: "user", base: fixture.base, home: fixture.base, agents: ["agents"], xdgStateHome: xdg } as const;

      const report = skillsStatus(shipped, options);
      expect(report.lockProblem).toEqual({ lockFile: lock, reason: "has no skills map" });
      expect(report.fixes).toEqual([]);
      expect(report.manualReview).toEqual([lockReview(lock, "has no skills map")]);

      const applied = applySkills(shipped, { ...options, create: true, update: true, force: false });
      expect(applied.targets[0].action).toBe("skipped");
      expect(fs.readFileSync(file, "utf-8")).toBe(older);
      fs.rmSync(lock);
    }
  });

  it.each([
    ["no lock file", undefined],
    ["a lock whose skills map is empty", JSON.stringify({ version: 3, skills: {} })],
    ["a lock with another skill only", JSON.stringify({ version: 3, skills: { other: entry } })],
  ])("still treats %s as not managed in user scope, in the home lock and in the XDG lock", (_name, text) => {
    const xdgStateHome = path.join(fixture.base, "state");
    const locations = [
      { xdg: undefined, lock: path.join(fixture.base, ".agents", ".skill-lock.json") },
      { xdg: xdgStateHome, lock: path.join(xdgStateHome, "skills", ".skill-lock.json") },
    ];
    for (const { xdg, lock } of locations) {
      if (text !== undefined) writeLock(lock, text);
      const file = installOlder();
      const options = { scope: "user", base: fixture.base, home: fixture.base, agents: ["agents"], xdgStateHome: xdg } as const;

      expect(skillsStatus(shipped, options).lockProblem).toBeNull();
      expect(skillsStatus(shipped, options).manualReview).toEqual([]);
      expect(applySkills(shipped, { ...options, create: true, update: true, force: false }).targets[0].action).toBe("updated");
      expect(fs.readFileSync(file, "utf-8")).toBe(shipped.content);
      fs.rmSync(lock, { force: true });
    }
  });

  it("fails closed when the lock path is a directory (a read error other than a missing file)", () => {
    fs.mkdirSync(projectLock(), { recursive: true });
    installOlder();
    expect(status().lockProblem).toEqual({ lockFile: projectLock(), reason: "could not be read (EISDIR)" });
  });

  it("leaves a managed copy alone for install and upgrade, and rewrites it only when forced", () => {
    writeLock(projectLock(), { "codebase-intelligence": entry });
    const file = installOlder();
    const lock = fs.readFileSync(projectLock(), "utf-8");
    const apply = (flags: { create: boolean; update: boolean; force: boolean }): string =>
      applySkills(shipped, { home: unrelatedHome, scope: "project", base: fixture.base, agents: ["agents"], ...flags }).targets[0].action;

    expect(apply({ create: true, update: false, force: false })).toBe("unchanged");
    expect(apply({ create: false, update: true, force: false })).toBe("skipped");
    expect(fs.readFileSync(file, "utf-8")).toBe(older);

    expect(apply({ create: false, update: true, force: true })).toBe("updated");
    expect(fs.readFileSync(file, "utf-8")).toBe(shipped.content);
    expect(fs.readFileSync(projectLock(), "utf-8")).toBe(lock);
  });

  it("does not create a copy next to a managed install", () => {
    writeLock(projectLock(), { "codebase-intelligence": entry });
    const report = applySkills(shipped, { home: unrelatedHome, scope: "project", base: fixture.base, create: true, update: true, force: false });
    expect(report.targets.map((t) => [t.state, t.action])).toEqual([
      ["missing", "skipped"],
      ["missing", "skipped"],
    ]);
    expect(fs.existsSync(path.join(fixture.base, ".agents"))).toBe(false);
  });

  it("never builds a command from the project lock, whatever the source type or the directory it runs from", () => {
    installOlder();
    const elsewhere = path.join(fixture.base, "..");
    const sources: Array<Record<string, unknown>> = [
      { ...entry, skillPath: "skills/codebase-intelligence/SKILL.md" },
      { ...entry, sourceType: "gitlab", source: "group/repo", skillPath: "skills/codebase-intelligence/SKILL.md" },
      { ...entry, sourceType: "local", source: "./src-skill" },
      { ...entry, sourceType: "node_modules", source: "codebase-intelligence" },
      { ...entry, source: undefined },
    ];

    for (const lockEntry of sources) {
      writeLock(projectLock(), { "codebase-intelligence": lockEntry });
      for (const cwd of [undefined, fixture.base, elsewhere]) {
        const report = status({ cwd });
        expect(report.fixes).toEqual([]);
        expect(report.manualReview).toHaveLength(1);
        expect(report.manualReview[0]).toContain(`The skills lock ${projectLock()} records codebase-intelligence`);
        expect(report.manualReview[0]).not.toContain("npx skills");
      }
    }
  });

  it("hands the project lock's source to a person even when every copy is missing, in either scope", () => {
    writeLock(projectLock(), { "codebase-intelligence": { ...entry, skillPath: "skills/codebase-intelligence/SKILL.md" } });
    for (const scope of ["project", "user"] as const) {
      const report = skillsStatus(shipped, { home: fixture.base, scope, base: fixture.base, agents: ["agents"] });
      expect(report.targets.map((t) => t.state)).toEqual(["missing"]);
      expect(report.fixes).toEqual([]);
      expect(report.manualReview).toHaveLength(1);
      expect(report.manualReview[0]).toContain(`The skills lock ${projectLock()} records codebase-intelligence as coming from github "bntvllnt/codebase-intelligence"`);
    }
  });

  describe("the user lock", () => {
    const xdg = (): string => path.join(fixture.base, "state");
    const xdgLock = (): string => path.join(xdg(), "skills", ".skill-lock.json");
    const full = { ...entry, skillPath: "skills/codebase-intelligence/SKILL.md" };
    const userStatus = (extra: { xdgStateHome?: string } = {}): SkillsStatusReport => status({ scope: "user", ...extra });

    beforeEach(() => {
      installOlder();
    });

    it("offers the fixed global update when it is the lock the skills CLI reads and its source can be acted on", () => {
      writeLock(xdgLock(), { "codebase-intelligence": full });

      const managed = userStatus({ xdgStateHome: xdg() });
      expect(managed.managedBy?.lockFile).toBe(xdgLock());
      expect(managed.fixes).toEqual(["npx skills update codebase-intelligence --global --yes"]);
      expect(managed.manualReview).toEqual([]);
      expect(userStatus().managedBy).toBeNull();
    });

    it.each([
      ["a source with no skill path", entry],
      ["a local source", { ...full, sourceType: "local", source: "./src-skill" }],
      ["a node_modules source", { ...full, sourceType: "node_modules", source: "codebase-intelligence" }],
      ["a well-known source", { ...full, sourceType: "well-known", source: "https://example.invalid" }],
    ])("hands %s to a person", (_name, lockEntry) => {
      writeLock(xdgLock(), { "codebase-intelligence": lockEntry });

      const managed = userStatus({ xdgStateHome: xdg() });
      expect(managed.fixes).toEqual([]);
      expect(managed.manualReview).toHaveLength(1);
      expect(managed.manualReview[0]).toContain(`The skills lock ${xdgLock()} records codebase-intelligence`);
    });

    it("hands a missing copy to a person: the update acts on a copy that exists", () => {
      writeLock(xdgLock(), { "codebase-intelligence": full });
      fs.rmSync(path.join(fixture.base, ".agents"), { recursive: true, force: true });

      const managed = userStatus({ xdgStateHome: xdg() });
      expect(managed.targets.map((t) => t.state)).toEqual(["missing"]);
      expect(managed.fixes).toEqual([]);
      expect(managed.manualReview).toHaveLength(1);
    });

    it("prints no command for a user lock the skills CLI does not read", () => {
      const defaultLock = path.join(fixture.base, ".agents", ".skill-lock.json");
      writeLock(defaultLock, { "codebase-intelligence": full });

      const managed = userStatus({ xdgStateHome: xdg() });
      expect(managed.managedBy?.lockFile).toBe(defaultLock);
      expect(managed.fixes).toEqual([]);
      expect(managed.manualReview).toHaveLength(1);
      expect(managed.manualReview[0]).toContain(`the skills CLI reads ${xdgLock()} instead`);
    });
  });
});

describe("recommended commands", () => {
  const shipped = loadShippedSkill();
  let base: string;

  beforeEach(() => {
    base = fs.mkdtempSync(path.join(os.tmpdir(), "ci skills fixes-"));
  });
  afterEach(() => {
    fs.rmSync(base, { recursive: true, force: true });
  });

  const fixes = (extra: { scope?: "project" | "user"; cwd?: string; agents?: readonly SkillAgentId[] } = {}): string[] =>
    skillsStatus(shipped, { home: unrelatedHome, scope: "project", base, ...extra }).fixes;

  it("installs what is missing, naming the path only when run from elsewhere, and quotes it", () => {
    expect(fixes()).toEqual(["npx codebase-intelligence@canary skills install --scope project --agents agents,claude"]);
    expect(fixes({ cwd: base })).toEqual(["npx codebase-intelligence@canary skills install --scope project --agents agents,claude"]);
    expect(fixes({ cwd: os.tmpdir() })).toEqual([`npx codebase-intelligence@canary skills install '${base}' --scope project --agents agents,claude`]);
    expect(fixes({ scope: "user", cwd: os.tmpdir() })).toEqual(["npx codebase-intelligence@canary skills install --scope user --agents agents,claude"]);
  });

  it("targets only the selected agents that need work", () => {
    applySkills(shipped, { home: unrelatedHome, scope: "project", base, agents: ["agents"], create: true, update: false, force: false });
    expect(fixes()).toEqual(["npx codebase-intelligence@canary skills install --scope project --agents claude"]);
    expect(fixes({ agents: ["agents"] })).toEqual([]);
  });

  it("names no command for a dangling or other link, and never one that removes it", () => {
    const dir = path.join(base, ".agents", "skills", "codebase-intelligence");
    fs.mkdirSync(dir, { recursive: true });
    fs.symlinkSync(path.join(base, "gone.md"), path.join(dir, "SKILL.md"));
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "ci-skills-fixes-out-"));
    try {
      fs.symlinkSync(outside, path.join(base, ".claude"), "dir");
      const report = skillsStatus(shipped, { home: unrelatedHome, scope: "project", base });
      expect(report.fixes).toEqual([]);
      expect(report.manualReview).toEqual([
        `${path.join(dir, "SKILL.md")} is a link that points to ${JSON.stringify(path.join(base, "gone.md"))}, which does not exist. Nothing here changes it: repair or replace it yourself, then run \`skills status\` again.`,
      ]);
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  interface DanglingCase {
    name: string;
    agent: SkillAgentId;
    link: string[];
    build: () => void;
    kind: "dangling-symlink" | "symlink-loop";
    detail: string;
    sentence: string;
  }

  const gone = (): string => path.join(base, "gone");
  const danglingCases: DanglingCase[] = [
    {
      name: "the SKILL.md link",
      agent: "agents",
      link: [".agents", "skills", "codebase-intelligence", "SKILL.md"],
      build: () => {
        fs.mkdirSync(path.join(base, ".agents", "skills", "codebase-intelligence"), { recursive: true });
        fs.symlinkSync(gone(), path.join(base, ".agents", "skills", "codebase-intelligence", "SKILL.md"));
      },
      kind: "dangling-symlink",
      detail: "gone",
      sentence: "points to <gone>, which does not exist",
    },
    {
      name: "the codebase-intelligence directory link",
      agent: "agents",
      link: [".agents", "skills", "codebase-intelligence"],
      build: () => {
        fs.mkdirSync(path.join(base, ".agents", "skills"), { recursive: true });
        fs.symlinkSync(gone(), path.join(base, ".agents", "skills", "codebase-intelligence"), "dir");
      },
      kind: "dangling-symlink",
      detail: "gone",
      sentence: "points to <gone>, which does not exist",
    },
    {
      name: "a parent: .claude, the folder that holds all of Claude Code's own files",
      agent: "claude",
      link: [".claude"],
      build: () => {
        fs.symlinkSync(gone(), path.join(base, ".claude"), "dir");
      },
      kind: "dangling-symlink",
      detail: "gone",
      sentence: "points to <gone>, which does not exist",
    },
    {
      name: "a parent that links to itself",
      agent: "claude",
      link: [".claude"],
      build: () => {
        fs.symlinkSync(".claude", path.join(base, ".claude"), "dir");
      },
      kind: "symlink-loop",
      detail: ".claude",
      sentence: 'loops back on itself (".claude")',
    },
    {
      name: "two parents that link to each other",
      agent: "agents",
      link: [".agents"],
      build: () => {
        fs.symlinkSync(".agents-b", path.join(base, ".agents"), "dir");
        fs.symlinkSync(".agents", path.join(base, ".agents-b"), "dir");
      },
      kind: "symlink-loop",
      detail: ".agents-b",
      sentence: 'loops back on itself (".agents-b")',
    },
  ];

  it.each(danglingCases)("hands a dangling or looping link to manual review, never to rm: $name", ({ agent, link, build, kind, detail, sentence }) => {
    build();
    const entryPath = path.join(base, ...link);
    const expectedDetail = detail === "gone" ? gone() : detail;

    const status = skillsStatus(shipped, { home: unrelatedHome, scope: "project", base, agents: [agent] });
    expect(status.targets[0]).toMatchObject({ state: "symlink", entry: { path: entryPath, kind, detail: expectedDetail } });
    expect(status.fixes).toEqual([]);
    expect(status.manualReview).toEqual([
      `${entryPath} is a link that ${sentence.replace("<gone>", JSON.stringify(gone()))}. Nothing here changes it: repair or replace it yourself, then run \`skills status\` again.`,
    ]);

    const applied = applySkills(shipped, { home: unrelatedHome, scope: "project", base, agents: [agent], create: true, update: true, force: true });
    expect(applied.targets[0].action).toBe("skipped");
    expect(applied.fixes).toEqual([]);
    expect(applied.manualReview).toEqual(status.manualReview);
    expect(fs.lstatSync(entryPath).isSymbolicLink()).toBe(true);
    expect(fs.existsSync(gone())).toBe(false);
  });

  it("every command it prints runs the pinned package through npx and none removes anything", () => {
    fs.mkdirSync(path.join(base, ".agents", "skills", "codebase-intelligence"), { recursive: true });
    fs.writeFileSync(path.join(base, ".agents", "skills", "codebase-intelligence", "SKILL.md"), withOlderBody(shipped.content, "0.0.1"), "utf-8");
    fs.symlinkSync(".claude", path.join(base, ".claude"), "dir");

    const printed = [
      ...fixes(),
      ...fixes({ cwd: os.tmpdir() }),
      ...fixes({ scope: "user", cwd: os.tmpdir() }),
      ...skillsStatus(shipped, { home: unrelatedHome, scope: "project", base, agents: ["claude"] }).manualReview,
    ];
    expect(fixes().length).toBeGreaterThan(0);
    for (const fix of fixes({ cwd: os.tmpdir() })) {
      expect(fix).toMatch(/^npx codebase-intelligence@canary skills (install|upgrade) /);
    }
    for (const line of printed) expect(line).not.toMatch(/(^|[\s;&|])rm(\s|$)/);
  });
});

describe("quoteForDisplay", () => {
  const at = (...codes: number[]): string => String.fromCodePoint(...codes);

  it("quotes ordinary text as one JSON literal", () => {
    expect(quoteForDisplay("owner/repo")).toBe('"owner/repo"');
    expect(quoteForDisplay("0.0.1")).toBe('"0.0.1"');
    expect(quoteForDisplay("")).toBe('""');
  });

  it("escapes quotes, backslashes, newlines and the other C0 controls", () => {
    expect(quoteForDisplay('a"b\\c\nd\re\tf')).toBe('"a\\"b\\\\c\\nd\\re\\tf"');
    expect(quoteForDisplay(`${at(0x1b)}]0;title${at(0x07)}${at(0x1b)}[31m`)).toBe('"\\u001b]0;title\\u0007\\u001b[31m"');
  });

  it.each([
    [0x7f, "\\u007f"],
    [0x80, "\\u0080"],
    [0x85, "\\u0085"],
    [0x9b, "\\u009b"],
    [0x9d, "\\u009d"],
    [0x9f, "\\u009f"],
    [0x61c, "\\u061c"],
    [0x200e, "\\u200e"],
    [0x200f, "\\u200f"],
    [0x2028, "\\u2028"],
    [0x2029, "\\u2029"],
    [0x202a, "\\u202a"],
    [0x202e, "\\u202e"],
    [0x2066, "\\u2066"],
    [0x2069, "\\u2069"],
    [0xfeff, "\\ufeff"],
  ])("escapes code point %s, which a terminal acts on, as %s", (code, escaped) => {
    expect(quoteForDisplay(`a${at(code)}b`)).toBe(`"a${escaped}b"`);
  });

  it("leaves printable non-ASCII text as it is", () => {
    const plain = `caf${at(0xe9)} ${at(0x65e5, 0x672c)} ${at(0x1f600)} ${at(0xa0)}`;
    expect(quoteForDisplay(plain)).toBe(`"${plain}"`);
  });

  it("cuts a long value at 200 characters and marks the cut", () => {
    expect(quoteForDisplay("x".repeat(250))).toBe(`"${"x".repeat(200)}${at(0x2026)}"`);
    expect(quoteForDisplay("y".repeat(200))).toBe(`"${"y".repeat(200)}"`);
  });

  it("keeps a cut inside a surrogate pair well formed", () => {
    expect(quoteForDisplay(`${"z".repeat(199)}${at(0x1f600)}`)).toBe(`"${"z".repeat(199)}\\ud83d${at(0x2026)}"`);
  });
});

describe("describeSkillEntry", () => {
  it("shows a link's destination as quoted data and a read error by its code", () => {
    const entry = (kind: SkillEntryKind, detail: string | null): Parameters<typeof describeSkillEntry>[0] => ({ path: "/p", kind, detail });

    expect(describeSkillEntry(entry("symlink", "../a\nb"))).toBe('/p links to "../a\\nb"; left alone');
    expect(describeSkillEntry(entry("symlink-without-skill", "/x"))).toBe('/p links to "/x", which has no skill; left alone');
    expect(describeSkillEntry(entry("dangling-symlink", "gone\nFix: x"))).toBe('/p links to "gone\\nFix: x", which does not exist; left alone');
    expect(describeSkillEntry(entry("dangling-symlink", null))).toBe("/p links to an unknown path, which does not exist; left alone");
    expect(describeSkillEntry(entry("symlink-loop", ".claude"))).toBe('/p is a link that loops back on itself (".claude"); left alone');
    expect(describeSkillEntry(entry("unreadable", "EACCES"))).toBe("/p could not be read (EACCES); left alone");
    expect(describeSkillEntry(entry("unexpected-type", "file"))).toBe("/p is not a regular file; left alone");
  });
});
