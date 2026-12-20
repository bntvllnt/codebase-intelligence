import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { createHistoryHarness, must, ruleSettings, rulesConfig, setPath, TSCONFIG } from "./helpers/history.js";

const h = createHistoryHarness("cbi-hist-cmp");
beforeAll(h.setup, 120_000);
afterAll(h.cleanup);

const FILES = {
  "tsconfig.json": TSCONFIG,
  "src/a.ts": "export const a = 1;\n// one\n// two\n",
  "src/b.ts": "export const b = 2;\n// three\n",
};
const COMMENTS_ONLY = rulesConfig({ "no-comments": "warn" });
const ciFingerprints = z.object({ check: z.object({ findings: z.array(z.object({ fingerprint: z.string() })) }) });

async function latestComparison(dir: string): Promise<NonNullable<Awaited<ReturnType<typeof h.history>>["comparison"]>> {
  return must((await h.history(dir)).comparison, "comparison");
}

describe("comparability: ordinary progress stays comparable", () => {
  it("keeps every metric comparable across consecutive commits for new-only and --all runs", async () => {
    const dir = h.project(FILES, COMMENTS_ONLY);
    h.initGit(dir);
    h.write(dir, "src/c.ts", "export const c = 3;\n// four\n");
    h.commit(dir, "second");
    await h.ci(dir, ["--new-only", "--base", "HEAD~1"]);
    h.write(dir, "src/d.ts", "export const d = 4;\n");
    h.commit(dir, "third");
    await h.ci(dir, ["--new-only", "--base", "HEAD~1"]);
    const newOnly = await latestComparison(dir);
    for (const metric of Object.values(newOnly.metrics)) expect(metric).toEqual({ status: "comparable", reasons: [] });

    h.write(dir, "src/e.ts", "export const e = 5;\n");
    h.commit(dir, "fourth");
    await h.ci(dir, ["--all"]);
    h.write(dir, "src/f.ts", "export const f = 6;\n");
    h.commit(dir, "fifth");
    await h.ci(dir, ["--all"]);
    const all = await latestComparison(dir);
    for (const metric of Object.values(all.metrics)) expect(metric).toEqual({ status: "comparable", reasons: [] });
    expect(all.health.delta).not.toBeNull();
  }, 240_000);
});

describe("comparability: git shape", () => {
  it("makes health not comparable when a non-git run is followed by a git run, but keeps findings comparable", async () => {
    const dir = h.project(FILES, COMMENTS_ONLY);
    await h.ci(dir, ["--all"]);
    h.initGit(dir);
    await h.ci(dir, ["--all"]);
    const comparison = await latestComparison(dir);
    expect(comparison.metrics.health.status).toBe("not-comparable");
    expect(comparison.metrics.health.reasons).toContain("git shape changed (non-git -> full)");
    expect(comparison.metrics.findings.status).toBe("comparable");
    expect(comparison.health.delta).toBeNull();
    expect(must(comparison.findings, "findings").persisting.total).toBe(3);
  }, 180_000);

  it("makes health not comparable between a shallow clone and the same clone after unshallowing", async () => {
    const origin = h.project(FILES, COMMENTS_ONLY);
    h.initGit(origin);
    for (const name of ["one", "two"]) {
      h.write(origin, `src/${name}.ts`, `export const ${name} = 1;\n`);
      h.commit(origin, name);
    }
    const holder = h.project({});
    const clone = path.join(holder, "clone");
    h.git(holder, ["clone", "-q", "--depth", "1", `file://${origin}`, clone]);
    expect(h.git(clone, ["rev-parse", "--is-shallow-repository"]).trim()).toBe("true");

    await h.ci(clone, ["--all"]);
    h.git(clone, ["fetch", "-q", "--unshallow"]);
    await h.ci(clone, ["--all"]);

    const [first, second] = z.array(z.object({ basis: z.object({ git: z.string() }) })).parse(h.rawEntries(clone));
    expect(must(first).basis.git).toBe("shallow");
    expect(must(second).basis.git).toBe("full");
    const comparison = await latestComparison(clone);
    expect(comparison.metrics.health.status).toBe("not-comparable");
    expect(comparison.metrics.health.reasons).toContain("git shape changed (shallow -> full)");
    expect(comparison.metrics.findings.status).toBe("comparable");
  }, 240_000);
});

