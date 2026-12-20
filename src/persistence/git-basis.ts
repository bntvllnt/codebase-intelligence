import { execFileSync } from "child_process";
import { createHash } from "crypto";
import { z } from "zod";
import { OFF_HEAD_DIGEST, offHeadChurnDigest } from "../parser/git-churn.js";
import type { GitBasis, HistoryGitShape } from "../types/index.js";

const GIT_TIMEOUT_MS = 15_000;
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;

/** A digest as stored. One written by another version, damaged or absent reads as no digest rather than as a different one, and never fails the entry it sits in. */
export const offHeadDigestSchema = z
  .unknown()
  .optional()
  .transform((value) => (typeof value === "string" && OFF_HEAD_DIGEST.test(value) ? value : null));

/** Why a digest is missing, as stored. An unrecognized value reads as no reason. */
export const gitProblemSchema = z.enum(["digest-failed", "churn-failed", "refs-changed"]).nullable().catch(null);

const gitBasisSchema = z.object({ shape: z.enum(["non-git", "shallow", "full"]), offHead: offHeadDigestSchema, problem: gitProblemSchema });

/** A basis plus the fingerprint of the git state it was read in, so a later look can tell whether git moved since. */
interface GitBasisReading {
  basis: GitBasis;
  /** Null when git state could not be fingerprinted; never equal to any later fingerprint. */
  state: string | null;
}

function gitOutput(rootDir: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd: rootDir,
    encoding: "utf-8",
    timeout: GIT_TIMEOUT_MS,
    maxBuffer: MAX_OUTPUT_BYTES,
    stdio: ["ignore", "pipe", "ignore"],
  });
}

/** What a failed `execFileSync` still printed: `rev-parse --verify --quiet` exits 1 on an unborn HEAD after printing the flags. */
function printedBeforeFailing(error: unknown): string {
  return typeof error === "object" && error !== null && "stdout" in error && typeof error.stdout === "string" ? error.stdout : "";
}

/** The clone shape and HEAD from one git call. Null outside a work tree, or when git cannot run. */
function repositoryFacts(rootDir: string): { shallow: boolean; head: string | null } | null {
  let printed: string;
  try {
    printed = gitOutput(rootDir, ["rev-parse", "--is-inside-work-tree", "--is-shallow-repository", "--verify", "--quiet", "HEAD"]);
  } catch (error) {
    printed = printedBeforeFailing(error);
  }
  const [inside, shallow, head = ""] = printed.split("\n");
  return inside === "true" ? { shallow: shallow === "true", head: head === "" ? null : head } : null;
}

/** Fingerprint of the clone shape, HEAD and every ref with its tip. Null when the refs cannot be listed. */
function stateOf(rootDir: string, facts: { shallow: boolean; head: string | null }): string | null {
  try {
    const refs = gitOutput(rootDir, ["for-each-ref", "--format=%(objectname) %(refname)"]);
    return createHash("sha256").update(`${String(facts.shallow)}\n${facts.head ?? ""}\n${refs}`).digest("hex");
  } catch {
    return null;
  }
}

/**
 * What `git log --all` (the source of churn, and so of health) can see: the clone shape and a digest of what
 * the commits beyond HEAD add to churn. HEAD progress leaves the digest alone, and so does anything churn does
 * not read: a docs-only commit, a note, a tag, another package, a ref that only aliases a commit HEAD reaches.
 * A new TypeScript commit on any other branch, a fetch that brings one in, a staged change in a stash or a
 * merge changes it. Reads git state twice (shape and refs, then the digest), three calls in all.
 */
export function readGitBasis(rootDir: string): GitBasisReading {
  const facts = repositoryFacts(rootDir);
  if (facts === null) return { basis: { shape: "non-git", offHead: null, problem: null }, state: "non-git" };
  const shape: HistoryGitShape = facts.shallow ? "shallow" : "full";
  const state = stateOf(rootDir, facts);
  try {
    return { basis: { shape, offHead: offHeadChurnDigest(rootDir, facts.head !== null), problem: null }, state };
  } catch {
    return { basis: { shape, offHead: null, problem: "digest-failed" }, state };
  }
}

/** Fingerprint of git state as it is now, to compare with `GitBasisReading.state` after churn was read. Two git calls. */
export function readGitState(rootDir: string): string | null {
  const facts = repositoryFacts(rootDir);
  return facts === null ? "non-git" : stateOf(rootDir, facts);
}

/**
 * The basis a build may record for the churn it read. A digest taken before churn was read certifies that
 * churn only if churn was read, and git did not move in between; otherwise the basis is unknown, with the reason.
 */
export function settleGitBasis(reading: GitBasisReading, churnRead: boolean, stateAfter: string | null): GitBasis {
  const { basis, state } = reading;
  if (basis.shape === "non-git" || basis.problem !== null) return basis;
  if (!churnRead) return { shape: basis.shape, offHead: null, problem: "churn-failed" };
  return state !== null && state === stateAfter ? basis : { shape: basis.shape, offHead: null, problem: "refs-changed" };
}

/** Read a stored basis; null when absent or not in the expected shape (an index from before it was recorded). */
export function parseGitBasis(value: unknown): GitBasis | null {
  const parsed = gitBasisSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** Whether a stored basis describes the same git state as the current one. */
export function sameGitBasis(stored: GitBasis | null, current: GitBasis): boolean {
  return stored !== null && stored.shape === current.shape && stored.offHead === current.offHead;
}
