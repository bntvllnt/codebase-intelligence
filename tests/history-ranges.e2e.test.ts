import fs from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { createHistoryHarness, must, rulesConfig, setPath, TSCONFIG } from "./helpers/history.js";

const h = createHistoryHarness("cbi-hist-ranges");
beforeAll(h.setup, 120_000);
afterAll(h.cleanup);

/** Lines 2 and 4 carry a comment; lines 1 and 3 are code. The source never changes between the runs below. */
const FILES = {
  "tsconfig.json": TSCONFIG,
  "src/a.ts": "export const a = 1;\n// first\nexport const b = 2;\n// second\n",
};
const COMMENTS_ONLY = rulesConfig({ "no-comments": "warn" });
const FAIL_ON_WARN = ["--fail-on", "warn"];

/** A unified diff whose only hunk selects `count` lines starting at `line`; `noise` changes the patch text but not the ranges. */
function diff(line: number, count = 1, noise = "x"): string {
  return `diff --git a/src/a.ts b/src/a.ts\nindex 1111111..2222222 100644\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -${String(line)},${String(count)} +${String(line)},${String(count)} @@\n-${noise}\n+${noise}${noise}\n`;
}

/** Hunks given as [start, count] pairs, in one diff for one file. */
function hunks(...pairs: ReadonlyArray<readonly [number, number]>): string {
  const body = pairs.map(([line, count]) => `@@ -${String(line)},${String(count)} +${String(line)},${String(count)} @@\n-x\n+xx\n`).join("");
  return `diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n${body}`;
}

async function latest(dir: string): Promise<NonNullable<Awaited<ReturnType<typeof h.history>>["comparison"]>> {
  return must((await h.history(dir)).comparison, "comparison");
}