describe("comparability: git ref coverage (churn reads every ref)", () => {
  /** An origin with a second branch and a tag, cloned the narrow way: one branch, no tags. */
  function narrowClone(): string {
    const origin = h.project(FILES, COMMENTS_ONLY);
    h.initGit(origin);
    h.git(origin, ["branch", "feature-private-name"]);
    h.git(origin, ["tag", "release-private-tag"]);
    const holder = h.project({});
    const clone = path.join(holder, "clone");
    h.git(holder, ["clone", "-q", "--single-branch", "--no-tags", `file://${origin}`, clone]);
    return clone;
  }

  it("makes health not comparable when a fetch widens the visible refs, but keeps findings comparable", async () => {
    const clone = narrowClone();
    await h.ci(clone, ["--all"]);
    h.git(clone, ["fetch", "-q", "origin", "+refs/heads/*:refs/remotes/origin/*", "--tags"]);
    await h.ci(clone, ["--all"]);
    const comparison = await latestComparison(clone);
    expect(comparison.metrics.health.status).toBe("not-comparable");
    expect(comparison.metrics.health.reasons).toEqual(["git ref coverage changed (remote branches one, tags none -> remote branches many, tags some)"]);
    expect(comparison.health.delta).toBeNull();
    expect(comparison.metrics.findings.status).toBe("comparable");
    expect(comparison.verdicts.health.status).toBe("not-comparable");
    expect(must(comparison.findings, "findings").persisting.total).toBe(3);
  }, 240_000);

  it("keeps health comparable across ordinary commits, a new local branch and a push of the same refs", async () => {
    const clone = narrowClone();
    await h.ci(clone, ["--all"]);
    h.git(clone, ["checkout", "-q", "-b", "topic-private-name"]);
    h.write(clone, "src/c.ts", "export const c = 3;\n");
    h.commit(clone, "more work");
    await h.ci(clone, ["--all"]);
    const comparison = await latestComparison(clone);
    expect(comparison.metrics.health).toEqual({ status: "comparable", reasons: [] });
    expect(comparison.health.delta).not.toBeNull();
  }, 240_000);

  it("stores only bucketed counts of refs: no branch names, tag names or remote locations", async () => {
    const clone = narrowClone();
    h.git(clone, ["fetch", "-q", "origin", "+refs/heads/*:refs/remotes/origin/*", "--tags"]);
    await h.ci(clone, ["--all"]);
    const [entry] = z.array(z.object({ basis: z.object({ gitRefs: z.unknown() }) })).parse(h.rawEntries(clone));
    expect(must(entry).basis.gitRefs).toEqual({ remoteBranches: "many", tags: "some" });
    const text = fs.readFileSync(h.historyFile(clone), "utf-8");
    for (const secret of ["feature-private-name", "release-private-tag", "file://", "origin", path.dirname(clone)]) expect(text).not.toContain(secret);
  }, 180_000);

  it("reports health as unknown, not changed, when an entry could not read its refs", async () => {
    const clone = narrowClone();
    await h.ci(clone, ["--all"]);
    await h.ci(clone, ["--all"]);
    h.rewriteEntries(clone, (entries) => {
      setPath(entries[0], ["basis", "gitRefs"], null);
    });
    const comparison = await latestComparison(clone);
    expect(comparison.metrics.health.status).toBe("unknown");
    expect(comparison.metrics.health.reasons).toEqual(["previous entry could not read its git refs"]);
    expect(comparison.health.delta).toBeNull();
    expect(comparison.metrics.findings.status).toBe("comparable");
  }, 240_000);

  it("treats an entry from before ref coverage was recorded as unknown, never as a change", async () => {
    const clone = narrowClone();
    await h.ci(clone, ["--all"]);
    await h.ci(clone, ["--all"]);
    h.rewriteEntries(clone, (entries) => {
      setPath(entries[0], ["basis", "gitRefs"], undefined);
    });
    expect(JSON.stringify(h.rawEntries(clone)[0])).not.toContain("gitRefs");
    const comparison = await latestComparison(clone);
    expect(comparison.metrics.health.status).toBe("unknown");
    expect(comparison.metrics.health.reasons).toEqual(["previous entry could not read its git refs"]);
  }, 240_000);
});

