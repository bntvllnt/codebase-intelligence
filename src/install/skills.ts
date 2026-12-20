import crypto from "crypto";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import type {
  ShippedSkill,
  SkillAction,
  SkillAgentId,
  SkillEntry,
  SkillEntryKind,
  SkillLockProblem,
  SkillManagedBy,
  SkillScope,
  SkillsApplyReport,
  SkillsStatusReport,
  SkillState,
  SkillTargetResult,
  SkillTargetStatus,
} from "../types/index.js";

// ── Agent skill engine ──────────────────────────────────────
//
// One authoritative skill file ships in the package at
// `skills/codebase-intelligence/SKILL.md`. This module reads that file at
// runtime and copies it, byte for byte, into the skill directories agents
// scan. It never touches `os` or the environment: the caller injects the base
// directory (repo root or home), the working directory and `XDG_STATE_HOME`,
// so tests and `init` stay isolated.
//
// Version rule. "Outdated" is about content, not about version order:
// canary versions are `3.0.0-canary.<sha>`, SHAs have no order, and the copy
// the Vercel `skills` CLI installs from the repo always carries the committed
// stamp while a release carries its own. The frontmatter carries two markers
// under `metadata`:
//   version         kept equal to package.json by a test and by the publish job
//   content-sha256  hash of the file with these two lines removed
// The hash ignores both markers, so two copies with the same hash have the
// same content whatever version they were stamped with. An untouched copy is
// one whose recomputed hash equals its own marker (or the hash of the
// pre-marker legacy text). Against the file this CLI ships:
//   - same bytes, or same canonical hash          -> current, under any stamp
//   - an untouched copy with other content whose version is provably newer
//     than this CLI's                              -> newer, never downgraded
//     without `--force`, so teammates on different CLI versions do not flip a
//     committed file back and forth
//   - any other untouched copy                    -> outdated; `upgrade`
//     aligns the install with the CLI you run (run
//     `npx codebase-intelligence@canary skills upgrade` for the newest)
//   - a hash mismatch means someone edited it     -> customized, never
//     overwritten without `--force`
// Only a higher major.minor.patch, or a release against a prerelease of the
// same major.minor.patch, orders two versions reliably. Two canaries of one
// version carry commit SHAs and have no order, as does anything that is not
// semver; those are never "newer", so they stay outdated and `upgrade` aligns
// them.
//
// Write safety. Every path from the base to SKILL.md is checked with lstat
// before anything is written. A link, a dangling link or an unexpected file
// anywhere on that path makes the target `symlink`/`blocked`, and nothing is
// written through it. Files are replaced by writing a temp file in the same
// directory and renaming it over the target.
//
// Coexistence. The Vercel `skills` CLI keeps its own lock file; an install it
// owns is left to it unless the caller opts in with `force`. Only a missing
// lock means "not managed": a lock that exists but cannot be read or parsed
// might own the install, so writes are skipped and the problem is reported.

const SKILL_NAME = "codebase-intelligence";

export const SKILL_AGENT_IDS: readonly SkillAgentId[] = ["agents", "claude"];

const SKILL_AGENT_DIRS: Readonly<Record<SkillAgentId, string>> = {
  agents: ".agents",
  claude: ".claude",
};

/**
 * Hash of the only SKILL.md content that shipped before the version markers
 * existed (the copy `init --skill` embedded). Installs of it are untouched
 * older releases, so `upgrade` may replace them.
 */
const LEGACY_SKILL_SHA256: readonly string[] = [
  "881473f3b8233405b5372102b4e051c8994f419fd33e360a5a846cde1c8c3447",
];

const SHIPPED_SKILL_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "skills",
  SKILL_NAME,
  "SKILL.md",
);

const VERSION_LINE = /^ {2}version: "?([^"\n]*?)"?[ \t]*$/;
const HASH_LINE = /^ {2}content-sha256: "?([0-9a-f]{64})"?[ \t]*$/;

/** Runtime guard: is `value` a skill scope? */
export function isSkillScope(value: string): value is SkillScope {
  return value === "project" || value === "user";
}

/** Runtime guard: is `value` an agent id that has a skill directory? */
export function isSkillAgentId(value: string): value is SkillAgentId {
  return SKILL_AGENT_IDS.some((id) => id === value);
}

function sha256(text: string): string {
  return crypto.createHash("sha256").update(text, "utf-8").digest("hex");
}

interface SkillParts {
  head: string[];
  frontmatter: string[];
  tail: string[];
}

function splitSkill(content: string): SkillParts | null {
  const lines = content.replace(/\r\n/g, "\n").split("\n");
  if (lines[0] !== "---") return null;
  const close = lines.indexOf("---", 1);
  if (close === -1) return null;
  return { head: [lines[0]], frontmatter: lines.slice(1, close), tail: lines.slice(close) };
}

function withoutMarkers(frontmatter: readonly string[]): string[] {
  return frontmatter.filter((line) => !VERSION_LINE.test(line) && !HASH_LINE.test(line));
}

interface SkillFacts {
  version: string | null;
  embeddedSha256: string | null;
  canonicalSha256: string;
}

function readSkillFacts(content: string): SkillFacts {
  const parts = splitSkill(content);
  if (parts === null) {
    return { version: null, embeddedSha256: null, canonicalSha256: sha256(content.replace(/\r\n/g, "\n")) };
  }
  let version: string | null = null;
  let embeddedSha256: string | null = null;
  for (const line of parts.frontmatter) {
    version = VERSION_LINE.exec(line)?.[1] ?? version;
    embeddedSha256 = HASH_LINE.exec(line)?.[1] ?? embeddedSha256;
  }
  const canonical = [...parts.head, ...withoutMarkers(parts.frontmatter), ...parts.tail].join("\n");
  return { version, embeddedSha256, canonicalSha256: sha256(canonical) };
}

