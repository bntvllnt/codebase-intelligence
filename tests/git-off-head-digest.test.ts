import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { offHeadChurnDigest, readGitChurn } from "../src/parser/git-churn.js";
import { createGitFixtures } from "./helpers/git-fixture.js";

const fx = createGitFixtures("cbi-git-digest");
afterAll(fx.dispose);

const digest = (dir: string): string => offHeadChurnDigest(dir, true);

describe("readGitChurn: the same log as the digest, with an explicit outcome", () => {
  it("reports a read that worked, even for a repository without commits, and one that could not", () => {
    const unborn = fx.repo("unborn");
    expect(readGitChurn(unborn)).toEqual({ counts: new Map<string, number>(), ok: true });
    expect(readGitChurn(fx.plain("outside")).ok).toBe(false);

    const rich = fx.richHistory("rich");
    const { counts, ok } = readGitChurn(rich);
    expect(ok).toBe(true);
    expect(counts.get(path.join("src", "a.ts"))).toBe(3);
  });
});

describe("off-HEAD digest: the same log, restricted to commits HEAD does not reach", () => {
  it("is the same whatever HEAD progress, tag, note, docs-only branch, ref alias or unstaged stash is added", () => {
    const dir = fx.richHistory("stable");
    const before = digest(dir);
    expect(before).toMatch(/^v1:[0-9a-f]{16}$/);

    fx.write(dir, "src/d.ts", "export const d = 1;\n");
    fx.commit(dir, "HEAD progress");
    expect(digest(dir)).toBe(before);

    fx.git(dir, ["tag", "-a", "release-2", "-m", "annotated"]);
    fx.git(dir, ["tag", "light-tag"]);
    fx.git(dir, ["notes", "add", "-m", "reviewed", "HEAD"]);
    fx.git(dir, ["update-ref", "refs/remotes/origin/main", "HEAD"]);
    fx.git(dir, ["update-ref", "refs/remotes/origin/alias", "HEAD~1"]);
    expect(digest(dir)).toBe(before);

    fx.git(dir, ["checkout", "-q", "-b", "docs-only"]);
    fx.write(dir, "README.md", "docs\n");
    fx.commit(dir, "docs");
    fx.git(dir, ["checkout", "-q", "main"]);
    expect(digest(dir)).toBe(before);

    fx.write(dir, "src/a.ts", "export const a = 99;\n");
    fx.git(dir, ["stash", "push", "-q"]);
    expect(fx.git(dir, ["stash", "list"]).trim()).not.toBe("");
    expect(digest(dir)).toBe(before);
  });

  it("changes for a TypeScript commit on another branch, and for a staged TypeScript change in a stash", () => {
    const dir = fx.richHistory("moves");
    const before = digest(dir);

    fx.git(dir, ["checkout", "-q", "-b", "more"]);
    fx.write(dir, "src/b.ts", "export const b = 42;\n");
    fx.commit(dir, "side ts");
    fx.git(dir, ["checkout", "-q", "main"]);
    const afterBranch = digest(dir);
    expect(afterBranch).not.toBe(before);

    fx.write(dir, "src/a.ts", "export const a = 77;\n");
    fx.git(dir, ["add", "src/a.ts"]);
    fx.git(dir, ["stash", "push", "-q"]);
    expect(digest(dir)).not.toBe(afterBranch);
  });

  it("only sees the analyzed root: a side commit in another package does not change it, one in this package does", () => {
    const dir = fx.repo("mono");
    fx.write(dir, "packages/a/src/x.ts", "export const x = 1;\n");
    fx.write(dir, "packages/b/src/y.ts", "export const y = 1;\n");
    fx.commit(dir, "base");
    const root = path.join(dir, "packages", "a");
    const before = digest(root);

    fx.git(dir, ["checkout", "-q", "-b", "other-package"]);
    fx.write(dir, "packages/b/src/y.ts", "export const y = 2;\n");
    fx.commit(dir, "package b");
    fx.git(dir, ["checkout", "-q", "main"]);
    expect(digest(root)).toBe(before);

    fx.git(dir, ["checkout", "-q", "-b", "this-package"]);
    fx.write(dir, "packages/a/src/x.ts", "export const x = 2;\n");
    fx.commit(dir, "package a");
    fx.git(dir, ["checkout", "-q", "main"]);
    expect(digest(root)).not.toBe(before);
  });

  it("does not see a ref that only un-hides a commit a merge already reaches (a documented limit)", () => {
    const dir = fx.richHistory("ours");
    fx.git(dir, ["checkout", "-q", "-b", "hidden"]);
    fx.write(dir, "src/b.ts", "export const b = 55;\n");
    fx.commit(dir, "side ts");
    fx.git(dir, ["checkout", "-q", "main"]);
    fx.git(dir, ["merge", "-q", "-s", "ours", "-m", "ours merge", "hidden"]);
    fx.git(dir, ["branch", "-D", "hidden"]);
    const hiddenGone = digest(dir);
    expect(fx.churnOf(dir)["src/b.ts"]).toBe(3);

    fx.git(dir, ["branch", "hidden-again", "HEAD^2"]);
    expect(fx.churnOf(dir)["src/b.ts"]).toBe(4);
    expect(digest(dir)).toBe(hiddenGone);
  });

  it("throws when git cannot read the history, and takes every commit as beyond a HEAD that does not exist yet", () => {
    expect(() => digest(fx.plain("not-a-repo"))).toThrow();
    const dir = fx.repo("unborn");
    fx.write(dir, "src/a.ts", "export const a = 1;\n");
    expect(offHeadChurnDigest(dir, false)).toMatch(/^v1:[0-9a-f]{16}$/);
  });
});
