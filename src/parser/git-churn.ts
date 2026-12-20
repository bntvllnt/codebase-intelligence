import { execFileSync } from "child_process";
import { createHash } from "crypto";
import path from "path";

const LOG_TIMEOUT_MS = 30_000;
const LOG_MAX_BYTES = 50 * 1024 * 1024;

/** An off-HEAD digest as stored: a version tag and 16 hex. A digest from another version is not comparable with it. */
export const OFF_HEAD_DIGEST = /^v1:[0-9a-f]{16}$/;

/**
 * The one definition of what churn reads: every ref (`--all`), file names relative to the root, only what lies
 * under the root (`-- .`), and the files each commit touched. The churn counts and the digest of the commits
 * beyond HEAD both come from this log, so they cannot read different histories. `beyondHead` narrows the same
 * log to the commits HEAD does not reach.
 */
function churnLogArgs(beyondHead: boolean): string[] {
  return ["log", "--all", ...(beyondHead ? ["--not", "HEAD"] : []), "--relative", "--name-only", "-z", "--format=", "--", "."];
}

function readChurnLog(rootDir: string, beyondHead: boolean): string {
  return execFileSync("git", churnLogArgs(beyondHead), {
    cwd: rootDir,
    encoding: "utf-8",
    timeout: LOG_TIMEOUT_MS,
    maxBuffer: LOG_MAX_BYTES,
    stdio: ["ignore", "pipe", "ignore"],
  });
}

/** Commits per file, in git's forward-slash spelling, for the files churn counts: TypeScript sources. */
function countChurnedFiles(log: string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const file of log.split("\0")) {
    if (file.endsWith(".ts") || file.endsWith(".tsx")) counts.set(file, (counts.get(file) ?? 0) + 1);
  }
  return counts;
}

/**
 * Read churn from git: commits per TypeScript file, keyed by the path relative to the root with the platform
 * separator. A failure (not a repository, git missing, timeout, output limit) leaves every count at zero and
 * reports `ok: false`, so a caller that records the result can tell a repository with no history from one whose
 * history could not be read.
 */
export function readGitChurn(rootDir: string): { counts: Map<string, number>; ok: boolean } {
  try {
    const counts = new Map<string, number>();
    for (const [file, count] of countChurnedFiles(readChurnLog(rootDir, false))) counts.set(file.replaceAll("/", path.sep), count);
    return { counts, ok: true };
  } catch {
    return { counts: new Map<string, number>(), ok: false };
  }
}

/**
 * A digest of what the commits beyond HEAD add to churn: the per-file counts of the same log, restricted to the
 * commits HEAD does not reach. It changes when such a commit touches a TypeScript file under the root and not
 * for anything churn does not read (a docs-only commit, a note, a tag, another package, a ref that only aliases
 * a commit HEAD already reaches). Throws when git fails. Without a HEAD yet every commit is beyond it.
 */
export function offHeadChurnDigest(rootDir: string, headExists: boolean): string {
  const counts = countChurnedFiles(readChurnLog(rootDir, headExists));
  const lines = [...counts].map(([file, count]) => `${file}\0${String(count)}`).sort();
  return `v1:${createHash("sha256").update(lines.join("\n")).digest("hex").slice(0, 16)}`;
}