/**
 * Write the version and content-hash markers into the frontmatter, creating a
 * `metadata:` block when absent. Idempotent: stamping a stamped file returns it
 * unchanged. `name` and `description` keep their place at the top.
 *
 * @param content - Full SKILL.md text.
 * @param version - Version to record (the package version).
 * @returns The stamped SKILL.md text.
 * @example stampSkill(readFileSync("SKILL.md", "utf-8"), "3.0.0")
 */
export function stampSkill(content: string, version: string): string {
  const parts = splitSkill(content);
  if (parts === null) throw new Error("SKILL.md must start with a --- frontmatter block");

  const base = withoutMarkers(parts.frontmatter);
  const metadataAt = base.indexOf("metadata:");
  const withMetadata = metadataAt === -1 ? [...base, "metadata:"] : base;
  const insertAt = withMetadata.indexOf("metadata:") + 1;

  const canonical = [...parts.head, ...withMetadata, ...parts.tail].join("\n");
  const markers = [`  version: "${version}"`, `  content-sha256: "${sha256(canonical)}"`];
  const frontmatter = [...withMetadata.slice(0, insertAt), ...markers, ...withMetadata.slice(insertAt)];
  return [...parts.head, ...frontmatter, ...parts.tail].join("\n");
}

/**
 * Load the SKILL.md that ships inside the installed package.
 *
 * @param filePath - Override for tests; defaults to `<package>/skills/codebase-intelligence/SKILL.md`.
 * @returns The skill text with its version marker and canonical hash.
 * @throws When the file is missing or carries no version marker.
 */
export function loadShippedSkill(filePath: string = SHIPPED_SKILL_PATH): ShippedSkill {
  const content = fs.readFileSync(filePath, "utf-8");
  const facts = readSkillFacts(content);
  if (facts.version === null || facts.version === "") {
    throw new Error(`Shipped skill has no metadata.version marker: ${filePath}`);
  }
  return { version: facts.version, sha256: facts.canonicalSha256, source: filePath, content };
}

interface SkillsOptions {
  scope: SkillScope;
  /** Directory the skill dirs live under: the repo root (project) or the home directory (user). */
  base: string;
  /** Subset of agents to target, duplicates ignored. Defaults to every skill agent. */
  agents?: readonly SkillAgentId[];
  /** Directory the caller runs from. Recommended project commands name `base` unless it equals this. */
  cwd?: string;
  /** `XDG_STATE_HOME` as the caller sees it. The skills CLI keeps its global lock there when it is set. */
  xdgStateHome?: string;
  /**
   * The home directory as the caller sees it. A project whose root is the home
   * directory shares its `.agents/skills` with the global install, so the user
   * lock applies to it too. Required: a caller that left it out would silently
   * stop reading the user locks.
   */
  home: string;
}

interface TargetInspection {
  agent: SkillAgentId;
  dir: string;
  file: string;
  state: SkillState;
  installedVersion: string | null;
  entry: SkillEntry | null;
  /** Permission bits of the existing file, kept when it is replaced. */
  mode: number | null;
}

function errorCode(err: unknown): string | null {
  return typeof err === "object" && err !== null && "code" in err && typeof err.code === "string" ? err.code : null;
}

function lstatOrNull(target: string): fs.Stats | null {
  try {
    return fs.lstatSync(target);
  } catch (err) {
    if (errorCode(err) === "ENOENT") return null;
    throw err;
  }
}

function statOrNull(target: string): fs.Stats | null {
  try {
    return fs.statSync(target);
  } catch (err) {
    const code = errorCode(err);
    if (code === "ENOENT" || code === "ENOTDIR" || code === "ELOOP") return null;
    throw err;
  }
}

const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

/**
 * Is `copy` provably newer than `cli`? Only three things order two versions
 * reliably: a higher major.minor.patch, or the release of the same
 * major.minor.patch against one of its prereleases (3.0.0 is newer than
 * 3.0.0-canary.x). Two prereleases of one version (canary SHAs) have no order,
 * nor does anything that is not a semver string, so neither is ever newer.
 */
function isProvablyNewer(copy: string | null, cli: string): boolean {
  const a = copy === null ? null : SEMVER.exec(copy);
  const b = SEMVER.exec(cli);
  if (a === null || b === null) return false;
  for (const index of [1, 2, 3]) {
    const left = Number(a[index]);
    const right = Number(b[index]);
    if (left !== right) return left > right;
  }
  return !a[4] && Boolean(b[4]);
}

function classifyContent(
  shipped: ShippedSkill,
  content: string,
): { state: "current" | "outdated" | "newer" | "customized"; version: string | null } {
  if (content === shipped.content) return { state: "current", version: shipped.version };

  const facts = readSkillFacts(content);
  if (facts.canonicalSha256 === shipped.sha256) return { state: "current", version: facts.version };
  const untouched = facts.embeddedSha256 === facts.canonicalSha256 || LEGACY_SKILL_SHA256.includes(facts.canonicalSha256);
  if (!untouched) return { state: "customized", version: facts.version };
  return { state: isProvablyNewer(facts.version, shipped.version) ? "newer" : "outdated", version: facts.version };
}

function isLinkLoop(link: string): boolean {
  try {
    fs.statSync(link);
    return false;
  } catch (err) {
    return errorCode(err) === "ELOOP";
  }
}

function linkKind(link: string, file: string): SkillEntryKind {
  if (statOrNull(file)?.isFile() === true) return "symlink";
  if (isLinkLoop(link)) return "symlink-loop";
  return statOrNull(link) === null ? "dangling-symlink" : "symlink-without-skill";
}

