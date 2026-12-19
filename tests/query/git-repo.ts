import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@example.com",
};

const createdDirs: string[] = [];

/** Run a git command in `dir`, discarding output. */
export function git(dir: string, args: string[]): void {
  execFileSync("git", ["-c", "core.hooksPath=/dev/null", ...args], { cwd: dir, env: GIT_ENV, stdio: "ignore" });
}

/** The current HEAD commit hash of the repository at `dir`. */
export function headOf(dir: string): string {
  return execFileSync("git", ["rev-parse", "HEAD"], { cwd: dir, env: GIT_ENV, encoding: "utf-8" }).trim();
}

/** Write a file below `root`, creating parent directories. */
export function writeFile(root: string, relativePath: string, content: string): void {
  const target = path.join(root, relativePath);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content, "utf-8");
}

/** Create a temp directory that {@link removeTempDirs} deletes. */
export function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  createdDirs.push(dir);
  return dir;
}

/** Create a real git repository with one commit containing `files` (path to content). */
export function createGitRepo(prefix: string, files: Record<string, string>): string {
  const dir = createTempDir(prefix);
  for (const [relativePath, content] of Object.entries(files)) {
    writeFile(dir, relativePath, content);
  }
  git(dir, ["init"]);
  git(dir, ["config", "user.email", "t@example.com"]);
  git(dir, ["config", "user.name", "t"]);
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-m", "base", "--no-gpg-sign"]);
  return dir;
}

/** Delete every directory created through this module. Call from `afterEach`. */
export function removeTempDirs(): void {
  for (const dir of createdDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