describe("comparability: coverage", () => {
  const coverage = (files: Record<string, number[]>): string =>
    JSON.stringify(Object.fromEntries(Object.entries(files).map(([file, counts]) => [file, { s: Object.fromEntries(counts.map((count, index) => [String(index), count])) }])));

  it("separates static, measured and partial coverage for health while identical full-scope findings stay comparable", async () => {
    const dir = h.project(FILES, COMMENTS_ONLY);
    await h.ci(dir, ["--all"]);

    h.write(dir, "coverage/coverage-final.json", coverage({ "src/a.ts": [1, 1], "src/b.ts": [1, 0] }));
    await h.ci(dir, ["--all"]);
    const measured = await latestComparison(dir);
    expect(measured.metrics.health.status).toBe("not-comparable");
    expect(measured.metrics.health.reasons).toEqual(["coverage source changed (static-tests -> istanbul)", "coverage basis changed (static -> measured)"]);
    expect(measured.metrics.findings.status).toBe("comparable");
    expect(measured.health.delta).toBeNull();

    h.write(dir, "coverage/coverage-final.json", coverage({ "src/a.ts": [1, 1] }));
    await h.ci(dir, ["--all"]);
    const partial = await latestComparison(dir);
    expect(partial.metrics.health.reasons).toEqual(["coverage basis changed (measured -> partial)"]);

    h.write(dir, "coverage/coverage-final.json", coverage({ "src/a.ts": [1, 0] }));
    await h.ci(dir, ["--all"]);
    const sameBasis = await latestComparison(dir);
    expect(sameBasis.metrics.health.status).toBe("comparable");
    expect(sameBasis.health.delta).not.toBeNull();

    const entries = z.array(z.object({ health: z.object({ coverage: z.object({ source: z.string(), measured: z.number(), estimated: z.number(), total: z.number() }) }) })).parse(h.rawEntries(dir));
    expect(entries.map((entry) => entry.health.coverage)).toEqual([
      { source: "static-tests", measured: 0, estimated: 2, total: 2 },
      { source: "istanbul", measured: 2, estimated: 0, total: 2 },
      { source: "istanbul", measured: 1, estimated: 1, total: 2 },
      { source: "istanbul", measured: 1, estimated: 1, total: 2 },
    ]);
  }, 300_000);
});

describe("comparability: tool version, analysis mode and missing evidence", () => {
  it("makes health and findings not comparable when the recorded tool version or analysis mode differs", async () => {
    const dir = h.project(FILES, COMMENTS_ONLY);
    await h.ci(dir, ["--all"]);
    await h.ci(dir, ["--all"]);
    const [recorded] = z.array(z.object({ basis: z.object({ toolVersion: z.string() }) })).parse(h.rawEntries(dir));
    const toolVersion = must(recorded).basis.toolVersion;
    h.rewriteEntries(dir, (entries) => {
      setPath(entries[0], ["basis", "toolVersion"], "0.0.1-older");
    });
    const version = await latestComparison(dir);
    expect(version.metrics.health.reasons.join(" ")).toContain("tool version changed (0.0.1-older ->");
    expect(version.metrics.findings.status).toBe("not-comparable");
    expect(version.metrics.gates.status).toBe("comparable");

    h.rewriteEntries(dir, (entries) => {
      setPath(entries[0], ["basis", "toolVersion"], toolVersion);
      setPath(entries[0], ["basis", "analysisMode"], "ast-only");
    });
    const mode = await latestComparison(dir);
    expect(mode.metrics.health.reasons).toEqual(["analysis mode changed (ast-only -> full-program)"]);
    expect(mode.metrics.findings.status).toBe("not-comparable");
  }, 180_000);
});