describe("line ranges: --diff-file", () => {
  it("does not call a finding fixed or new when only the selected lines change (the reported repro), in JSON and in text", async () => {
    const dir = h.project(FILES, COMMENTS_ONLY);
    h.write(dir, "line2.diff", diff(2));
    h.write(dir, "line3.diff", diff(3));
    h.write(dir, "line4.diff", diff(4));

    const first = await h.ci(dir, ["--all", "--diff-file", "line2.diff", ...FAIL_ON_WARN]);
    const second = await h.ci(dir, ["--all", "--diff-file", "line3.diff", ...FAIL_ON_WARN]);
    expect([first.status, second.status]).toEqual([1, 0]);

    const leaving = await latest(dir);
    expect(leaving.metrics.findings.status).toBe("not-comparable");
    expect(leaving.metrics.findings.reasons).toEqual(["evaluated line ranges differ in 1 file(s) with findings"]);
    expect(leaving.metrics.health.status).toBe("comparable");
    expect(leaving.verdicts.check.status).toBe("not-comparable");
    const gone = must(leaving.findings, "findings");
    expect(gone.outOfScope).toMatchObject({ total: 1, items: [{ ruleId: "no-comments", file: "src/a.ts", count: 1 }] });
    expect([gone.noLongerSeen.total, gone.added.total, gone.newlyInScope.total, gone.persisting.total]).toEqual([0, 0, 0, 0]);
    expect(await h.historyText(dir)).toContain("0 added, 0 persisting, 0 noLongerSeen, 1 outOfScope, 0 newlyInScope, 0 moved");

    const third = await h.ci(dir, ["--all", "--diff-file", "line4.diff", ...FAIL_ON_WARN]);
    expect(third.status).toBe(1);
    const entering = await latest(dir);
    expect(entering.metrics.findings.status).toBe("not-comparable");
    const came = must(entering.findings, "findings");
    expect(came.newlyInScope).toMatchObject({ total: 1, items: [{ ruleId: "no-comments", file: "src/a.ts", count: 1 }] });
    expect([came.added.total, came.noLongerSeen.total, came.outOfScope.total, came.persisting.total]).toEqual([0, 0, 0, 0]);
    expect(await h.historyText(dir)).toContain("0 added, 0 persisting, 0 noLongerSeen, 0 outOfScope, 1 newlyInScope, 0 moved");
  }, 300_000);

  it("keeps the same selected lines comparable, however the diff file is named or worded", async () => {
    const dir = h.project(FILES, COMMENTS_ONLY);
    h.write(dir, "first-name.diff", diff(2, 1, "alpha"));
    h.write(dir, "other/second-name.patch", diff(2, 1, "a much longer and different patch text"));
    await h.ci(dir, ["--all", "--diff-file", "first-name.diff", ...FAIL_ON_WARN]);
    await h.ci(dir, ["--all", "--diff-file", "other/second-name.patch", ...FAIL_ON_WARN]);
    const comparison = await latest(dir);
    expect(comparison.metrics.findings).toEqual({ status: "comparable", reasons: [] });
    expect(comparison.verdicts.check.status).toBe("comparable");
    const findings = must(comparison.findings, "findings");
    expect([findings.persisting.total, findings.added.total, findings.noLongerSeen.total, findings.outOfScope.total, findings.newlyInScope.total]).toEqual([1, 0, 0, 0, 0]);
    const hashes = z
      .array(z.object({ basis: z.object({ scope: z.object({ ranges: z.string().nullable() }) }) }))
      .parse(h.rawEntries(dir))
      .map((entry) => entry.basis.scope.ranges);
    expect(hashes[0]).toMatch(/^[0-9a-f]{16}$/);
    expect(hashes[1]).toBe(hashes[0]);
    expect(fs.readFileSync(h.historyFile(dir), "utf-8")).not.toContain("a much longer");
  }, 240_000);

  it("compares merged ranges: touching hunks equal one wider hunk, but a different set of lines differs", async () => {
    const dir = h.project(FILES, COMMENTS_ONLY);
    h.write(dir, "one.diff", hunks([2, 1]));
    h.write(dir, "touching.diff", hunks([1, 1], [2, 1]));
    h.write(dir, "wide.diff", hunks([1, 2]));
    await h.ci(dir, ["--all", "--diff-file", "one.diff", ...FAIL_ON_WARN]);
    await h.ci(dir, ["--all", "--diff-file", "touching.diff", ...FAIL_ON_WARN]);
    expect((await latest(dir)).metrics.findings.status).toBe("not-comparable");
    await h.ci(dir, ["--all", "--diff-file", "wide.diff", ...FAIL_ON_WARN]);
    const merged = await latest(dir);
    expect(merged.metrics.findings).toEqual({ status: "comparable", reasons: [] });
    expect(must(merged.findings, "findings").persisting.total).toBe(1);
  }, 300_000);

  it("records only the filter that was applied when --diff-file and --changed-since are both given", async () => {
    const dir = h.project(FILES, COMMENTS_ONLY);
    h.initGit(dir);
    h.write(dir, "line2.diff", diff(2));
    await h.ci(dir, ["--all", "--diff-file", "line2.diff", "--changed-since", "HEAD", ...FAIL_ON_WARN]);
    await h.ci(dir, ["--all", "--diff-file", "line2.diff", ...FAIL_ON_WARN]);
    const [first] = z
      .array(z.object({ basis: z.object({ scope: z.object({ changedSince: z.unknown(), diffFile: z.boolean(), fellBack: z.array(z.string()) }) }) }))
      .parse(h.rawEntries(dir));
    expect(must(first).basis.scope).toEqual({ changedSince: null, diffFile: true, fellBack: [] });
    const comparison = await latest(dir);
    expect(comparison.latest.scope).toBe("diff-file");
    expect(comparison.previous.scope).toBe("diff-file");
    expect(comparison.metrics.findings).toEqual({ status: "comparable", reasons: [] });
    expect(must(comparison.findings, "findings").persisting.total).toBe(1);
    expect(fs.readFileSync(h.historyFile(dir), "utf-8")).not.toContain("HEAD");
  }, 240_000);

  it("records a diff file that could not be read as a fallback to a full check, comparable with a plain --all run", async () => {
    const dir = h.project(FILES, COMMENTS_ONLY);
    const run = await h.ci(dir, ["--all", "--diff-file", "missing.diff", ...FAIL_ON_WARN]);
    expect(run.stderr).toContain("running full check");
    await h.ci(dir, ["--all", ...FAIL_ON_WARN]);
    const comparison = await latest(dir);
    expect(comparison.previous.scope).toBe("all (fell back: diff-file)");
    expect(comparison.metrics.findings).toEqual({ status: "comparable", reasons: [] });
    expect(must(comparison.findings, "findings").persisting.total).toBe(2);
    const [first] = z.array(z.object({ basis: z.object({ scope: z.object({ ranges: z.unknown(), fellBack: z.array(z.string()) }) }) })).parse(h.rawEntries(dir));
    const { scope } = must(first).basis;
    expect(scope.ranges).toBeNull();
    expect(scope.fellBack).toEqual(["diff-file"]);
  }, 240_000);

  it("reports line-range evidence an older entry lacks as unknown, never as a change", async () => {
    const dir = h.project(FILES, COMMENTS_ONLY);
    h.write(dir, "line2.diff", diff(2));
    await h.ci(dir, ["--all", "--diff-file", "line2.diff", ...FAIL_ON_WARN]);
    await h.ci(dir, ["--all", "--diff-file", "line2.diff", ...FAIL_ON_WARN]);
    h.rewriteEntries(dir, (entries) => {
      setPath(entries[0], ["scopeFiles", "ranges"], undefined);
      setPath(entries[0], ["basis", "scope", "ranges"], undefined);
    });
    const comparison = await latest(dir);
    expect(comparison.metrics.findings.status).toBe("unknown");
    expect(comparison.metrics.findings.reasons).toEqual(["previous entry has no line-range evidence"]);
    expect(comparison.verdicts.check.status).toBe("unknown");
    const findings = must(comparison.findings, "findings");
    expect([findings.added.total, findings.noLongerSeen.total]).toEqual([0, 0]);
  }, 240_000);
});

