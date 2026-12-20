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
  | { kind: "managed"; lockFile: (d: Dirs) => string; flag: "--global" }
  | { kind: "reviewed"; lockFile: (d: Dirs) => string }
  | { kind: "unseen"; lockFile: (d: Dirs) => string; seen: (d: Dirs) => string }
  | { kind: "blocked"; lockFile: (d: Dirs) => string; reason: RegExp };

const stateAlias = (d: Dirs): string => path.join(d.outside, "state-alias");
const stateAliasLock = (d: Dirs): string => path.join(stateAlias(d), "skills", ".skill-lock.json");
const agentsAlias = (d: Dirs): string => path.join(d.outside, "agents-alias");
const agentsAliasLock = (d: Dirs): string => path.join(agentsAlias(d), "skills", ".skill-lock.json");

interface Layout {
  name: string;
  seed: (d: Dirs) => void;
  env?: (d: Dirs) => Record<string, string>;
  expected: Expectation;
}

const CONFLICT = /^lists codebase-intelligence, and so does the skills lock .+, so it is unclear which one owns the install$/;
const NOT_JSON = /^is not valid JSON$/;
const DANGLING = /^is a link to a file that does not exist$/;
const AMBIGUOUS =
  /^lists codebase-intelligence, but XDG_STATE_HOME is the relative path ".*": the skills CLI reads .+ from the folder it runs in, while a tool that follows the XDG rule ignores a relative path and reads .+, so it is unclear which user lock applies$/;

