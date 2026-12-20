import { afterAll, describe, expect, it } from "vitest";
import path from "node:path";
import { createGitFixtures } from "./helpers/git-fixture.js";

const fx = createGitFixtures("cbi-git-churn");
afterAll(fx.dispose);

/**
 * These tests read churn through `parseCodebase`, the public entry point, and pin exact numbers. They are the
 * proof that moving the churn log into one shared definition changed no count: they pass unchanged on the
 * version before that move.
 */
describe("churn: what git log --all contributes per TypeScript file", () => {
  it("counts every commit on every ref once per file, merges contribute nothing of their own, and only TypeScript files count", () => {
    const dir = fx.richHistory("rich");
    expect(fx.churnOf(dir)).toEqual({ "src/a.ts": 3, "src/b.ts": 3, "src/c2.ts": 1, "src/view.tsx": 2 });
  });

  it("reads paths relative to the analyzed root and only what lies under it", () => {
    const dir = fx.repo("mono");
    fx.write(dir, "packages/a/src/x.ts", "export const x = 1;\n");
    fx.write(dir, "packages/b/src/y.ts", "export const y = 1;\n");
    fx.commit(dir, "base");
    fx.write(dir, "packages/a/src/x.ts", "export const x = 2;\n");
    fx.write(dir, "packages/b/src/y.ts", "export const y = 2;\n");
    fx.commit(dir, "both");
    fx.write(dir, "packages/b/src/y.ts", "export const y = 3;\n");
    fx.commit(dir, "only b");
    expect(fx.churnOf(path.join(dir, "packages", "a"))).toEqual({ "src/x.ts": 2 });
    expect(fx.churnOf(path.join(dir, "packages", "b"))).toEqual({ "src/y.ts": 3 });
  });

  it("gives zero churn outside a repository and for a repository without commits", () => {
    const outside = fx.plain("plain");
    fx.write(outside, "src/a.ts", "export const a = 1;\n");
    expect(fx.churnOf(outside)).toEqual({ "src/a.ts": 0 });

    const unborn = fx.repo("unborn");
    fx.write(unborn, "src/a.ts", "export const a = 1;\n");
    expect(fx.churnOf(unborn)).toEqual({ "src/a.ts": 0 });
  });

  it("counts commits that only a tag, a remote-tracking ref or a stash reaches, the way git log --all does", () => {
    const dir = fx.richHistory("other-refs");
    fx.git(dir, ["checkout", "-q", "--detach"]);
    fx.write(dir, "src/b.ts", "export const b = 10;\n");
    fx.commit(dir, "tagged only");
    fx.git(dir, ["tag", "only-on-tag"]);
    fx.write(dir, "src/b.ts", "export const b = 11;\n");
    fx.commit(dir, "remote only");
    fx.git(dir, ["update-ref", "refs/remotes/origin/elsewhere", "HEAD"]);
    fx.git(dir, ["checkout", "-q", "main"]);
    expect(fx.churnOf(dir)["src/b.ts"]).toBe(5);

    fx.write(dir, "src/a.ts", "export const a = 50;\n");
    fx.git(dir, ["add", "src/a.ts"]);
    fx.git(dir, ["stash", "push", "-q"]);
    expect(fx.churnOf(dir)["src/a.ts"]).toBe(4);
  });
});
