import { execFileSync } from "child_process";
import { createHash } from "crypto";
import { z } from "zod";
import type { GitBasis, HistoryGitShape } from "../types/index.js";

const GIT_TIMEOUT_MS = 15_000;
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;

/** Shared with the history entry schema, which stores the same buckets. */
export const gitRefsSchema = z.object({ remoteBranches: z.enum(["none", "one", "many"]), tags: z.enum(["none", "some"]) });

const gitBasisSchema = z.object({ shape: z.enum(["non-git", "shallow", "full"]), refs: gitRefsSchema.nullable(), offHead: z.string().nullable() });

function gitLines(rootDir: string, args: string[]): string[] {
  const output = execFileSync("git", args, {
    cwd: rootDir,
    encoding: "utf-8",
    timeout: GIT_TIMEOUT_MS,
    maxBuffer: MAX_OUTPUT_BYTES,
    stdio: ["ignore", "pipe", "ignore"],
  });
  return output.split("\n").filter(Boolean);
}

function gitShape(rootDir: string): HistoryGitShape {
  try {
    const [inside, shallow] = gitLines(rootDir, ["rev-parse", "--is-inside-work-tree", "--is-shallow-repository"]);
    return inside !== "true" ? "non-git" : shallow === "true" ? "shallow" : "full";
  } catch {
    return "non-git";
  }
}

/** Counts of remote-tracking branches and tags, bucketed so ordinary pushes and new branches do not change them. */
function refBuckets(rootDir: string): GitBasis["refs"] {
  try {
    const names = gitLines(rootDir, ["for-each-ref", "--format=%(refname)", "refs/remotes", "refs/tags"]);
    const remoteBranches = names.filter((name) => name.startsWith("refs/remotes/") && !name.endsWith("/HEAD")).length;
    const tags = names.filter((name) => name.startsWith("refs/tags/")).length;
    return { remoteBranches: remoteBranches === 0 ? "none" : remoteBranches === 1 ? "one" : "many", tags: tags === 0 ? "none" : "some" };
  } catch {
    return null;
  }
}

function headExists(rootDir: string): boolean {
  try {
    gitLines(rootDir, ["rev-parse", "--verify", "--quiet", "HEAD"]);
    return true;
  } catch {
    return false;
  }
}

/** Commits `git log --all` sees that HEAD does not reach. An unborn HEAD reaches nothing, so every commit counts. */
function offHeadIds(rootDir: string): string[] {
  try {
    return gitLines(rootDir, ["rev-list", "--all", "--not", "HEAD"]);
  } catch (error) {
    if (headExists(rootDir)) throw error;
    return gitLines(rootDir, ["rev-list", "--all"]);
  }
}

function offHeadDigest(rootDir: string): string | null {
  try {
    return createHash("sha256").update(JSON.stringify(offHeadIds(rootDir).sort())).digest("hex").slice(0, 16);
  } catch {
    return null;
  }
}

/**
 * What `git log --all` (the source of churn, and so of health) can see: the clone shape, bucketed ref counts,
 * and a digest of the commits it sees beyond HEAD. HEAD progress leaves the digest alone; a new commit on any
 * other branch, a fetch that advances a remote branch, a stash or a merge changes it.
 */
export function computeGitBasis(rootDir: string): GitBasis {
  const shape = gitShape(rootDir);
  return shape === "non-git" ? { shape, refs: null, offHead: null } : { shape, refs: refBuckets(rootDir), offHead: offHeadDigest(rootDir) };
}

/** Read a stored basis; null when absent or not in the expected shape (an index from before it was recorded). */
export function parseGitBasis(value: unknown): GitBasis | null {
  const parsed = gitBasisSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** Whether a stored basis describes the same git state as the current one. */
export function sameGitBasis(stored: GitBasis | null, current: GitBasis): boolean {
  return (
    stored !== null &&
    stored.shape === current.shape &&
    stored.offHead === current.offHead &&
    stored.refs?.remoteBranches === current.refs?.remoteBranches &&
    stored.refs?.tags === current.refs?.tags
  );
}
