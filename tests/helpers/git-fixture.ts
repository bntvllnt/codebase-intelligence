import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseCodebase } from "../../src/parser/index.js";

const GIT_EMAIL = "32437578+bntvllnt@users.noreply.github.com";

/** Throwaway real git repositories for module-level tests: own HOME, no global or system git config, noreply identity. */
interface GitFixtures {
  root: string;
  git: (dir: string, args: readonly string[]) => string;
  write: (dir: string, rel: string, content: string) => void;
  commit: (dir: string, message: string) => void;
  repo: (name: string) => string;
  plain: (name: string) => string;
  /** Churn per file as `parseCodebase` reports it, keyed by the forward-slash path relative to the analyzed root. */
  churnOf: (dir: string) => Record<string, number>;
  /** A history with every shape churn has to count: a side branch, a merge, a rename, `.tsx`, files that are not TypeScript. */
  richHistory: (name: string) => string;
  dispose: () => void;
}

export function createGitFixtures(prefix: string): GitFixtures {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `${prefix}-`));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), `${prefix}-home-`));
  const git = (dir: string, args: readonly string[]): string =>
    execFileSync("git", ["-c", "core.hooksPath=/dev/null", "-c", `user.email=${GIT_EMAIL}`, "-c", "user.name=Churn Test", ...args], {
      cwd: dir,
      env: { ...process.env, HOME: home, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  const write = (dir: string, rel: string, content: string): void => {
    const full = path.join(dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  };
  const commit = (dir: string, message: string): void => {
    git(dir, ["add", "-A"]);
    git(dir, ["commit", "-q", "-m", message]);
  };
  const plain = (name: string): string => {
    const dir = path.join(root, name);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  };
  const repo = (name: string): string => {
    const dir = plain(name);
    git(dir, ["init", "-q", "-b", "main"]);
    return dir;
  };
  return {
    root,
    git,
    write,
    commit,
    repo,
    plain,
    churnOf: (dir) =>
      Object.fromEntries(
        parseCodebase(dir)
          .map((file): [string, number] => [file.relativePath.replaceAll("\\", "/"), file.churn])
          .sort(([left], [right]) => left.localeCompare(right)),
      ),
    richHistory: (name) => {
      const dir = repo(name);
      write(dir, "src/a.ts", "export const a = 1;\n");
      write(dir, "src/b.ts", "export const b = 1;\n");
      write(dir, "src/view.tsx", "export const view = 1;\n");
      write(dir, "README.md", "one\n");
      commit(dir, "base");
      write(dir, "src/a.ts", "export const a = 2;\n");
      commit(dir, "touch a on main");
      git(dir, ["checkout", "-q", "-b", "side"]);
      write(dir, "src/b.ts", "export const b = 2;\n");
      write(dir, "src/view.tsx", "export const view = 2;\n");
      write(dir, "docs/notes.md", "side\n");
      commit(dir, "side work");
      write(dir, "src/b.ts", "export const b = 3;\n");
      commit(dir, "more side work");
      git(dir, ["checkout", "-q", "main"]);
      write(dir, "src/c.ts", "export const c = 1;\n");
      commit(dir, "add c on main");
      git(dir, ["merge", "-q", "--no-ff", "-m", "merge side", "side"]);
      git(dir, ["mv", "src/c.ts", "src/c2.ts"]);
      commit(dir, "rename c");
      git(dir, ["tag", "release-1"]);
      git(dir, ["checkout", "-q", "-b", "unmerged"]);
      write(dir, "src/a.ts", "export const a = 3;\n");
      commit(dir, "unmerged work");
      git(dir, ["checkout", "-q", "main"]);
      return dir;
    },
    dispose: () => {
      fs.rmSync(root, { recursive: true, force: true });
      fs.rmSync(home, { recursive: true, force: true });
    },
  };
}
