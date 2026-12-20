import { execFileSync, execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { snapshotRealHome, type HomeSnapshot } from "./helpers/home-guard.js";
import { cli, mkTemp, older, put, repoRoot, run, runJson, shipped, skillAt, snapshotTree, type SkillsJson } from "./helpers/skills-cli.js";

/**
 * Who owns a skill copy is decided by the directory it lives in, not by the
 * scope the command was run with. `<HOME>/.agents/skills/…` is the project
 * install of a project rooted at HOME (recorded in `<HOME>/skills-lock.json`)
 * and the global install of the user (recorded in `~/.agents/.skill-lock.json`
 * or the XDG lock) at the same time, so every command that could write there
 * must read every lock that applies and write nothing when one of them owns the
 * copy, cannot be read, or disagrees with another. The fixture locks have the
 * exact shape skills@1.10.1 writes (project: version 2, global: version 3).
 */

const SKILL = "codebase-intelligence";
const HASH = "c80ceec304cb50e356b9f29b60dd2f6b977e8fbdc04946db101504823decceb7";

const projectEntry = {
  computedHash: HASH,
  skillPath: "skills/codebase-intelligence/SKILL.md",
  source: "bntvllnt/codebase-intelligence",
  sourceType: "github",
};
const otherSourceEntry = { computedHash: HASH, source: "someone-else/other-skills", sourceType: "github" };
const userEntry = {
  installedAt: "2026-12-20T01:47:58.378Z",
  installMode: "copy",
  skillFolderHash: HASH,
  skillPath: "skills/codebase-intelligence/SKILL.md",
  source: "bntvllnt/codebase-intelligence",
  sourceType: "github",
  sourceUrl: "https://github.com/bntvllnt/codebase-intelligence.git",
  updatedAt: "2026-12-20T01:47:58.378Z",
};

interface Dirs {
  home: string;
  other: string;
  outside: string;
  project: string;
  state: string;
}

const projectLock = (d: Dirs): string => path.join(d.home, "skills-lock.json");
const userLock = (d: Dirs): string => path.join(d.home, ".agents", ".skill-lock.json");
const xdgLock = (d: Dirs): string => path.join(d.state, "skills", ".skill-lock.json");

const projectLockText = (entry: Record<string, unknown> = projectEntry, name: string = SKILL): string =>
  `${JSON.stringify({ skills: { [name]: entry }, version: 2 }, null, 2)}\n`;
const userLockText = (entry: Record<string, unknown> = userEntry, name: string = SKILL): string =>
  `${JSON.stringify({ dismissed: {}, skills: { [name]: entry }, version: 3 }, null, 2)}\n`;

type Expectation =
  | { kind: "managed"; lockFile: (d: Dirs) => string; flag: "--project" | "--global" }
  | { kind: "blocked"; lockFile: (d: Dirs) => string; reason: RegExp };

interface Layout {
  name: string;
  seed: (d: Dirs) => void;
  env?: (d: Dirs) => Record<string, string>;
  expected: Expectation;
}

const CONFLICT = /^lists codebase-intelligence, and so does the skills lock .+, so it is unclear which one owns the install$/;
const NOT_JSON = /^is not valid JSON$/;
const DANGLING = /^is a link to a file that does not exist$/;

const layouts: Layout[] = [
  {
    name: "the user lock owns it",
    seed: (d) => put(userLock(d), userLockText()),
    expected: { kind: "managed", lockFile: userLock, flag: "--global" },
  },
  {
    name: "the project lock at HOME owns it",
    seed: (d) => put(projectLock(d), projectLockText()),
    expected: { kind: "managed", lockFile: projectLock, flag: "--project" },
  },
  {
    name: "the XDG lock owns it",
    seed: (d) => put(xdgLock(d), userLockText()),
    env: (d) => ({ XDG_STATE_HOME: d.state }),
    expected: { kind: "managed", lockFile: xdgLock, flag: "--global" },
  },
  {
    name: "both locks own it with the same source",
    seed: (d) => {
      put(projectLock(d), projectLockText());
      put(userLock(d), userLockText());
    },
    expected: { kind: "blocked", lockFile: projectLock, reason: CONFLICT },
  },
  {
    name: "the locks disagree about the source",
    seed: (d) => {
      put(projectLock(d), projectLockText(otherSourceEntry));
      put(userLock(d), userLockText());
    },
    expected: { kind: "blocked", lockFile: projectLock, reason: CONFLICT },
  },
  {
    name: "the project lock is malformed and the user lock owns it",
    seed: (d) => {
      put(projectLock(d), "{ not json");
      put(userLock(d), userLockText());
    },
    expected: { kind: "blocked", lockFile: projectLock, reason: NOT_JSON },
  },
  {
    name: "the user lock is malformed and the project lock owns it",
    seed: (d) => {
      put(projectLock(d), projectLockText());
      put(userLock(d), "{ not json");
    },
    expected: { kind: "blocked", lockFile: userLock, reason: NOT_JSON },
  },
  {
    name: "the user lock cannot be read and the project lock owns it",
    seed: (d) => {
      put(projectLock(d), projectLockText());
      fs.mkdirSync(userLock(d), { recursive: true });
    },
    expected: { kind: "blocked", lockFile: userLock, reason: /^could not be read \(EISDIR\)$/ },
  },
  {
    name: "only the project lock exists and it is malformed",
    seed: (d) => put(projectLock(d), "{ not json"),
    expected: { kind: "blocked", lockFile: projectLock, reason: NOT_JSON },
  },
  {
    name: "only the user lock exists and it is malformed",
    seed: (d) => put(userLock(d), "{ not json"),
    expected: { kind: "blocked", lockFile: userLock, reason: NOT_JSON },
  },
  {
    name: "only the project lock exists and it has no skills map",
    seed: (d) => put(projectLock(d), '{"version":2}\n'),
    expected: { kind: "blocked", lockFile: projectLock, reason: /^has no skills map$/ },
  },
  {
    name: "the project lock is a dangling link",
    seed: (d) => fs.symlinkSync("missing-lock.json", projectLock(d)),
    expected: { kind: "blocked", lockFile: projectLock, reason: DANGLING },
  },
  {
    name: "the user lock is a dangling link",
    seed: (d) => {
      fs.mkdirSync(path.dirname(userLock(d)), { recursive: true });
      fs.symlinkSync("missing-lock.json", userLock(d));
    },
    expected: { kind: "blocked", lockFile: userLock, reason: DANGLING },
  },
];

interface Invocation {
  name: string;
  args: (d: Dirs) => string[];
  cwd: (d: Dirs) => string;
}

const invocations: Invocation[] = [
  { name: "project scope, run from HOME", args: () => [], cwd: (d) => d.home },
  { name: "project scope, HOME given as the path from elsewhere", args: (d) => [d.home], cwd: (d) => d.outside },
  { name: "user scope, run from a folder inside HOME", args: () => ["--scope", "user"], cwd: (d) => d.other },
];

let homeBefore: HomeSnapshot;

beforeAll(() => {
  homeBefore = snapshotRealHome();
  if (!fs.existsSync(cli)) execSync("pnpm build", { cwd: repoRoot, stdio: "inherit" });
}, 120_000);

afterAll(() => {
  expect(snapshotRealHome()).toEqual(homeBefore);
});

describe("skills lock ownership follows the target directory (e2e)", () => {
  let d: Dirs;

  beforeEach(() => {
    const home = mkTemp("ci-skills-own-home-");
    execFileSync("git", ["init", "-q", home]);
    const other = path.join(home, "other");
    fs.mkdirSync(other);
    const project = mkTemp("ci-skills-own-proj-");
    execFileSync("git", ["init", "-q", project]);
    d = { home, other, outside: mkTemp("ci-skills-own-out-"), project, state: path.join(home, "state") };
    put(skillAt(home, ".agents"), older);
    put(skillAt(home, ".claude"), older);
  });
  afterEach(() => {
    for (const dir of [d.home, d.outside, d.project]) fs.rmSync(dir, { recursive: true, force: true });
  });

  const expectOwnedOrBlocked = (json: SkillsJson, expected: Expectation): void => {
    if (expected.kind === "managed") {
      expect(json.managedBy).toMatchObject({ lockFile: expected.lockFile(d) });
      expect(json.lockProblem).toBeNull();
      expect(json.fixes).toHaveLength(1);
      expect(json.fixes[0]).toMatch(new RegExp(`npx skills update ${SKILL} ${expected.flag} --yes$`));
      expect(json.fixes[0]).not.toContain("@canary");
      expect(json.manualReview).toEqual([]);
      return;
    }
    expect(json.managedBy).toBeNull();
    expect(json.lockProblem).toEqual({ lockFile: expected.lockFile(d), reason: expect.stringMatching(expected.reason) });
    expect(json.fixes).toEqual([]);
    expect(json.manualReview[0]).toContain(expected.lockFile(d));
    expect(json.manualReview.join(" ")).not.toMatch(/--force|\brm\b|npx/);
  };

  describe.each(layouts)("$name", (layout) => {
    describe.each(invocations)("$name", (invocation) => {
      it("status reports who owns the copy; install and upgrade write nothing", () => {
        layout.seed(d);
        const env = layout.env?.(d) ?? {};
        const before = snapshotTree(d.home);

        const status = runJson(["skills", "status", ...invocation.args(d)], invocation.cwd(d), d.home, env);
        expect(status.result.status).toBe(0);
        expectOwnedOrBlocked(status.json, layout.expected);

        const install = runJson(["skills", "install", ...invocation.args(d)], invocation.cwd(d), d.home, env);
        expect(install.result.status).toBe(0);
        expect(install.json.targets.map((t) => t.action)).toEqual(["unchanged", "unchanged"]);

        const upgrade = runJson(["skills", "upgrade", ...invocation.args(d)], invocation.cwd(d), d.home, env);
        expect(upgrade.result.status).toBe(0);
        expect(upgrade.json.targets.map((t) => t.action)).toEqual(["skipped", "skipped"]);
        expectOwnedOrBlocked(upgrade.json, layout.expected);

        expect(snapshotTree(d.home)).toEqual(before);
        expect(fs.readFileSync(skillAt(d.home, ".agents"), "utf-8")).toBe(older);
      });
    });

    it("init --skill leaves the Claude copy alone and says why", () => {
      layout.seed(d);
      const env = layout.env?.(d) ?? {};
      const before = snapshotTree(d.home);

      const res = run(["init", "--agents", "", "--skill", d.project], d.project, d.home, env);
      expect(res.status).toBe(0);
      const claude = skillAt(d.home, ".claude");
      const { expected } = layout;
      if (expected.kind === "managed") {
        expect(res.stdout).toContain(`skipped   ${claude}  (managed by the skills CLI (${expected.lockFile(d)}))`);
      } else {
        const line = res.stdout.split("\n").find((l) => l.includes(claude))?.trim() ?? "";
        const prefix = `skipped   ${claude}  (the skills lock ${expected.lockFile(d)} `;
        expect(line.startsWith(prefix)).toBe(true);
        expect(line.slice(prefix.length, -1)).toMatch(expected.reason);
      }
      expect(snapshotTree(d.home)).toEqual(before);
    });

    describe.each([
      { name: "HOME as the project", args: (dirs: Dirs): string[] => [dirs.home], cwd: (dirs: Dirs): string => dirs.outside },
      { name: "a folder inside HOME as the project", args: (dirs: Dirs): string[] => [dirs.other], cwd: (dirs: Dirs): string => dirs.other },
    ])("doctor with $name", (doctor) => {
      it("warns and recommends only the owner's command, or a manual review", () => {
        layout.seed(d);
        const env = layout.env?.(d) ?? {};
        const before = snapshotTree(d.home);

        const res = run(["doctor", ...doctor.args(d), "--json"], doctor.cwd(d), d.home, env);
        const parsed: { checks: Array<{ id: string; level: string; fix?: string; evidence: string[] }> } = JSON.parse(res.stdout);
        const check = parsed.checks.find((c) => c.id === "agent.skill");
        expect(check?.level).toBe("warn");
        const { expected } = layout;
        if (expected.kind === "managed") {
          expect(check?.evidence).toContain(`user: managed by the skills CLI (${expected.lockFile(d)})`);
          expect(check?.fix).toContain(`npx skills update ${SKILL} ${expected.flag} --yes`);
          expect(check?.fix).not.toMatch(/skills (install|upgrade)|--scope|@canary/);
        } else {
          expect(check?.evidence).toContainEqual(expect.stringContaining(`needs a manual review: The skills lock ${expected.lockFile(d)} `));
          expect(check?.fix).toMatch(/^Review what the evidence marks as needing a manual review yourself/);
          expect(check?.fix).not.toMatch(/--force|skills (install|upgrade)|\brm\b|--scope/);
        }
        expect(snapshotTree(d.home)).toEqual(before);
      });
    });
  });

  describe("install creates nothing beside a lock that owns the directory", () => {
    it.each([
      ["the user lock", (dirs: Dirs): void => put(userLock(dirs), userLockText())],
      ["the project lock at HOME", (dirs: Dirs): void => put(projectLock(dirs), projectLockText())],
    ])("%s", (_name, seed) => {
      fs.rmSync(path.join(d.home, ".agents"), { recursive: true, force: true });
      fs.rmSync(path.join(d.home, ".claude"), { recursive: true, force: true });
      seed(d);
      const before = snapshotTree(d.home);
      for (const args of [[], ["--scope", "user"]]) {
        const { json } = runJson(["skills", "install", ...args], d.home, d.home);
        expect(json.targets.map((t) => [t.state, t.action])).toEqual([
          ["missing", "skipped"],
          ["missing", "skipped"],
        ]);
      }
      expect(snapshotTree(d.home)).toEqual(before);
    });
  });

  describe("the override stays explicit", () => {
    it("upgrade --force is the only way to write a copy a lock at HOME owns", () => {
      put(userLock(d), userLockText());
      const { json } = runJson(["skills", "upgrade", "--force"], d.home, d.home);
      expect(json.targets.map((t) => t.action)).toEqual(["updated", "updated"]);
      expect(fs.readFileSync(skillAt(d.home, ".agents"), "utf-8")).toBe(shipped.content);
    });
  });

  describe("controls that keep working", () => {
    const writable = (args: string[], cwd: () => string, env: Record<string, string> = {}): void => {
      const { json } = runJson(["skills", "upgrade", ...args], cwd(), d.home, env);
      expect(json.managedBy).toBeNull();
      expect(json.lockProblem).toBeNull();
      expect(json.targets.map((t) => t.action)).toEqual(["updated", "updated"]);
      expect(fs.readFileSync(skillAt(d.home, ".agents"), "utf-8")).toBe(shipped.content);
    };

    it("no lock anywhere", () => {
      writable(["--scope", "user"], () => d.other);
    });

    it("locks that list other skills only", () => {
      put(projectLock(d), projectLockText(projectEntry, "another-skill"));
      put(userLock(d), userLockText(userEntry, "another-skill"));
      writable(["--scope", "user"], () => d.other);
    });

    it("valid empty skills maps", () => {
      put(projectLock(d), '{"version":2,"skills":{}}\n');
      put(userLock(d), '{"version":3,"skills":{}}\n');
      writable([], () => d.home);
    });

    it("a project whose root is not HOME keeps its own lock only", () => {
      put(projectLock(d), projectLockText());
      put(userLock(d), userLockText());
      put(skillAt(d.project, ".agents"), older);
      const { json } = runJson(["skills", "upgrade", "--agents", "agents"], d.project, d.home);
      expect(json.managedBy).toBeNull();
      expect(json.lockProblem).toBeNull();
      expect(json.targets[0]).toMatchObject({ action: "updated" });
      expect(fs.readFileSync(skillAt(d.project, ".agents"), "utf-8")).toBe(shipped.content);
    });

    it("a project whose root is not HOME is owned by its own lock", () => {
      put(skillAt(d.project, ".agents"), older);
      put(path.join(d.project, "skills-lock.json"), projectLockText());
      const { json } = runJson(["skills", "upgrade", "--agents", "agents"], d.project, d.home);
      expect(json.managedBy).toMatchObject({ lockFile: path.join(d.project, "skills-lock.json") });
      expect(json.targets[0]).toMatchObject({ action: "skipped" });
    });

    it("a lock that is a link to a readable lock is read through", () => {
      put(path.join(d.outside, "real-lock.json"), userLockText());
      fs.mkdirSync(path.dirname(userLock(d)), { recursive: true });
      fs.symlinkSync(path.join(d.outside, "real-lock.json"), userLock(d));
      const { json } = runJson(["skills", "status", "--scope", "user"], d.other, d.home);
      expect(json.managedBy).toMatchObject({ lockFile: userLock(d) });
      expect(json.lockProblem).toBeNull();
    });
  });

  describe("a project that is not HOME", () => {
    it("fails closed when its own lock is a dangling link", () => {
      put(skillAt(d.project, ".agents"), older);
      fs.symlinkSync("missing-lock.json", path.join(d.project, "skills-lock.json"));
      const { json } = runJson(["skills", "upgrade", "--agents", "agents"], d.project, d.home);
      expect(json.lockProblem).toEqual({ lockFile: path.join(d.project, "skills-lock.json"), reason: "is a link to a file that does not exist" });
      expect(json.targets[0]).toMatchObject({ state: "outdated", action: "skipped" });
      expect(json.fixes).toEqual([]);
      expect(fs.readFileSync(skillAt(d.project, ".agents"), "utf-8")).toBe(older);
    });
  });

  describe("a HOME reached through a link", () => {
    it("is the same directory as the home directory the CLI sees", () => {
      const link = path.join(d.outside, "home-link");
      fs.symlinkSync(d.home, link, "dir");
      put(userLock(d), userLockText());
      const before = snapshotTree(d.home);
      const { json } = runJson(["skills", "upgrade", d.home], d.outside, link);
      expect(json.managedBy).toMatchObject({ lockFile: userLock(d) });
      expect(json.targets.map((t) => t.action)).toEqual(["skipped", "skipped"]);
      expect(snapshotTree(d.home)).toEqual(before);
    });
  });
});