describe("comparability: config, baseline and gate overrides", () => {
  it("makes findings not comparable, not health, when the effective rule config changes; equivalent spellings stay comparable", async () => {
    const dir = h.project(FILES, COMMENTS_ONLY);
    await h.ci(dir, ["--all"]);
    h.write(dir, "codebase-intelligence.json", JSON.stringify({ rules: { ...ruleSettings({}), "no-comments": 1 } }));
    await h.ci(dir, ["--all"]);
    expect((await latestComparison(dir)).metrics.findings.status).toBe("comparable");

    h.write(dir, "codebase-intelligence.json", JSON.stringify(rulesConfig({ "no-comments": "error" })));
    await h.ci(dir, ["--all"]);
    const changed = await latestComparison(dir);
    expect(changed.metrics.findings.status).toBe("not-comparable");
    expect(changed.metrics.findings.reasons).toHaveLength(1);
    expect(changed.metrics.findings.reasons[0]).toContain("rule config changed");
    expect(changed.metrics.health.status).toBe("comparable");
    expect(changed.metrics.gates.status).toBe("comparable");
    expect(changed.verdicts.check).toMatchObject({ previous: "warn", current: "fail", changed: true, status: "not-comparable" });
  }, 240_000);

  it("makes findings not comparable, not health, when a baseline is introduced", async () => {
    const dir = h.project(FILES, COMMENTS_ONLY);
    const first = await h.ci(dir, ["--all"]);
    const fingerprints = ciFingerprints.parse(JSON.parse(first.stdout)).check.findings.map((finding) => finding.fingerprint);
    h.write(dir, "baseline.json", JSON.stringify(fingerprints));
    await h.ci(dir, ["--all", "--baseline", "baseline.json"]);
    const comparison = await latestComparison(dir);
    expect(comparison.metrics.findings.status).toBe("not-comparable");
    expect(comparison.metrics.findings.reasons.join(" ")).toContain("baseline changed (null ->");
    expect(comparison.metrics.health.status).toBe("comparable");
    const [, second] = z.array(z.object({ basis: z.object({ baseline: z.object({ hash: z.string().nullable(), ignored: z.number() }) }) })).parse(h.rawEntries(dir));
    expect(must(second).basis.baseline.ignored).toBe(3);
    expect(must(second).basis.baseline.hash).toMatch(/^[0-9a-f]{16}$/);
    expect(fs.readFileSync(h.historyFile(dir), "utf-8")).not.toContain("baseline.json");
  }, 180_000);

  it("hashes the baseline content that ci applied, not the file name or the order of its entries", async () => {
    const dir = h.project(FILES, COMMENTS_ONLY);
    const first = await h.ci(dir, ["--all"]);
    const fingerprints = ciFingerprints.parse(JSON.parse(first.stdout)).check.findings.map((finding) => finding.fingerprint);
    h.write(dir, "baseline.json", JSON.stringify(fingerprints));
    h.write(dir, "renamed-baseline.json", JSON.stringify([...fingerprints].reverse()));
    h.write(dir, "smaller-baseline.json", JSON.stringify(fingerprints.slice(1)));

    await h.ci(dir, ["--all", "--baseline", "baseline.json"]);
    await h.ci(dir, ["--all", "--baseline", "renamed-baseline.json"]);
    const same = await latestComparison(dir);
    expect(same.metrics.findings.status).toBe("comparable");

    await h.ci(dir, ["--all", "--baseline", "smaller-baseline.json"]);
    const smaller = await latestComparison(dir);
    expect(smaller.metrics.findings.status).toBe("not-comparable");
    expect(smaller.metrics.findings.reasons.join(" ")).toContain("baseline changed");

    const hashes = z
      .array(z.object({ basis: z.object({ baseline: z.object({ hash: z.string().nullable() }) }) }))
      .parse(h.rawEntries(dir))
      .map((entry) => entry.basis.baseline.hash);
    expect(hashes).toHaveLength(4);
    expect(hashes[1]).toBe(hashes[2]);
    expect(hashes[3]).not.toBe(hashes[2]);
    const text = fs.readFileSync(h.historyFile(dir), "utf-8");
    for (const name of ["baseline.json", "renamed-baseline.json", "smaller-baseline.json"]) expect(text).not.toContain(name);
  }, 240_000);

  it("reports each changed gate override as a gate reason and leaves findings and health comparable", async () => {
    const dir = h.project(FILES, COMMENTS_ONLY);
    await h.ci(dir, ["--all"]);
    await h.ci(dir, ["--all", "--fail-on", "warn"]);
    const failOn = await latestComparison(dir);
    expect(failOn.metrics.gates).toEqual({ status: "not-comparable", reasons: ["fail-on changed (error -> warn)"] });
    expect(failOn.metrics.findings.status).toBe("comparable");
    expect(failOn.metrics.health.status).toBe("comparable");
    expect(failOn.verdicts.check).toMatchObject({ previous: "warn", current: "fail", changed: true, status: "not-comparable" });
    expect(failOn.verdicts.health.status).toBe("comparable");

    await h.ci(dir, ["--all", "--fail-on", "warn", "--max-new", "10"]);
    expect((await latestComparison(dir)).metrics.gates.reasons).toEqual(["max new changed (null -> 10)"]);

    await h.ci(dir, ["--all", "--fail-on", "warn", "--max-new", "10", "--min-score", "50"]);
    const minScore = await latestComparison(dir);
    expect(minScore.metrics.gates.reasons).toEqual(["min score changed (0 -> 50)"]);
    expect(minScore.verdicts.health.status).toBe("not-comparable");
    expect(minScore.verdicts.check.status).toBe("comparable");
    expect(minScore.verdicts.overall.status).toBe("not-comparable");

    await h.ci(dir, ["--all", "--fail-on", "warn", "--max-new", "10", "--min-score", "50"]);
    const same = await latestComparison(dir);
    expect(same.metrics.gates.status).toBe("comparable");

    const entries = z.array(z.object({ basis: z.object({ gates: z.object({ overrides: z.object({ minScore: z.number().nullable(), maxNew: z.number().nullable(), failOn: z.string().nullable() }) }) }) })).parse(h.rawEntries(dir));
    expect(entries.map((entry) => entry.basis.gates.overrides)).toEqual([
      { minScore: null, maxNew: null, failOn: null },
      { minScore: null, maxNew: null, failOn: "warn" },
      { minScore: null, maxNew: 10, failOn: "warn" },
      { minScore: 50, maxNew: 10, failOn: "warn" },
      { minScore: 50, maxNew: 10, failOn: "warn" },
    ]);
  }, 300_000);
});
