import { afterAll, describe, expect, it } from "vitest";
import { legacyRefId, normalizeRelativeSelector, refIdentity, refLabel, scopeRefId } from "../src/history/refs.js";
import { createGitFixtures } from "./helpers/git-fixture.js";

const fx = createGitFixtures("cbi-hist-refs");
afterAll(fx.dispose);

describe("normalizeRelativeSelector: one spelling per HEAD-relative selector", () => {
  it.each([
    ["HEAD", "HEAD"],
    ["@", "HEAD"],
    ["HEAD~0", "HEAD"],
    ["HEAD^0", "HEAD"],
    ["HEAD~", "HEAD~1"],
    ["HEAD^", "HEAD~1"],
    ["HEAD^1", "HEAD~1"],
    ["HEAD~1", "HEAD~1"],
    ["@~1", "HEAD~1"],
    ["HEAD~1^0", "HEAD~1"],
    ["HEAD~2", "HEAD~2"],
    ["HEAD^^", "HEAD~2"],
    ["HEAD~1~1", "HEAD~2"],
    ["HEAD^2", "HEAD^2"],
    ["HEAD~1^2", "HEAD~1^2"],
    ["HEAD^2~3", "HEAD^2~3"],
  ])("%s is %s", (selector, expected) => {
    expect(normalizeRelativeSelector(selector)).toBe(expected);
  });

  it.each(["main", "origin/main", "release/1.0", "v1.0.0", "HEAD~x", "HEAD..main", "HEAD@{1}", "refs/heads/main", "abc1234", "", "HEAD~1 "])(
    "%j is not a relative selector",
    (selector) => {
      expect(normalizeRelativeSelector(selector)).toBeNull();
    },
  );

  it("keeps HEAD^2 (the second parent) apart from HEAD~2 (the grandparent)", () => {
    expect(normalizeRelativeSelector("HEAD^2")).not.toBe(normalizeRelativeSelector("HEAD~2"));
  });
});

describe("scopeRefId: what a selector is kept as", () => {
  const neverAsked = (): string => {
    throw new Error("a selector that is not a named ref must not need the key");
  };

  it("keeps the default base, relative selectors and commit ids without the key, and a named ref only through it", () => {
    const dir = fx.repo("scope");
    fx.write(dir, "src/a.ts", "export const a = 1;\n");
    fx.commit(dir, "one");
    fx.write(dir, "src/a.ts", "export const a = 2;\n");
    fx.commit(dir, "two");
    const full = fx.git(dir, ["rev-parse", "HEAD~1"]).trim();

    expect(scopeRefId("origin/main", dir, neverAsked)).toEqual({ kind: "default" });
    expect(scopeRefId("HEAD^", dir, neverAsked)).toEqual({ kind: "relative", form: "HEAD~1" });
    const byFull = scopeRefId(full, dir, neverAsked);
    expect(byFull.kind).toBe("commit");
    expect(scopeRefId(full.slice(0, 8), dir, neverAsked)).toEqual(byFull);
    expect(scopeRefId(full.toUpperCase(), dir, neverAsked)).toEqual(byFull);

    const first = scopeRefId("release/private-name", dir, () => "a".repeat(64));
    const sameKey = scopeRefId("release/private-name", dir, () => "a".repeat(64));
    const otherKey = scopeRefId("release/private-name", dir, () => "b".repeat(64));
    expect(first.kind).toBe("ref");
    expect(sameKey).toEqual(first);
    expect(otherKey).not.toEqual(first);
    expect(JSON.stringify(first)).not.toContain("private-name");
  });

  it("compares the whole identity and shows only a short, name-free label", () => {
    const long = { kind: "commit", hash: "0123456789ab" } as const;
    const otherTail = { kind: "commit", hash: "01234567ffff" } as const;
    expect(refLabel(long)).toBe(refLabel(otherTail));
    expect(refIdentity(long)).not.toBe(refIdentity(otherTail));
    expect(refLabel({ kind: "relative", form: "HEAD~2" })).toBe("HEAD~2");
    expect(refLabel({ kind: "default" })).toBe("default");
    expect(refIdentity(null)).toBe("?");
  });

  it("hashes a plaintext selector written by an earlier version, telling a commit id from a name", () => {
    expect(legacyRefId("release/legacy").kind).toBe("ref");
    expect(legacyRefId("0123456789abcdef0123456789abcdef01234567").kind).toBe("sha");
    expect(JSON.stringify(legacyRefId("release/legacy"))).not.toContain("legacy");
  });
});