describe("line ranges: --changed-since", () => {
  /** c0 has no comments; c1 comments line 2; c2 comments line 4. Commit ids are returned oldest first. */
  function history(): { dir: string; c0: string; c1: string; c2: string } {
    const dir = h.project(
      { "tsconfig.json": TSCONFIG, "src/a.ts": "export const a = 1;\nexport const x = 0;\nexport const b = 2;\nexport const y = 0;\n" },
      COMMENTS_ONLY,
    );
    h.initGit(dir);
    const head = (): string => h.git(dir, ["rev-parse", "HEAD"]).trim();
    const c0 = head();
    h.write(dir, "src/a.ts", "export const a = 1;\n// first\nexport const b = 2;\nexport const y = 0;\n");
    h.commit(dir, "comment line 2");
    const c1 = head();
    h.write(dir, "src/a.ts", "export const a = 1;\n// first\nexport const b = 2;\n// second\n");
    h.commit(dir, "comment line 4");
    return { dir, c0, c1, c2: head() };
  }

  it("does not call a finding fixed or new when only the base commit changes the evaluated lines of an unchanged file", async () => {
    const { dir, c0, c1 } = history();
    const wide = await h.ci(dir, ["--all", "--changed-since", c0, ...FAIL_ON_WARN]);
    const narrow = await h.ci(dir, ["--all", "--changed-since", c1, ...FAIL_ON_WARN]);
    expect([wide.status, narrow.status]).toEqual([1, 1]);

    const leaving = await latest(dir);
    expect(leaving.metrics.findings.status).toBe("not-comparable");
    expect(leaving.metrics.findings.reasons.join(" ")).toContain("evaluated line ranges differ in 1 file(s) with findings");
    const gone = must(leaving.findings, "findings");
    expect(gone.outOfScope).toMatchObject({ total: 1, items: [{ file: "src/a.ts", count: 1 }] });
    expect([gone.noLongerSeen.total, gone.added.total, gone.newlyInScope.total, gone.persisting.total]).toEqual([0, 0, 0, 1]);

    await h.ci(dir, ["--all", "--changed-since", c0, ...FAIL_ON_WARN]);
    const entering = must((await latest(dir)).findings, "findings");
    expect(entering.newlyInScope).toMatchObject({ total: 1, items: [{ file: "src/a.ts", count: 1 }] });
    expect([entering.added.total, entering.noLongerSeen.total, entering.outOfScope.total, entering.persisting.total]).toEqual([0, 0, 0, 1]);
  }, 300_000);

  it("keeps the same base and the same lines comparable when HEAD moves, and reports ordinary new commits as persisting", async () => {
    const { dir, c0 } = history();
    await h.ci(dir, ["--all", "--changed-since", c0, ...FAIL_ON_WARN]);
    h.write(dir, "src/c.ts", "export const c = 3;\n");
    h.commit(dir, "unrelated file, no findings");
    await h.ci(dir, ["--all", "--changed-since", c0, ...FAIL_ON_WARN]);
    const comparison = await latest(dir);
    expect(comparison.metrics.findings).toEqual({ status: "comparable", reasons: [] });
    expect(comparison.metrics.health.status).toBe("comparable");
    const findings = must(comparison.findings, "findings");
    expect([findings.persisting.total, findings.added.total, findings.noLongerSeen.total, findings.outOfScope.total, findings.newlyInScope.total]).toEqual([2, 0, 0, 0, 0]);
  }, 240_000);

  it("records a changed-since ref that does not exist as a fallback, comparable with a plain --all run, and stores no ref name", async () => {
    const { dir } = history();
    const run = await h.ci(dir, ["--all", "--changed-since", "release/no-such-private-ref", ...FAIL_ON_WARN]);
    expect(run.stderr).toContain("running full check");
    await h.ci(dir, ["--all", ...FAIL_ON_WARN]);
    const comparison = await latest(dir);
    expect(comparison.previous.scope).toBe("all (fell back: changed-since)");
    expect(comparison.metrics.findings).toEqual({ status: "comparable", reasons: [] });
    expect(fs.readFileSync(h.historyFile(dir), "utf-8")).not.toContain("no-such-private-ref");
  }, 240_000);
});