type Walk =
  | { outcome: "missing" }
  | { outcome: "file"; mode: number }
  | { outcome: "entry"; state: "symlink" | "blocked"; entry: SkillEntry };

/**
 * Follow `<base>/<agent dir>/skills/codebase-intelligence/SKILL.md` one
 * component at a time with lstat, stopping at the first link or odd entry.
 */
function walkToSkill(base: string, agent: SkillAgentId, file: string): Walk {
  const parts = [SKILL_AGENT_DIRS[agent], "skills", SKILL_NAME, "SKILL.md"];
  let current = base;
  for (const [index, part] of parts.entries()) {
    current = path.join(current, part);
    try {
      const stat = lstatOrNull(current);
      if (stat === null) return { outcome: "missing" };
      if (stat.isSymbolicLink()) {
        return { outcome: "entry", state: "symlink", entry: { path: current, kind: linkKind(current, file), detail: fs.readlinkSync(current) } };
      }
      const isLast = index === parts.length - 1;
      if (isLast ? !stat.isFile() : !stat.isDirectory()) {
        return { outcome: "entry", state: "blocked", entry: { path: current, kind: "unexpected-type", detail: isLast ? "file" : "directory" } };
      }
      if (isLast) return { outcome: "file", mode: stat.mode & 0o777 };
    } catch (err) {
      return { outcome: "entry", state: "blocked", entry: { path: current, kind: "unreadable", detail: errorCode(err) } };
    }
  }
  return { outcome: "missing" };
}

function inspectTarget(shipped: ShippedSkill, agent: SkillAgentId, base: string): TargetInspection {
  const dir = path.join(base, SKILL_AGENT_DIRS[agent], "skills", SKILL_NAME);
  const file = path.join(dir, "SKILL.md");
  const result = (state: SkillState, extra: Partial<Pick<TargetInspection, "installedVersion" | "entry" | "mode">> = {}): TargetInspection => ({
    agent,
    dir,
    file,
    state,
    installedVersion: null,
    entry: null,
    mode: null,
    ...extra,
  });

  const walked = walkToSkill(base, agent, file);
  if (walked.outcome === "missing") return result("missing");
  if (walked.outcome === "entry") return result(walked.state, { entry: walked.entry });

  try {
    const { state, version } = classifyContent(shipped, fs.readFileSync(file, "utf-8"));
    return result(state, { installedVersion: version, mode: walked.mode });
  } catch (err) {
    return result("blocked", { entry: { path: file, kind: "unreadable", detail: errorCode(err) } });
  }
}

function selectedAgents(options: SkillsOptions): readonly SkillAgentId[] {
  return [...new Set(options.agents ?? SKILL_AGENT_IDS)];
}