const layouts: Layout[] = [
  {
    name: "the user lock owns it",
    seed: (d) => put(userLock(d), userLockText()),
    expected: { kind: "managed", lockFile: userLock, flag: "--global" },
  },
  {
    name: "the project lock at HOME owns it",
    seed: (d) => put(projectLock(d), projectLockText()),
    expected: { kind: "reviewed", lockFile: projectLock },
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
  {
    name: "XDG_STATE_HOME is set to a folder with no lock, and the default lock owns it",
    seed: (d) => {
      put(userLock(d), userLockText());
      fs.mkdirSync(d.state, { recursive: true });
    },
    env: (d) => ({ XDG_STATE_HOME: d.state }),
    expected: { kind: "unseen", lockFile: userLock, seen: xdgLock },
  },
  {
    name: "XDG_STATE_HOME is set, the XDG lock owns it and the default lock lists other skills",
    seed: (d) => {
      put(xdgLock(d), userLockText());
      put(userLock(d), userLockText(userEntry, "another-skill"));
    },
    env: (d) => ({ XDG_STATE_HOME: d.state }),
    expected: { kind: "managed", lockFile: xdgLock, flag: "--global" },
  },
  {
    name: "XDG_STATE_HOME is set and both user locks list it with the same source",
    seed: (d) => {
      put(xdgLock(d), userLockText());
      put(userLock(d), userLockText());
    },
    env: (d) => ({ XDG_STATE_HOME: d.state }),
    expected: { kind: "blocked", lockFile: xdgLock, reason: CONFLICT },
  },
  {
    name: "XDG_STATE_HOME is set and the two user locks disagree about the source",
    seed: (d) => {
      put(xdgLock(d), userLockText(otherSourceEntry));
      put(userLock(d), userLockText());
    },
    env: (d) => ({ XDG_STATE_HOME: d.state }),
    expected: { kind: "blocked", lockFile: xdgLock, reason: CONFLICT },
  },
  {
    name: "XDG_STATE_HOME is set, the default lock is malformed and the XDG lock owns it",
    seed: (d) => {
      put(xdgLock(d), userLockText());
      put(userLock(d), "{ not json");
    },
    env: (d) => ({ XDG_STATE_HOME: d.state }),
    expected: { kind: "blocked", lockFile: userLock, reason: NOT_JSON },
  },
  {
    name: "XDG_STATE_HOME is set, the XDG lock is malformed and the default lock owns it",
    seed: (d) => {
      put(xdgLock(d), "{ not json");
      put(userLock(d), userLockText());
    },
    env: (d) => ({ XDG_STATE_HOME: d.state }),
    expected: { kind: "blocked", lockFile: xdgLock, reason: NOT_JSON },
  },
  {
    name: "XDG_STATE_HOME is set, the default lock owns it and the project lock is malformed",
    seed: (d) => {
      put(userLock(d), userLockText());
      put(projectLock(d), "{ not json");
      fs.mkdirSync(d.state, { recursive: true });
    },
    env: (d) => ({ XDG_STATE_HOME: d.state }),
    expected: { kind: "blocked", lockFile: projectLock, reason: NOT_JSON },
  },
  {
    name: "XDG_STATE_HOME is set, the default lock owns it and the project lock at HOME owns it too",
    seed: (d) => {
      put(userLock(d), userLockText());
      put(projectLock(d), projectLockText());
      fs.mkdirSync(d.state, { recursive: true });
    },
    env: (d) => ({ XDG_STATE_HOME: d.state }),
    expected: { kind: "blocked", lockFile: projectLock, reason: CONFLICT },
  },
  {
    name: "XDG_STATE_HOME is set and the project lock at HOME owns it",
    seed: (d) => {
      put(projectLock(d), projectLockText());
      fs.mkdirSync(d.state, { recursive: true });
    },
    env: (d) => ({ XDG_STATE_HOME: d.state }),
    expected: { kind: "reviewed", lockFile: projectLock },
  },
  {
    name: "XDG_STATE_HOME is empty, so the default lock is the one in use",
    seed: (d) => put(userLock(d), userLockText()),
    env: () => ({ XDG_STATE_HOME: "" }),
    expected: { kind: "managed", lockFile: userLock, flag: "--global" },
  },
  {
    name: "XDG_STATE_HOME reaches the default lock through a link, so it is one lock",
    seed: (d) => {
      put(userLock(d), userLockText());
      fs.mkdirSync(stateAlias(d), { recursive: true });
      fs.symlinkSync(path.join(d.home, ".agents"), path.join(stateAlias(d), "skills"), "dir");
    },
    env: (d) => ({ XDG_STATE_HOME: stateAlias(d) }),
    expected: { kind: "managed", lockFile: stateAliasLock, flag: "--global" },
  },
  {
    name: "XDG_STATE_HOME is a link to ~/.agents, which makes its lock a different file from the default lock",
    seed: (d) => {
      put(userLock(d), userLockText());
      fs.symlinkSync(path.join(d.home, ".agents"), agentsAlias(d), "dir");
    },
    env: (d) => ({ XDG_STATE_HOME: agentsAlias(d) }),
    expected: { kind: "unseen", lockFile: userLock, seen: agentsAliasLock },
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
    if (expected.kind === "unseen") {
      expect(json.managedBy).toMatchObject({ lockFile: expected.lockFile(d) });
      expect(json.lockProblem).toBeNull();
      expect(json.fixes).toEqual([]);
      expect(json.manualReview).toHaveLength(1);
      expect(json.manualReview[0]).toContain(
        `The skills lock ${expected.lockFile(d)} lists ${SKILL}, but with XDG_STATE_HOME set the skills CLI reads ${expected.seen(d)} instead, so it cannot see that lock`,
      );
      expect(json.manualReview[0]).not.toMatch(/--force|\brm\b|npx/);
      return;
    }
    if (expected.kind === "reviewed") {
      expect(json.managedBy).toMatchObject({ lockFile: expected.lockFile(d), updatable: true });
      expect(json.lockProblem).toBeNull();
      expect(json.fixes).toEqual([]);
      expect(json.manualReview).toEqual([
        expect.stringContaining(`The skills lock ${expected.lockFile(d)} records ${SKILL} as coming from github "bntvllnt/codebase-intelligence".`),
      ]);
      expect(json.manualReview.join(" ")).not.toMatch(/npx|--force|\brm\b/);
      return;
    }
    if (expected.kind === "managed") {
      expect(json.managedBy).toMatchObject({ lockFile: expected.lockFile(d), updatable: true });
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

  const expectInitLine = (stdout: string, expected: Expectation): void => {
    const claude = skillAt(d.home, ".claude");
    if (expected.kind !== "blocked") {
      expect(stdout).toContain(`skipped   ${claude}  (managed by the skills CLI (${expected.lockFile(d)}))`);
      return;
    }
    const line = stdout.split("\n").find((l) => l.includes(claude))?.trim() ?? "";
    const prefix = `skipped   ${claude}  (the skills lock ${expected.lockFile(d)} `;
    expect(line.startsWith(prefix)).toBe(true);
    expect(line.slice(prefix.length, -1)).toMatch(expected.reason);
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
      expectInitLine(res.stdout, layout.expected);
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
        } else if (expected.kind === "reviewed") {
          expect(check?.evidence).toContain(`user: managed by the skills CLI (${expected.lockFile(d)})`);
          expect(check?.evidence).toContainEqual(expect.stringContaining(`user: needs a manual review: The skills lock ${expected.lockFile(d)} records ${SKILL} as coming from github`));
          expect(check?.fix).toMatch(/^Review what the evidence marks as needing a manual review yourself/);
          expect(check?.fix).not.toMatch(/--force|skills (install|upgrade|update|sync)|\brm\b|--scope/);
        } else if (expected.kind === "unseen") {
          expect(check?.evidence).toContain(`user: managed by the skills CLI (${expected.lockFile(d)})`);
          expect(check?.evidence).toContainEqual(expect.stringContaining(`needs a manual review: The skills lock ${expected.lockFile(d)} lists ${SKILL}, but with XDG_STATE_HOME set`));
          expect(check?.fix).toMatch(/^Review what the evidence marks as needing a manual review yourself/);
          expect(check?.fix).not.toMatch(/--force|skills (install|upgrade|update)|\brm\b|--scope/);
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

    it("XDG_STATE_HOME set and no lock anywhere", () => {
      fs.mkdirSync(d.state, { recursive: true });
      writable(["--scope", "user"], () => d.other, { XDG_STATE_HOME: d.state });
    });

    it("XDG_STATE_HOME set and both user locks list other skills only", () => {
      put(xdgLock(d), userLockText(userEntry, "another-skill"));
      put(userLock(d), userLockText(userEntry, "another-skill"));
      writable([], () => d.home, { XDG_STATE_HOME: d.state });
    });

    it("XDG_STATE_HOME set and both user locks are valid empty maps", () => {
      put(xdgLock(d), '{"version":3,"skills":{}}\n');
      put(userLock(d), '{"version":3,"skills":{}}\n');
      writable(["--scope", "user"], () => d.other, { XDG_STATE_HOME: d.state });
    });

    it("a project whose root is not HOME never reads the default lock, with XDG_STATE_HOME set or not", () => {
      put(userLock(d), userLockText());
      put(xdgLock(d), userLockText());
      for (const env of [{ XDG_STATE_HOME: d.state }, { XDG_STATE_HOME: "" }]) {
        put(skillAt(d.project, ".agents"), older);
        const { json } = runJson(["skills", "upgrade", "--agents", "agents"], d.project, d.home, env);
        expect(json.managedBy).toBeNull();
        expect(json.lockProblem).toBeNull();
        expect(json.targets[0]).toMatchObject({ action: "updated" });
        expect(fs.readFileSync(skillAt(d.project, ".agents"), "utf-8")).toBe(shipped.content);
      }
    });
  });

  describe("a relative XDG_STATE_HOME is ambiguous, so no lock behind it is trusted and nothing is written", () => {
    const relative = { XDG_STATE_HOME: "state" };
    const lockUnder = (dir: string): string => path.join(dir, "state", "skills", ".skill-lock.json");

    it("a lock the relative path reaches from HOME is not trusted for a project run", () => {
      put(lockUnder(d.home), userLockText());
      const { json } = runJson(["skills", "status"], d.home, d.home, relative);
      expectOwnedOrBlocked(json, { kind: "blocked", lockFile: () => lockUnder(d.home), reason: AMBIGUOUS });
      expect(json.manualReview[0]).toContain(`the skills CLI reads ${JSON.stringify(lockUnder(d.home))} from the folder it runs in`);
    });

    it("a lock the relative path reaches from a folder inside HOME is not trusted for a user run", () => {
      put(lockUnder(d.other), userLockText());
      const { json } = runJson(["skills", "status", "--scope", "user"], d.other, d.home, relative);
      expectOwnedOrBlocked(json, { kind: "blocked", lockFile: () => lockUnder(d.other), reason: AMBIGUOUS });
    });

    it("a default lock that owns the copy is ambiguous too, and upgrade writes nothing", () => {
      put(userLock(d), userLockText());
      const before = snapshotTree(d.home);
      const status = runJson(["skills", "status", "--scope", "user"], d.other, d.home, relative).json;
      expectOwnedOrBlocked(status, { kind: "blocked", lockFile: userLock, reason: AMBIGUOUS });
      const upgrade = runJson(["skills", "upgrade", "--scope", "user"], d.other, d.home, relative).json;
      expect(upgrade.targets.map((t) => t.action)).toEqual(["skipped", "skipped"]);
      expect(snapshotTree(d.home)).toEqual(before);
    });

    it("the project lock at HOME is not moved by a relative value", () => {
      put(projectLock(d), projectLockText());
      const { json } = runJson(["skills", "status", "--scope", "user"], d.other, d.home, relative);
      expect(json.lockProblem).toBeNull();
      expect(json.managedBy).toMatchObject({ lockFile: projectLock(d) });
    });

    it("init --skill reads the relative path against the folder init runs in, and writes nothing", () => {
      put(lockUnder(d.project), userLockText());
      const before = snapshotTree(d.home);
      const res = run(["init", "--agents", "", "--skill", d.project], d.project, d.home, relative);
      expect(res.status).toBe(0);
      expectInitLine(res.stdout, { kind: "blocked", lockFile: () => lockUnder(d.project), reason: AMBIGUOUS });
      expect(snapshotTree(d.home)).toEqual(before);
    });

    it.each([
      ["no lock in either place", (): void => undefined],
      [
        "locks in both places that list other skills only",
        (): void => {
          put(userLock(d), userLockText(userEntry, "another-skill"));
          put(lockUnder(d.other), userLockText(userEntry, "another-skill"));
        },
      ],
    ])("still upgrades with %s", (_name, seed) => {
      seed();
      const { json } = runJson(["skills", "upgrade", "--scope", "user"], d.other, d.home, relative);
      expect(json.managedBy).toBeNull();
      expect(json.lockProblem).toBeNull();
      expect(json.targets.map((t) => t.action)).toEqual(["updated", "updated"]);
      expect(fs.readFileSync(skillAt(d.home, ".agents"), "utf-8")).toBe(shipped.content);
    });
  });

  describe("every spelling of XDG_STATE_HOME: upgrade in user scope, upgrade at HOME and init --skill", () => {
    interface Form {
      name: string;
      value: (dirs: Dirs) => string;
      lock: (dirs: Dirs, cwd: string) => string;
      relative: boolean;
    }
    interface Case {
      name: string;
      seed: (dirs: Dirs, xdg: string) => void;
      expected: (xdg: string, relative: boolean) => Expectation;
    }
    interface Command {
      name: string;
      cwd: (dirs: Dirs) => string;
      run: (dirs: Dirs) => string[];
    }

    const forms: Form[] = [
      { name: "plain", value: (dirs) => dirs.state, lock: (dirs) => xdgLock(dirs), relative: false },
      { name: "with a trailing slash", value: (dirs) => `${dirs.state}/`, lock: (dirs) => xdgLock(dirs), relative: false },
      { name: "with a .. segment", value: (dirs) => `${dirs.other}/../state`, lock: (dirs) => xdgLock(dirs), relative: false },
      { name: "relative", value: () => "state", lock: (_dirs, cwd) => path.join(cwd, "state", "skills", ".skill-lock.json"), relative: true },
    ];
    const cases: Case[] = [
      {
        name: "the default lock owns it and the XDG folder has no lock",
        seed: (dirs) => put(userLock(dirs), userLockText()),
        expected: (xdg, relative) =>
          relative ? { kind: "blocked", lockFile: userLock, reason: AMBIGUOUS } : { kind: "unseen", lockFile: userLock, seen: () => xdg },
      },
      {
        name: "the XDG lock owns it and the default lock has none",
        seed: (_dirs, xdg) => put(xdg, userLockText()),
        expected: (xdg, relative) =>
          relative ? { kind: "blocked", lockFile: () => xdg, reason: AMBIGUOUS } : { kind: "managed", lockFile: () => xdg, flag: "--global" },
      },
      {
        name: "the default lock owns it and the XDG lock is malformed",
        seed: (dirs, xdg) => {
          put(userLock(dirs), userLockText());
          put(xdg, "{ not json");
        },
        expected: (xdg) => ({ kind: "blocked", lockFile: () => xdg, reason: NOT_JSON }),
      },
      {
        name: "both locks own it",
        seed: (dirs, xdg) => {
          put(userLock(dirs), userLockText());
          put(xdg, userLockText());
        },
        expected: (xdg) => ({ kind: "blocked", lockFile: () => xdg, reason: CONFLICT }),
      },
    ];
    const commands: Command[] = [
      { name: "upgrade --scope user, from a folder inside HOME", cwd: (dirs) => dirs.other, run: () => ["skills", "upgrade", "--scope", "user"] },
      { name: "upgrade, as a project rooted at HOME", cwd: (dirs) => dirs.home, run: () => ["skills", "upgrade"] },
      { name: "init --skill", cwd: (dirs) => dirs.project, run: (dirs) => ["init", "--agents", "", "--skill", dirs.project] },
    ];

    describe.each(forms)("$name", (form) => {
      describe.each(cases)("$name", (testCase) => {
        it.each(commands)("$name writes nothing and says why", (command) => {
          const cwd = command.cwd(d);
          const xdg = form.lock(d, cwd);
          testCase.seed(d, xdg);
          const env = { XDG_STATE_HOME: form.value(d) };
          const expected = testCase.expected(xdg, form.relative);
          const before = snapshotTree(d.home);

          const args = command.run(d);
          if (args[0] === "init") {
            const res = run(args, cwd, d.home, env);
            expect(res.status).toBe(0);
            expectInitLine(res.stdout, expected);
          } else {
            const { result, json } = runJson(args, cwd, d.home, env);
            expect(result.status).toBe(0);
            expect(json.targets.map((t) => t.action)).toEqual(["skipped", "skipped"]);
            expectOwnedOrBlocked(json, expected);
          }
          expect(snapshotTree(d.home)).toEqual(before);
          expect(fs.readFileSync(skillAt(d.home, ".agents"), "utf-8")).toBe(older);
        });
      });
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