function inspectAll(shipped: ShippedSkill, options: SkillsOptions): TargetInspection[] {
  return selectedAgents(options).map((agent) => inspectTarget(shipped, agent, options.base));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

const PROJECT_LOCK_NAME = "skills-lock.json";

/**
 * Where the Vercel `skills` CLI (skills@1.10) records installs: the project
 * keeps `skills-lock.json` at the repo root; a global install keeps
 * `~/.agents/.skill-lock.json`, or `$XDG_STATE_HOME/skills/.skill-lock.json`
 * instead when that variable is non-empty. The skills CLI joins the variable
 * as it is, so a relative value is relative to the folder it runs in: here, to
 * `cwd`. Only the one path is ever read, so a lock in the other place is
 * invisible to it. The XDG base directory rule calls a relative value invalid,
 * so what a relative value means is ambiguous (see `applicableLocks`).
 *
 * @param options - Scope, base directory, `XDG_STATE_HOME` and the working directory it is relative to.
 * @returns Path of the lock file the skills CLI reads for that scope.
 */
export function skillsCliLockFile(options: Pick<SkillsOptions, "scope" | "base" | "xdgStateHome" | "cwd">): string {
  if (options.scope === "project") return path.join(options.base, PROJECT_LOCK_NAME);
  if (options.xdgStateHome !== undefined && options.xdgStateHome !== "") {
    const stateHome = options.cwd === undefined ? options.xdgStateHome : path.resolve(options.cwd, options.xdgStateHome);
    return path.join(stateHome, "skills", ".skill-lock.json");
  }
  return path.join(options.base, ".agents", ".skill-lock.json");
}

/**
 * A key that is equal for two paths exactly when they are the same file: the
 * device and inode of what exists (so a link, or a link on the way, to a lock
 * is the lock), otherwise the real path of the folder plus the file name (a
 * dangling link is still one name in one folder).
 */
function physicalKey(file: string): string {
  try {
    const { dev, ino } = fs.statSync(file);
    return `${String(dev)}:${String(ino)}`;
  } catch {
    const resolved = path.resolve(file);
    try {
      return path.join(fs.realpathSync(path.dirname(resolved)), path.basename(resolved));
    } catch {
      return resolved;
    }
  }
}

function sameFile(a: string, b: string): boolean {
  return physicalKey(a) === physicalKey(b);
}

function distinctFiles(files: readonly string[]): string[] {
  const seen = new Set<string>();
  return files.filter((file) => {
    const key = physicalKey(file);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** The scope a lock file belongs to: the project lock has its own name, every other lock is the user's. */
function lockScope(lockFile: string): SkillScope {
  return path.basename(lockFile) === PROJECT_LOCK_NAME ? "project" : "user";
}

interface LockFacts {
  managedBy: SkillManagedBy | null;
  lockProblem: SkillLockProblem | null;
}

function isLink(file: string): boolean {
  try {
    return fs.lstatSync(file).isSymbolicLink();
  } catch {
    return false;
  }
}

/**
 * The source types for which the user lock may be offered `skills update
 * --global`: the skills CLI fetches them again from a git host by name, using
 * the `skillPath` the lock records (a `github` entry without one was not acted
 * on when skills@1.10.1 was run by hand). Every other type (`local`,
 * `node_modules`, `well-known`, `download`) is re-added by naming a source, so
 * it stays a manual review.
 */
const UPDATABLE_SOURCE_TYPES: readonly string[] = ["github", "gitlab", "git"];

/**
 * Read one skills CLI lock. Only a missing file (ENOENT) means "not managed":
 * a lock that exists but cannot be read or understood might own the install,
 * so it is reported as a problem and writes are skipped. That includes a lock
 * with no `skills` map at all, and a link whose destination does not exist (the
 * read fails with ENOENT too, so the link itself is checked). A valid empty map
 * (`"skills": {}`), a map that lists other skills only and a link to a readable
 * lock are understood; the first two mean "not managed".
 */
function readLock(lockFile: string): LockFacts {
  const unmanaged: LockFacts = { managedBy: null, lockProblem: null };
  const problem = (reason: string): LockFacts => ({ managedBy: null, lockProblem: { lockFile, reason } });

  let text: string;
  try {
    text = fs.readFileSync(lockFile, "utf-8");
  } catch (err) {
    const code = errorCode(err);
    if (code !== "ENOENT") return problem(`could not be read (${code ?? "unknown error"})`);
    return isLink(lockFile) ? problem("is a link to a file that does not exist") : unmanaged;
  }

  let lock: unknown;
  try {
    lock = JSON.parse(text);
  } catch {
    return problem("is not valid JSON");
  }
  if (!isRecord(lock)) return problem("is not a JSON object");
  if (!isRecord(lock.skills)) return problem(lock.skills === undefined ? "has no skills map" : "has a skills value that is not an object");
  const entry = lock.skills[SKILL_NAME];
  if (entry === undefined) return unmanaged;
  if (!isRecord(entry)) return problem(`lists ${SKILL_NAME} as something other than an object`);
  const sourceType = stringOrNull(entry.sourceType);
  const source = stringOrNull(entry.source);
  const hasSkillPath = typeof entry.skillPath === "string" && entry.skillPath !== "";
  const updatable = sourceType !== null && UPDATABLE_SOURCE_TYPES.includes(sourceType) && source !== null && hasSkillPath;
  return { managedBy: { tool: "skills-cli", lockFile, sourceType, source, updatable }, lockProblem: null };
}

/**
 * Every lock that can own the copies under `options.base`. Who owns a copy
 * follows the directory it lives in, not the scope the command ran with: a
 * project's own `skills-lock.json` always applies, and under the home
 * directory (a user scope run, or a project rooted there) the user locks apply
 * as well, because `<home>/.agents/skills` is the global install and also the
 * project install of a project rooted at the home directory.
 *
 * There are two user locks there: the one the skills CLI reads in this
 * environment (the XDG one when `XDG_STATE_HOME` is non-empty, else the
 * default), and the default `~/.agents/.skill-lock.json`, which an earlier
 * install may have written before the variable was set. Setting the variable
 * hides the default lock from the skills CLI, but not the copies it described.
 * A path that reaches the same file as another counts once, whether it is a
 * link, a link on the way or a hard link.
 *
 * A relative `XDG_STATE_HOME` is ambiguous: the skills CLI reads it relative to
 * the folder it runs in, while the XDG rule calls it invalid and a tool that
 * follows the rule reads the default lock. Both are consulted, and `relative`
 * says so that `readLocks` can refuse to pick one.
 */
function applicableLocks(options: SkillsOptions): AppliedLocks {
  const project = skillsCliLockFile({ scope: "project", base: options.base });
  const underHome = options.scope === "user" || isSameDirectory(options.base, options.home);
  if (!underHome) return { files: [project], relative: null };
  const seen = skillsCliLockFile({ scope: "user", base: options.base, xdgStateHome: options.xdgStateHome, cwd: options.cwd });
  const fallback = skillsCliLockFile({ scope: "user", base: options.base });
  const value = options.xdgStateHome;
  const isRelative = value !== undefined && value !== "" && !path.isAbsolute(value);
  return { files: distinctFiles([project, seen, fallback]), relative: isRelative ? { value, reads: seen, fallback } : null };
}

interface AppliedLocks {
  files: string[];
  relative: { value: string; reads: string; fallback: string } | null;
}

function relativeStateReason(relative: NonNullable<AppliedLocks["relative"]>): string {
  return `lists ${SKILL_NAME}, but XDG_STATE_HOME is the relative path ${quoteForDisplay(relative.value)}: the skills CLI reads ${quoteForDisplay(relative.reads)} from the folder it runs in, while a tool that follows the XDG rule ignores a relative path and reads ${relative.fallback}, so it is unclear which user lock applies`;
}

/**
 * Combine the locks that apply to the directory. Any lock that cannot be read
 * or understood blocks writes; so do two locks that both list the skill, since
 * it is then unclear which one owns the install, and a user lock that lists the
 * skill behind a relative `XDG_STATE_HOME`, since the two places it could mean
 * disagree. Otherwise the one lock that lists the skill owns it, or nobody does.
 */
function readLocks(options: SkillsOptions): LockFacts {
  const { files, relative } = applicableLocks(options);
  const reads = files.map((lockFile) => readLock(lockFile));
  const broken = reads.find((facts) => facts.lockProblem !== null);
  if (broken !== undefined) return broken;

  const owners = reads.flatMap((facts) => (facts.managedBy === null ? [] : [facts.managedBy]));
  if (owners.length > 1) {
    const reason = `lists ${SKILL_NAME}, and so does the skills lock ${owners[1].lockFile}, so it is unclear which one owns the install`;
    return { managedBy: null, lockProblem: { lockFile: owners[0].lockFile, reason } };
  }
  if (owners.length === 1 && relative !== null && lockScope(owners[0].lockFile) === "user" && !sameFile(relative.reads, relative.fallback)) {
    return { managedBy: null, lockProblem: { lockFile: owners[0].lockFile, reason: relativeStateReason(relative) } };
  }
  return { managedBy: owners.length === 1 ? owners[0] : null, lockProblem: null };
}

function shippedInfo(shipped: ShippedSkill): SkillsStatusReport["shipped"] {
  return { version: shipped.version, sha256: shipped.sha256, source: shipped.source };
}

function targetStatus(item: TargetInspection): SkillTargetStatus {
  return { agent: item.agent, path: item.file, state: item.state, installedVersion: item.installedVersion, entry: item.entry };
}

function countStates(targets: readonly SkillTargetStatus[]): Record<SkillState, number> {
  const counts: Record<SkillState, number> = { missing: 0, current: 0, outdated: 0, newer: 0, customized: 0, symlink: 0, blocked: 0 };
  for (const target of targets) counts[target.state] += 1;
  return counts;
}

function countActions(targets: readonly SkillTargetResult[]): Record<SkillAction, number> {
  const counts: Record<SkillAction, number> = { created: 0, updated: 0, unchanged: 0, skipped: 0, failed: 0 };
  for (const target of targets) counts[target.action] += 1;
  return counts;
}

// ── Recommended commands ────────────────────────────────────

interface SkillFixContext {
  scope: SkillScope;
  base: string;
  cwd?: string;
  xdgStateHome?: string;
  managedBy: SkillManagedBy | null;
}

function shellQuote(value: string): string {
  return /^[A-Za-z0-9_@%+=:,./-]+$/.test(value) ? value : `'${value.replace(/'/g, "'\\''")}'`;
}

function runsAtBase(context: SkillFixContext): boolean {
  return context.scope === "user" || context.cwd === undefined || path.resolve(context.cwd) === context.base;
}

/**
 * A repair command would have to name the base, and the base holds a character
 * that every printed line escapes (see `escapeForTerminal`). The printed
 * command would then name a different folder, so none is given: a manual
 * review says to run `skills status` from the folder itself, where the command
 * needs no path.
 */
function baseUnprintable(context: SkillFixContext): boolean {
  return !runsAtBase(context) && escapeForTerminal(context.base) !== context.base;
}

const needsRepair = (target: SkillTargetStatus): boolean => target.state === "missing" || target.state === "outdated";

const DISPLAY_TEXT_LIMIT = 200;

/**
 * Characters a JSON string literal leaves as they are but a terminal acts on:
 * the DEL and C1 controls (the 8-bit CSI and OSC introducers among them), the
 * Unicode line and paragraph separators, the bidirectional and byte-order
 * marks that reorder or hide the text around them, and the invisible
 * characters (soft hyphen, zero-width spaces and joiners, invisible operators,
 * tag characters) that hide text inside what looks like a plain value.
 */
const TERMINAL_ACTIVE_RANGES: ReadonlyArray<readonly [number, number]> = [
  [0x7f, 0x9f],
  [0xad, 0xad],
  [0x61c, 0x61c],
  [0x200b, 0x200f],
  [0x2028, 0x2029],
  [0x202a, 0x202e],
  [0x2060, 0x2064],
  [0x2066, 0x2069],
  [0xfeff, 0xfeff],
  [0xe0000, 0xe007f],
];

const rangeClass = (ranges: ReadonlyArray<readonly [number, number]>): string =>
  ranges.map(([from, to]) => `\\u{${from.toString(16)}}-\\u{${to.toString(16)}}`).join("");

const TERMINAL_ACTIVE = new RegExp(`[${rangeClass(TERMINAL_ACTIVE_RANGES)}]`, "gu");

/** The C0 controls (newline and ESC among them) on top of `TERMINAL_ACTIVE`. */
const TERMINAL_UNSAFE = new RegExp(`[${rangeClass([[0x00, 0x1f], ...TERMINAL_ACTIVE_RANGES])}]`, "gu");

/** `\uXXXX` for every UTF-16 unit of `char`, as a JSON string literal writes it. */
function escapeUnits(char: string): string {
  let escaped = "";
  for (let i = 0; i < char.length; i += 1) escaped += `\\u${char.charCodeAt(i).toString(16).padStart(4, "0")}`;
  return escaped;
}

/**
 * Make one line of text output safe to print as it is: every character that
 * could end the line, start a forged one, drive the terminal or hide text is
 * written as `\uXXXX`. Text without such characters is returned unchanged, so
 * ordinary paths and messages print exactly as before. Applied to whole lines
 * at the point they are printed, so a path the filesystem controls (a project
 * folder whose name holds a newline and `Fix: …`) cannot forge a line even
 * where it is not quoted as data.
 *
 * @param line - One line about to be printed.
 * @returns The line with unsafe characters escaped.
 * @example escapeForTerminal("Scope: project (/repo)")
 */
export function escapeForTerminal(line: string): string {
  return line.replace(TERMINAL_UNSAFE, escapeUnits);
}

/**
 * Show text that a repository or the filesystem controls (a lock's source, a
 * link's destination, a version stamp, a relative `XDG_STATE_HOME`) as quoted
 * data on one line. It cannot start a line of its own, move the cursor, set
 * the window title, reorder the text around it or pass for a command: a JSON
 * string literal escapes the quote, the backslash and the C0 controls (newline
 * and ESC included), and the characters a terminal still acts on are escaped as
 * `\uXXXX` on top. Long values are cut at 200 characters.
 *
 * @param value - Text read from a lock file, a link, a skill file or the environment.
 * @returns A quoted literal of at most 200 characters of the value, safe to print.
 * @example quoteForDisplay("owner/repo")
 */
export function quoteForDisplay(value: string): string {
  const shown = value.length > DISPLAY_TEXT_LIMIT ? `${value.slice(0, DISPLAY_TEXT_LIMIT)}…` : value;
  return JSON.stringify(shown).replace(TERMINAL_ACTIVE, escapeUnits);
}

/**
 * The sentence that hands a repair to a person when it would have to name the
 * source a lock records. No command is built from lock contents: the source is
 * shown as quoted data and the person decides whether to trust it.
 */
function lockSourceReview(managedBy: SkillManagedBy): string {
  const type = managedBy.sourceType !== null && /^[\w-]{1,32}$/.test(managedBy.sourceType) ? managedBy.sourceType : "an unrecognised type";
  const recorded = managedBy.source === null ? " with no source" : ` as coming from ${type} ${quoteForDisplay(managedBy.source)}`;
  return `The skills lock ${managedBy.lockFile} records ${SKILL_NAME}${recorded}. That text comes from the lock, not from this CLI, so no command is built from it: if you trust that source, update the copy with the skills CLI yourself, then run \`skills status\` again.`;
}

interface ManagedAdvice {
  fixes: string[];
  review: string[];
}

/**
 * The user lock the skills CLI reads in this environment, when it is not the
 * one that lists the skill. A `skills ... --global` command acts on that lock
 * only, so it would act on the wrong one.
 */
function unseenLock(context: SkillFixContext, managedBy: SkillManagedBy): string | null {
  const seen = skillsCliLockFile({ scope: "user", base: context.base, xdgStateHome: context.xdgStateHome, cwd: context.cwd });
  return sameFile(managedBy.lockFile, seen) ? null : seen;
}

function unseenLockReview(managedBy: SkillManagedBy, seen: string): string {
  return `The skills lock ${managedBy.lockFile} lists ${SKILL_NAME}, but with XDG_STATE_HOME set the skills CLI reads ${seen} instead, so it cannot see that lock and a skills command would act on the wrong one. No command is printed: run the skills CLI with XDG_STATE_HOME unset to update the copy, then run \`skills status\` again.`;
}

/**
 * What to tell a person whose install the skills CLI owns. A project lock is a
 * file of the repository, so whoever wrote the repository wrote it: nothing is
 * run on its strength, not even a fixed command, and the source it records is
 * shown as quoted data (this holds when every copy is missing and in either
 * scope). The user lock is the person's own, so an outdated copy gets the fixed
 * `npx skills update ... --global --yes` when that lock is the one the skills
 * CLI reads and it records a source the CLI can act on (`updatable`). Anything
 * else is handed over for review: a missing copy, a source that has to be
 * re-added by name, and a lock the skills CLI does not read.
 */
function managedAdvice(targets: readonly SkillTargetStatus[], context: SkillFixContext, managedBy: SkillManagedBy): ManagedAdvice {
  const outdated = targets.some((target) => target.state === "outdated");
  const missing = targets.length > 0 && targets.every((target) => target.state === "missing");
  if (!outdated && !missing) return { fixes: [], review: [] };

  const refer: ManagedAdvice = { fixes: [], review: [lockSourceReview(managedBy)] };
  if (lockScope(managedBy.lockFile) === "project") return refer;

  const seen = unseenLock(context, managedBy);
  if (seen !== null) return { fixes: [], review: [unseenLockReview(managedBy, seen)] };
  return outdated && managedBy.updatable ? { fixes: [`npx skills update ${SKILL_NAME} --global --yes`], review: [] } : refer;
}

/** How a printed command reaches this CLI on a machine with only `npx`: the tag the package is published on. */
const SKILL_CLI = "npx codebase-intelligence@canary";

/**
 * Safe, non-destructive commands that repair what can be repaired, each
 * runnable exactly as printed from the directory the caller runs in and from a
 * machine that has only `npx` (no global install). A command only ever
 * installs a missing copy or upgrades an outdated, unedited one; it never
 * removes, moves or replaces a link or directory. Linked and unexpected
 * entries get no command (they are never written through, see
 * `skillManualReviews`). An install owned by the skills CLI gets one fixed
 * command only when the user lock owns it and the skills CLI can act on its
 * source (see `managedAdvice`); a project lock never gets one.
 *
 * @param targets - Target states, before or after a write.
 * @param context - Scope, base directory, working directory and lock facts.
 * @returns Zero or more shell commands.
 * @example skillFixes(report.targets, { scope: "project", base: "/repo", managedBy: null })
 */
export function skillFixes(targets: readonly SkillTargetStatus[], context: SkillFixContext): string[] {
  const { managedBy } = context;
  if (managedBy !== null) return managedAdvice(targets, context, managedBy).fixes;
  if (baseUnprintable(context)) return [];

  const command = (verb: "install" | "upgrade", list: readonly SkillTargetStatus[]): string => {
    const where = runsAtBase(context) ? [] : [shellQuote(context.base)];
    return [SKILL_CLI, "skills", verb, ...where, "--scope", context.scope, "--agents", list.map((target) => target.agent).join(",")].join(" ");
  };

  const toInstall = targets.filter((target) => target.state === "missing");
  const toUpgrade = targets.filter((target) => target.state === "outdated");

  const fixes: string[] = [];
  if (toInstall.length > 0) fixes.push(command("install", toInstall));
  if (toUpgrade.length > 0) fixes.push(command("upgrade", toUpgrade));
  return fixes;
}

/**
 * Where a link points, as quoted data: the destination is text stored in the
 * link, which the repository that holds the link wrote.
 */
function linkDestination(entry: SkillEntry): string {
  return entry.detail === null ? "an unknown path" : quoteForDisplay(entry.detail);
}

function reviewSentence(entry: SkillEntry, how: string): string {
  return `${entry.path} is a link that ${how}. Nothing here changes it: repair or replace it yourself, then run \`skills status\` again.`;
}

/**
 * Links that stop a target from working and that only a person should
 * resolve: a link whose destination does not exist, and a link that loops back
 * on itself. They can sit on any level of the path, including the folder that
 * holds all of an agent's own files (`.claude`), so no command ever removes or
 * replaces one; each is described by its path and what is wrong with it.
 *
 * @param targets - Target states, before or after a write.
 * @returns One sentence per dangling or looping link, never a command.
 * @example skillManualReviews(report.targets)
 */
function skillManualReviews(targets: readonly SkillTargetStatus[]): string[] {
  return targets.flatMap(({ entry }) => {
    if (entry?.kind === "dangling-symlink") return [reviewSentence(entry, `points to ${linkDestination(entry)}, which does not exist`)];
    if (entry?.kind === "symlink-loop") return [reviewSentence(entry, `loops back on itself (${linkDestination(entry)})`)];
    return [];
  });
}

/**
 * Everything a person must resolve before this CLI can act again: first the
 * skills lock when it cannot be read or understood (the skills CLI owns that
 * file, so nothing here edits, removes or overrides it), then a repair that
 * would have to name the source the lock records, then each broken link.
 *
 * @param targets - Target states, before or after a write.
 * @param lock - What the locks that apply say: who owns the install, or what is wrong with them.
 * @param context - Scope, base directory and working directory of the run.
 * @returns One sentence per item, never a command.
 */
function manualReviews(targets: readonly SkillTargetStatus[], lock: LockFacts, context: SkillFixContext): string[] {
  const { lockProblem, managedBy } = lock;
  const problem =
    lockProblem === null
      ? []
      : [
          `The skills lock ${lockProblem.lockFile} ${lockProblem.reason}. Writes are skipped while it is unclear whether the skills CLI owns this install, and nothing here edits or removes the lock: review it yourself, then run \`skills status\` again.`,
        ];
  const source = managedBy === null ? [] : managedAdvice(targets, context, managedBy).review;
  const unprintable =
    lockProblem === null && managedBy === null && baseUnprintable(context) && targets.some(needsRepair)
      ? [
          `The project root ${quoteForDisplay(context.base)} has a character in its path that a printed command cannot carry as typed, so no repair command naming it is printed: run \`${SKILL_CLI} skills status\` from that folder itself, where the repair command needs no path.`,
        ]
      : [];
  return [...problem, ...source, ...unprintable, ...skillManualReviews(targets)];
}

function fixContext(options: SkillsOptions, managedBy: SkillManagedBy | null): SkillFixContext {
  return { scope: options.scope, base: options.base, cwd: options.cwd, xdgStateHome: options.xdgStateHome, managedBy };
}

/**
 * Fix commands for a report. None while the lock is unreadable: `install` and
 * `upgrade` would skip every write, so a printed command could not work.
 */
function repairs(targets: readonly SkillTargetStatus[], context: SkillFixContext, lockProblem: SkillLockProblem | null): string[] {
  return lockProblem === null ? skillFixes(targets, context) : [];
}

/**
 * Report the state of the skill in every selected target. Read-only.
 *
 * @param shipped - The skill shipped in the package.
 * @param options - Scope, base directory and agents to inspect.
 * @returns Per-target state, a count per state, who manages the install and the commands that repair it.
 */
export function skillsStatus(shipped: ShippedSkill, options: SkillsOptions): SkillsStatusReport {
  const targets = inspectAll(shipped, options).map(targetStatus);
  const lock = readLocks(options);
  const context = fixContext(options, lock.managedBy);
  return {
    scope: options.scope,
    root: options.base,
    shipped: shippedInfo(shipped),
    targets,
    summary: countStates(targets),
    managedBy: lock.managedBy,
    lockProblem: lock.lockProblem,
    fixes: repairs(targets, context, lock.lockProblem),
    manualReview: manualReviews(targets, lock, context),
  };
}

interface SkillsApplyOptions extends SkillsOptions {
  /** Write targets that are missing. */
  create: boolean;
  /** Replace untouched older copies. */
  update: boolean;
  /**
   * Also replace customized copies and copies owned by the skills CLI. Never
   * applies to symlinks or blocked targets.
   */
  force: boolean;
}

function writeAtomic(file: string, content: string, mode: number | null): void {
  const temp = path.join(path.dirname(file), `.SKILL.md.${crypto.randomBytes(6).toString("hex")}.tmp`);
  try {
    fs.writeFileSync(temp, content, { encoding: "utf-8", flag: "wx" });
    if (mode !== null) fs.chmodSync(temp, mode);
    fs.renameSync(temp, file);
  } catch (err) {
    fs.rmSync(temp, { force: true });
    throw err;
  }
}

function applyTarget(shipped: ShippedSkill, item: TargetInspection, options: SkillsApplyOptions, lock: LockFacts): SkillTargetResult {
  const done = (action: SkillAction, state: SkillState = item.state): SkillTargetResult => ({
    ...targetStatus(item),
    state,
    installedVersion: state === "current" && action !== "unchanged" ? shipped.version : item.installedVersion,
    entry: state === "current" ? null : item.entry,
    action,
    error: null,
  });

  const write = (action: "created" | "updated"): SkillTargetResult => {
    if ((lock.managedBy !== null || lock.lockProblem !== null) && !options.force) return done("skipped");
    if (action === "created") fs.mkdirSync(item.dir, { recursive: true });
    writeAtomic(item.file, shipped.content, item.mode);
    return done(action, "current");
  };

  switch (item.state) {
    case "missing":
      return options.create ? write("created") : done("unchanged");
    case "outdated":
      return options.update ? write("updated") : done("unchanged");
    case "customized":
    case "newer":
      if (!options.update) return done("unchanged");
      return options.force ? write("updated") : done("skipped");
    case "current":
      return done("unchanged");
    case "symlink":
    case "blocked":
      return done(options.create || options.update ? "skipped" : "unchanged");
  }
}

/**
 * Describe the link or unexpected entry that makes a target `symlink` or
 * `blocked`, as one phrase naming the path and what was found there.
 *
 * @param entry - The offending entry from a target's status.
 * @returns A phrase such as `<path> links to <dest>, which does not exist; left alone`.
 */
export function describeSkillEntry(entry: SkillEntry): string {
  const destination = linkDestination(entry);
  switch (entry.kind) {
    case "symlink":
      return `${entry.path} links to ${destination}; left alone`;
    case "symlink-without-skill":
      return `${entry.path} links to ${destination}, which has no skill; left alone`;
    case "dangling-symlink":
      return `${entry.path} links to ${destination}, which does not exist; left alone`;
    case "symlink-loop":
      return `${entry.path} is a link that loops back on itself (${destination}); left alone`;
    case "unexpected-type":
      return `${entry.path} is not a ${entry.detail === "file" ? "regular file" : "directory"}; left alone`;
    case "unreadable":
      return `${entry.path} could not be read (${entry.detail ?? "an unknown path"}); left alone`;
  }
}

/**
 * Say in one phrase why a target was `skipped` or `failed`, following the
 * order in which `applySkills` decides: a link or unexpected entry first, then
 * an edited or newer copy, then ownership by the skills CLI (or a lock that
 * cannot be understood).
 *
 * @param report - The apply report the target belongs to.
 * @param target - One of its targets.
 * @returns The reason, or `null` when the target was created, updated or unchanged.
 */
export function describeNotWritten(report: SkillsApplyReport, target: SkillTargetResult): string | null {
  if (target.action === "failed") return target.error ?? `could not write ${target.path}`;
  if (target.action !== "skipped") return null;
  if (target.entry !== null) return describeSkillEntry(target.entry);
  if (target.state === "customized") return "edited locally";
  if (target.state === "newer") return `version ${target.installedVersion === null ? "unknown" : quoteForDisplay(target.installedVersion)} is newer than this CLI's ${report.shipped.version}`;
  if (report.managedBy !== null) return `managed by the skills CLI (${report.managedBy.lockFile})`;
  return report.lockProblem === null ? "left alone" : `the skills lock ${report.lockProblem.lockFile} ${report.lockProblem.reason}`;
}

/**
 * Apply one target, turning a filesystem error into a `failed` result so one
 * unwritable target neither hides the others nor loses their results.
 */
function applyTargetReporting(shipped: ShippedSkill, item: TargetInspection, options: SkillsApplyOptions, lock: LockFacts): SkillTargetResult {
  try {
    return applyTarget(shipped, item, options, lock);
  } catch (err) {
    return { ...targetStatus(item), action: "failed", error: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Apply the requested writes to every selected target. Only the
 * `<skills dir>/codebase-intelligence/SKILL.md` files are written; links and
 * unexpected entries anywhere on the path are reported and left alone, installs
 * owned by the skills CLI are left to it unless `force` is set, and the shipped
 * bytes are copied unchanged. A target whose write fails is reported as
 * `failed` with the error and the remaining targets are still applied.
 *
 * @param shipped - The skill shipped in the package.
 * @param options - Targets plus which kinds of write are allowed.
 * @returns Per-target action and resulting state, plus the commands that repair what is left.
 */
export function applySkills(shipped: ShippedSkill, options: SkillsApplyOptions): SkillsApplyReport {
  const lock = readLocks(options);
  const targets = inspectAll(shipped, options).map((item) => applyTargetReporting(shipped, item, options, lock));
  const context = fixContext(options, lock.managedBy);
  return {
    scope: options.scope,
    root: options.base,
    shipped: shippedInfo(shipped),
    targets,
    summary: countActions(targets),
    managedBy: lock.managedBy,
    lockProblem: lock.lockProblem,
    fixes: repairs(targets, context, lock.lockProblem),
    manualReview: manualReviews(targets, lock, context),
  };
}

function isSameDirectory(a: string, b: string): boolean {
  if (path.resolve(a) === path.resolve(b)) return true;
  try {
    return fs.realpathSync.native(a) === fs.realpathSync.native(b);
  } catch {
    return false;
  }
}

/**
 * Find the git repository containing `start`. A repository whose root is the
 * home directory does not count: a dotfiles repo there is common, and treating
 * it as the project would put the project skills into the home directory.
 *
 * @param start - Any path inside the repository.
 * @param home - The home directory, injected by the caller. A repository rooted there is ignored.
 * @returns The repository root, or null when `start` is not inside one.
 * @example findRepoRoot("/work/repo/src", "/work/me")
 */
export function findRepoRoot(start: string, home?: string): string | null {
  let current = path.resolve(start);
  for (;;) {
    if (fs.existsSync(path.join(current, ".git"))) return home !== undefined && isSameDirectory(current, home) ? null : current;
    const parent = path.dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}
