import { createHash, createHmac } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { createHistoryHarness, must, rulesConfig, setPath, TSCONFIG } from "./helpers/history.js";

const h = createHistoryHarness("cbi-hist-snap");
beforeAll(h.setup, 120_000);
afterAll(h.cleanup);

const COMMENT_FILES = {
  "tsconfig.json": TSCONFIG,
  "src/a.ts": "export const a = 1;\n// one\n// two\n",
  "src/b.ts": "export const b = 2;\n// three\n",
};
const COMMENTS_ONLY = rulesConfig({ "no-comments": "warn" });
const ciJsonSchema = z.object({ verdict: z.string(), check: z.object({ findings: z.array(z.object({ fingerprint: z.string() })) }) });

/** The key a history file's ref hashes are made with. It sits beside the file and is never part of it. */
const keyFile = (dir: string): string => `${h.historyFile(dir)}.key`;
const keyOf = (dir: string): string => fs.readFileSync(keyFile(dir), "utf-8").trim();

/** The 12 hex a history file stores for a named ref: a keyed hash, so it cannot be guessed back to a name. */
function storedRefHash(dir: string, name: string): string {
  return createHmac("sha256", keyOf(dir)).update(name).digest("hex").slice(0, 12);
}

/** What a stored named ref looks like in a scope label: a kind and the first 8 hex of its keyed hash, never the name. */
function refLabel(dir: string, name: string): string {
  return `ref:${storedRefHash(dir, name).slice(0, 8)}`;
}

/** The 12 hex a history file stores for a commit id given as the selector: an unkeyed hash of the full id. */
function storedCommitHash(sha: string): string {
  return createHash("sha256").update(sha).digest("hex").slice(0, 12);
}

/** The label of a plaintext ref name an earlier version wrote: there is no key for it, so it reads back as a plain hash. */
function legacyRefLabel(name: string): string {
  return `ref:${createHash("sha256").update(name).digest("hex").slice(0, 8)}`;
}

const storedRef = z
  .union([z.object({ kind: z.literal("default") }), z.object({ kind: z.literal("relative"), form: z.string() }), z.object({ kind: z.string(), hash: z.string() })])
  .nullable();
const storedScopes = z.array(z.object({ basis: z.object({ scope: z.object({ base: storedRef, changedSince: storedRef }) }) }));

describe("history snapshots v2: the reported repro", () => {
  it("separates added from noLongerSeen when one dependency replaces another, and names every verdict", async () => {
    const dir = h.project(
      {
        "main.ts": 'console.log("hello");\n',
        "package.json": JSON.stringify({ name: "repro", version: "1.0.0", dependencies: { "former-dep": "1.0.0" } }),
      },
      { rules: { "no-unused-deps": "warn" } },
    );
    const flags = ["--all", "--min-score", "100"];
    expect((await h.ci(dir, flags)).status).toBe(1);
    h.write(dir, "package.json", JSON.stringify({ name: "repro", version: "1.0.0", dependencies: { "new-dep": "1.0.0" } }));
    expect((await h.ci(dir, flags)).status).toBe(1);

    const result = await h.history(dir);
    expect(result.entries).toHaveLength(2);
    expect(result.trend).toEqual({ previous: 1, current: 1, delta: 0 });
    expect(result.summary).toContain("2 run(s)");
    expect(result.path).toBe(h.historyFile(dir));

    const comparison = must(result.comparison, "comparison");
    const findings = must(comparison.findings, "findings");
    expect(findings.added.total).toBe(1);
    expect(findings.noLongerSeen.total).toBe(1);
    expect(findings.persisting.total).toBe(0);
    expect(findings.outOfScope.total).toBe(0);
    expect(findings.added.items).toEqual([{ ruleId: "no-unused-deps", file: "package.json", count: 1 }]);
    expect(comparison.observations.newlySeenFingerprints.total).toBe(1);
    expect(comparison.observations.noLongerSeenFingerprints.total).toBe(1);
    expect(comparison.metrics.findings.status).toBe("comparable");
    expect(comparison.verdicts.overall).toMatchObject({ previous: "fail", current: "fail", changed: false });
    expect(comparison.verdicts.health).toMatchObject({ previous: "fail", current: "fail", changed: false });
    expect(comparison.verdicts.check).toMatchObject({ previous: "warn", current: "warn", changed: false });
    expect(comparison.health.delta).toBe(0);
    expect(JSON.stringify(result)).not.toContain("resolved");

    const [entry] = z.array(z.record(z.string(), z.unknown())).parse(h.rawEntries(dir));
    expect(entry).toMatchObject({
      schema: 2,
      verdict: "warn",
      overallVerdict: "fail",
      healthVerdict: "fail",
      checkVerdict: "warn",
      health: { minScore: 100, coverage: { source: "static-tests", measured: 0, estimated: 1, total: 1 } },
    });
    const health = z.object({ score: z.number(), scoreGap: z.number() }).parse(entry.health);
    expect(health.score).toBeCloseTo(76.87, 1);
    expect(health.scoreGap).toBeGreaterThan(23);
  }, 120_000);

  it("prints a short text comparison", async () => {
    const dir = h.project({ "main.ts": 'console.log("hello");\n', "package.json": JSON.stringify({ dependencies: { "former-dep": "1.0.0" } }) }, { rules: { "no-unused-deps": "warn" } });
    await h.ci(dir, ["--all"]);
    h.write(dir, "package.json", JSON.stringify({ dependencies: { "new-dep": "1.0.0" } }));
    await h.ci(dir, ["--all"]);
    const text = await h.historyText(dir);
    expect(text).toContain("findings [comparable]: 1 added, 0 persisting, 1 noLongerSeen, 0 outOfScope, 0 newlyInScope");
    expect(text).toContain("newlySeenFingerprints");
    expect(text.split("\n").length).toBeLessThan(20);
  }, 120_000);
});

describe("history snapshots v2: first run and legacy entries", () => {
  it("has nothing to compare after the first run", async () => {
    const dir = h.project(COMMENT_FILES, COMMENTS_ONLY);
    await h.ci(dir, ["--all"]);
    const result = await h.history(dir);
    expect(result.entries).toHaveLength(1);
    expect(result.comparison).toBeNull();
    expect(await h.historyText(dir)).toContain("first recorded run");
  }, 120_000);

  it("keeps a legacy entry untouched and reports missing evidence as unknown, never as a change", async () => {
    const dir = h.project(COMMENT_FILES, COMMENTS_ONLY);
    const legacy = {
      timestamp: "2026-01-01T00:00:00.000Z",
      verdict: "warn",
      summary: { error: 0, warn: 3, suppressed: 0, staleSuppressions: 0, rules: { "no-comments": 3 } },
      fingerprints: ["aaaaaaaaaaaa", "bbbbbbbbbbbb", "cccccccccccc"],
    };
    fs.mkdirSync(path.dirname(h.historyFile(dir)), { recursive: true });
    fs.writeFileSync(h.historyFile(dir), `${JSON.stringify([legacy], null, 2)}\n`);
    await h.ci(dir, ["--all"]);

    const raw = h.rawEntries(dir);
    expect(raw).toHaveLength(2);
    expect(raw[0]).toEqual(legacy);
    expect(raw[1]).toMatchObject({ schema: 2 });

    const comparison = must((await h.history(dir)).comparison, "comparison");
    expect(comparison.previous.schema).toBe(1);
    expect(comparison.latest.schema).toBe(2);
    for (const metric of Object.values(comparison.metrics)) {
      expect(metric.status).toBe("unknown");
      expect(metric.reasons.join(" ")).toContain("predates schema 2");
    }
    expect(comparison.findings).toBeNull();
    expect(comparison.health.delta).toBeNull();
    expect(comparison.health.previous).toBeNull();
    expect(comparison.verdicts.overall).toMatchObject({ previous: null, changed: null, status: "unknown" });
    expect(comparison.verdicts.health.changed).toBeNull();
    expect(comparison.verdicts.check).toMatchObject({ previous: "warn", current: "warn", changed: false, status: "unknown" });
    expect(comparison.observations.noLongerSeenFingerprints.total).toBe(3);
    expect(await h.historyText(dir)).toContain("unknown");
  }, 120_000);

  it("degrades a schema 2 entry that fails validation to a legacy entry instead of crashing", async () => {
    const dir = h.project(COMMENT_FILES, COMMENTS_ONLY);
    await h.ci(dir, ["--all"]);
    await h.ci(dir, ["--all"]);
    h.rewriteEntries(dir, (entries) => {
      const first = z.record(z.string(), z.unknown()).parse(entries[0]);
      entries[0] = Object.fromEntries(Object.entries(first).filter(([key]) => key !== "basis"));
    });
    const result = await h.history(dir);
    const comparison = must(result.comparison, "comparison");
    expect(comparison.previous.schema).toBe(1);
    expect(comparison.metrics.findings.status).toBe("unknown");
  }, 120_000);
});

describe("history snapshots v2: finding identity", () => {
  it("keeps a finding persisting when a blank line moves it, and reports fingerprints only as observations", async () => {
    const dir = h.project(COMMENT_FILES, COMMENTS_ONLY);
    await h.ci(dir, ["--all"]);
    const before = h.rawEntries(dir);
    h.write(dir, "src/a.ts", "\nexport const a = 1;\n// one\n// two\n");
    await h.ci(dir, ["--all"]);

    const result = await h.history(dir);
    const comparison = must(result.comparison, "comparison");
    const findings = must(comparison.findings, "findings");
    expect(findings.persisting.total).toBe(3);
    expect(findings.added.total).toBe(0);
    expect(findings.noLongerSeen.total).toBe(0);
    expect(findings.outOfScope.total).toBe(0);
    expect(comparison.observations.newlySeenFingerprints.total).toBeGreaterThan(0);
    expect(comparison.observations.noLongerSeenFingerprints.total).toBeGreaterThan(0);
    expect(before).toHaveLength(1);
    expect(result.trend.delta).toBe(0);
  }, 120_000);

  it("counts duplicate findings with multiplicity", async () => {
    const dir = h.project(COMMENT_FILES, COMMENTS_ONLY);
    await h.ci(dir, ["--all"]);
    h.write(dir, "src/a.ts", "export const a = 1;\n// one\n");
    await h.ci(dir, ["--all"]);
    const fewer = must(must((await h.history(dir)).comparison, "comparison").findings, "findings");
    expect(fewer.noLongerSeen).toMatchObject({ total: 1, items: [{ ruleId: "no-comments", file: "src/a.ts", count: 1 }] });
    expect(fewer.persisting.total).toBe(2);
    expect(fewer.added.total).toBe(0);

    h.write(dir, "src/b.ts", "export const b = 2;\n// three\n// four\n// five\n");
    await h.ci(dir, ["--all"]);
    const more = must(must((await h.history(dir)).comparison, "comparison").findings, "findings");
    expect(more.added).toMatchObject({ total: 2, items: [{ ruleId: "no-comments", file: "src/b.ts", count: 2 }] });
    expect(more.persisting.total).toBe(2);
    expect(more.noLongerSeen.total).toBe(0);
  }, 180_000);

  it("keeps full totals when the displayed lists are capped", async () => {
    const files: Record<string, string> = { "tsconfig.json": TSCONFIG };
    for (let i = 0; i < 30; i++) files[`src/f${String(i)}.ts`] = `export const v${String(i)} = ${String(i)};\n`;
    const dir = h.project(files, COMMENTS_ONLY);
    await h.ci(dir, ["--all"]);
    for (let i = 0; i < 30; i++) h.write(dir, `src/f${String(i)}.ts`, `export const v${String(i)} = ${String(i)};\n// note\n`);
    await h.ci(dir, ["--all"]);
    const comparison = must((await h.history(dir)).comparison, "comparison");
    const findings = must(comparison.findings, "findings");
    expect(findings.added.total).toBe(30);
    expect(findings.added.items).toHaveLength(20);
    expect(findings.added.truncated).toBe(true);
    expect(comparison.observations.newlySeenFingerprints).toMatchObject({ total: 30, truncated: true });
    expect(comparison.observations.newlySeenFingerprints.items).toHaveLength(20);
    expect(await h.historyText(dir)).toContain("list capped");
  }, 180_000);

  it("stores hashes and counts only: no finding messages, source text or config contents", async () => {
    const dir = h.project(
      {
        "tsconfig.json": TSCONFIG,
        "src/main.ts": 'import { used } from "./lib.js";\nconsole.log(used, "SENTINEL_SOURCE_TEXT");\n// SENTINEL_COMMENT_TEXT\n',
        "src/lib.ts": "export const used = 1;\nexport const SentinelUnusedExportName = 2;\n",
      },
      { ...rulesConfig({ "no-comments": "warn", "no-dead-exports": "warn" }), ignore: { dependencies: ["sentinel-config-value"] }, exclude: ["sentinel-exclude-glob/**"] },
    );
    await h.ci(dir, ["--all"]);
    const text = fs.readFileSync(h.historyFile(dir), "utf-8");
    for (const secret of ["SENTINEL_SOURCE_TEXT", "SENTINEL_COMMENT_TEXT", "SentinelUnusedExportName", "sentinel-config-value", "sentinel-exclude-glob", "Unused export", "Comments are not allowed"]) {
      expect(text).not.toContain(secret);
    }
    const [entry] = z.array(z.object({ identities: z.array(z.object({ ruleId: z.string(), file: z.string(), messageHash: z.string(), count: z.number() })) })).parse(h.rawEntries(dir));
    const expectedHash = createHash("sha256").update("Unused export: SentinelUnusedExportName").digest("hex").slice(0, 16);
    expect(must(entry, "entry").identities).toContainEqual(expect.objectContaining({ ruleId: "no-dead-exports", file: "src/lib.ts", messageHash: expectedHash, count: 1 }));
    expect(text).toContain("no-comments");
  }, 120_000);
});

describe("history snapshots v2: scope", () => {
  const scopeFiles = (): Record<string, string> => ({ ...COMMENT_FILES });

  it("reports findings of files outside the new-only scope as outOfScope, not as resolved, and marks only the findings scope not comparable", async () => {
    const dir = h.project(scopeFiles(), COMMENTS_ONLY);
    h.initGit(dir);
    await h.ci(dir, ["--all"]);
    await h.ci(dir, ["--new-only", "--base", "HEAD"]);
    const comparison = must((await h.history(dir)).comparison, "comparison");
    const findings = must(comparison.findings, "findings");
    const label = "new-only(HEAD)";
    expect(findings.outOfScope.total).toBe(3);
    expect(findings.noLongerSeen.total).toBe(0);
    expect(findings.persisting.total).toBe(0);
    expect(comparison.latest.scope).toBe(label);
    expect(comparison.previous.scope).toBe("all");
    expect(comparison.metrics.findings.status).toBe("not-comparable");
    expect(comparison.metrics.findings.reasons.join(" ")).toContain(`scope changed (all -> ${label})`);
    expect(comparison.metrics.health.status).toBe("comparable");
    expect(comparison.metrics.gates.status).toBe("not-comparable");
    expect(comparison.metrics.gates.reasons.join(" ")).toContain(`scope changed (all -> ${label})`);
    expect(comparison.health.delta).toBe(0);
    expect(comparison.verdicts.check.status).toBe("not-comparable");
    expect(await h.historyText(dir)).toContain("(delta 0)");
  }, 180_000);

  it("keeps health comparable with delta 0 when only the scope changes: all, then --production, then new-only", async () => {
    const dir = h.project({ ...scopeFiles(), "tests/x.ts": "export const x = 1;\n// in tests\n" }, COMMENTS_ONLY);
    h.initGit(dir);
    await h.ci(dir, ["--all", "--force"]);
    await h.ci(dir, ["--all", "--production"]);
    const production = must((await h.history(dir)).comparison, "comparison");
    expect(production.metrics.health).toEqual({ status: "comparable", reasons: [] });
    expect(production.health.delta).toBe(0);
    expect(production.metrics.findings.status).toBe("not-comparable");
    await h.ci(dir, ["--new-only", "--base", "HEAD"]);
    const newOnly = must((await h.history(dir)).comparison, "comparison");
    expect(newOnly.metrics.health).toEqual({ status: "comparable", reasons: [] });
    expect(newOnly.health.delta).toBe(0);
  }, 240_000);

  it("separates fixed from out-of-scope inside one comparable new-only scope, without SHA-pinning the base", async () => {
    const dir = h.project(scopeFiles(), COMMENTS_ONLY);
    h.initGit(dir);
    h.write(dir, "src/a.ts", "export const a = 1;\nexport const a2 = 1;\n// one\n// two\n");
    h.write(dir, "src/b.ts", "export const b = 2;\nexport const b2 = 2;\n// three\n");
    h.commit(dir, "touch both");
    await h.ci(dir, ["--new-only", "--base", "HEAD~1"]);
    h.write(dir, "src/a.ts", "export const a = 1;\nexport const a2 = 1;\n// one\n");
    h.commit(dir, "fix one comment in a only");
    await h.ci(dir, ["--new-only", "--base", "HEAD~1"]);

    const comparison = must((await h.history(dir)).comparison, "comparison");
    const findings = must(comparison.findings, "findings");
    expect(comparison.metrics.findings.status).toBe("comparable");
    expect(findings.noLongerSeen).toMatchObject({ total: 1, items: [{ file: "src/a.ts", count: 1 }] });
    expect(findings.persisting.total).toBe(1);
    expect(findings.outOfScope).toMatchObject({ total: 1, items: [{ file: "src/b.ts", count: 1 }] });
    expect(findings.added.total).toBe(0);
  }, 180_000);

  it("does not call an old finding added when its file only entered the new-only scope, but still counts a new file", async () => {
    const dir = h.project(scopeFiles(), COMMENTS_ONLY);
    h.initGit(dir);
    h.write(dir, "src/a.ts", "export const a = 1;\nexport const a2 = 1;\n// one\n// two\n");
    h.commit(dir, "touch a only");
    await h.ci(dir, ["--new-only", "--base", "HEAD~1"]);
    h.write(dir, "src/b.ts", "export const b = 2;\nexport const b2 = 2;\n// three\n");
    h.write(dir, "src/c.ts", "export const c = 3;\n// four\n");
    h.commit(dir, "touch b, create c");
    await h.ci(dir, ["--new-only", "--base", "HEAD~1"]);

    const comparison = must((await h.history(dir)).comparison, "comparison");
    const findings = must(comparison.findings, "findings");
    expect(comparison.metrics.findings.status).toBe("comparable");
    expect(findings.added).toMatchObject({ total: 1, items: [{ file: "src/c.ts", count: 1 }] });
    expect(findings.newlyInScope).toMatchObject({ total: 1, items: [{ file: "src/b.ts", count: 1 }] });
    expect(findings.outOfScope).toMatchObject({ total: 2, items: [{ file: "src/a.ts", count: 2 }] });
    expect(findings.noLongerSeen.total).toBe(0);
    expect(findings.persisting.total).toBe(0);
    expect(await h.historyText(dir)).toContain("1 added, 0 persisting, 0 noLongerSeen, 2 outOfScope, 1 newlyInScope");
  }, 180_000);

  it("does not call a finding fixed when its file was deleted", async () => {
    const dir = h.project(scopeFiles(), COMMENTS_ONLY);
    await h.ci(dir, ["--all"]);
    fs.rmSync(path.join(dir, "src/b.ts"));
    await h.ci(dir, ["--all"]);
    const findings = must(must((await h.history(dir)).comparison, "comparison").findings, "findings");
    expect(findings.outOfScope).toMatchObject({ total: 1, items: [{ file: "src/b.ts", count: 1 }] });
    expect(findings.noLongerSeen.total).toBe(0);
    expect(findings.persisting.total).toBe(2);
  }, 120_000);

  it("records a new-only run that fell back to a full check, and compares it as a full-scope run", async () => {
    const dir = h.project(scopeFiles(), COMMENTS_ONLY);
    h.initGit(dir);
    const fellBack = await h.ci(dir, ["--new-only", "--base", "no-such-ref"]);
    expect(fellBack.stderr).toContain("running full check");
    await h.ci(dir, ["--all"]);
    const result = await h.history(dir);
    const comparison = must(result.comparison, "comparison");
    expect(comparison.previous.scope).toBe("all (fell back: new-only)");
    expect(comparison.latest.scope).toBe("all");
    expect(comparison.metrics.findings.status).toBe("comparable");
    expect(comparison.metrics.health.status).toBe("comparable");
    expect(must(comparison.findings, "findings").persisting.total).toBe(3);
    const [first] = z.array(z.object({ basis: z.object({ scope: z.object({ gate: z.string(), base: z.object({ kind: z.string(), hash: z.string() }).nullable(), fellBack: z.array(z.string()) }) }) })).parse(h.rawEntries(dir));
    expect(must(first, "entry").basis.scope).toMatchObject({ gate: "new-only", base: { kind: "ref" }, fellBack: ["new-only"] });
    expect(must(first, "entry").basis.scope.base?.hash).toHaveLength(12);
    expect(fs.readFileSync(h.historyFile(dir), "utf-8")).not.toContain("no-such-ref");
  }, 180_000);

  it("stores a named ref as a keyed hash and a commit id as an unkeyed hash of the full id, and never writes a name or an id to history", async () => {
    const dir = h.project(scopeFiles(), COMMENTS_ONLY);
    h.initGit(dir);
    h.write(dir, "src/a.ts", "export const a = 1;\n// one\n// two\n// three\n");
    h.commit(dir, "second");
    const sha = h.git(dir, ["rev-parse", "HEAD~1"]).trim();
    h.git(dir, ["branch", "release/secret-branch-name", sha]);
    await h.ci(dir, ["--new-only", "--base", "release/secret-branch-name"]);
    await h.ci(dir, ["--new-only", "--base", sha]);
    const text = fs.readFileSync(h.historyFile(dir), "utf-8");
    expect(text).not.toContain("secret-branch-name");
    expect(text).not.toContain(sha);
    expect(text).not.toContain(sha.slice(0, 9));
    const [first, second] = storedScopes.parse(h.rawEntries(dir)).map((entry) => entry.basis.scope.base);
    expect(first).toEqual({ kind: "ref", hash: storedRefHash(dir, "release/secret-branch-name") });
    expect(must(first, "base")).not.toEqual({ kind: "ref", hash: createHash("sha256").update("release/secret-branch-name").digest("hex").slice(0, 12) });
    expect(second).toEqual({ kind: "commit", hash: storedCommitHash(sha) });
    const comparison = must((await h.history(dir)).comparison, "comparison");
    expect(comparison.previous.scope).toBe(`new-only(${refLabel(dir, "release/secret-branch-name")})`);
    expect(comparison.latest.scope).toBe(`new-only(commit:${storedCommitHash(sha).slice(0, 8)})`);
    expect(comparison.metrics.findings.status).toBe("not-comparable");
    expect(JSON.stringify(comparison)).not.toContain("secret-branch-name");

    await h.ci(dir, ["--new-only", "--base", sha.slice(0, 9)]);
    expect(storedScopes.parse(h.rawEntries(dir)).map((entry) => entry.basis.scope.base).at(-1)).toEqual(second);
    expect(must((await h.history(dir)).comparison, "comparison").metrics.findings.status).toBe("comparable");
  }, 300_000);

  it("creates the key only when a named ref is recorded, keeps it private, and names the cause when a lost or damaged key changes a named scope", async () => {
    const dir = h.project(scopeFiles(), COMMENTS_ONLY);
    h.initGit(dir);
    const sha = h.git(dir, ["rev-parse", "HEAD"]).trim();
    await h.ci(dir, ["--all"]);
    await h.ci(dir, ["--new-only", "--base", "HEAD"]);
    await h.ci(dir, ["--new-only", "--base", "HEAD~0"]);
    await h.ci(dir, ["--new-only", "--base", sha]);
    expect(fs.existsSync(keyFile(dir))).toBe(false);

    h.git(dir, ["branch", "named-private-ref"]);
    const created = await h.ci(dir, ["--new-only", "--base", "named-private-ref"]);
    expect(keyOf(dir)).toMatch(/^[0-9a-f]{64}$/);
    expect(fs.statSync(keyFile(dir)).mode % 0o1000).toBe(0o600);
    expect(fs.readFileSync(h.historyFile(dir), "utf-8")).not.toContain(keyOf(dir));
    expect(fs.readdirSync(path.dirname(h.historyFile(dir))).filter((name) => name.includes("history.json") && name.endsWith(".tmp"))).toEqual([]);
    expect(created.stderr).not.toContain("history.json.key");

    const again = await h.ci(dir, ["--new-only", "--base", "named-private-ref"]);
    expect(again.stderr).not.toContain("history.json.key");
    expect(must((await h.history(dir)).comparison, "comparison").metrics.findings.status).toBe("comparable");

    fs.rmSync(keyFile(dir));
    const lost = await h.ci(dir, ["--new-only", "--base", "named-private-ref"]);
    expect(lost.stderr).toContain("history.json.key was missing, so a new one was created");
    expect(lost.stderr).toContain("Keep history.json.key together with history.json");
    expect(lost.stderr).not.toContain("named-private-ref");
    const lostComparison = must((await h.history(dir)).comparison, "comparison");
    expect(lostComparison.metrics.findings.status).toBe("not-comparable");
    expect(lostComparison.metrics.findings.reasons.join(" ")).toContain("scope changed");
    expect(lostComparison.metrics.health.status).toBe("comparable");

    fs.writeFileSync(keyFile(dir), "not a key\n");
    const damaged = await h.ci(dir, ["--new-only", "--base", "named-private-ref"]);
    expect(damaged.stderr).toContain("history.json.key did not hold a valid key, so a new one replaced it");
    expect(keyOf(dir)).toMatch(/^[0-9a-f]{64}$/);
    expect(must((await h.history(dir)).comparison, "comparison").metrics.findings.status).toBe("not-comparable");

    const settled = await h.ci(dir, ["--new-only", "--base", "named-private-ref"]);
    expect(settled.stderr).not.toContain("history.json.key");
    expect(must((await h.history(dir)).comparison, "comparison").metrics.findings.status).toBe("comparable");
  }, 420_000);

  it("keeps the default base and HEAD~N comparable as HEAD moves when history.json is restored without any key, and detects a base switch", async () => {
    const origin = h.project(scopeFiles(), COMMENTS_ONLY);
    h.initGit(origin);
    const clone = path.join(h.project({}), "clone");
    h.git(path.dirname(clone), ["clone", "-q", `file://${origin}`, clone]);

    await h.ci(clone, ["--new-only"]);
    h.write(clone, "src/c.ts", "export const c = 3;\n// four\n");
    h.commit(clone, "ordinary progress");
    const restored = await h.ci(clone, ["--new-only"]);
    expect(restored.stderr).not.toContain("history.json.key");
    expect(fs.existsSync(keyFile(clone))).toBe(false);
    const defaultBase = must((await h.history(clone)).comparison, "comparison");
    expect(defaultBase.metrics.findings.status).toBe("comparable");
    expect(defaultBase.metrics.gates.status).toBe("comparable");
    expect(defaultBase.latest.scope).toBe("new-only(default)");
    const [firstScope] = storedScopes.parse(h.rawEntries(clone)).map((entry) => entry.basis.scope.base);
    expect(firstScope).toEqual({ kind: "default" });

    await h.ci(clone, ["--new-only", "--base", "HEAD~1"]);
    const switched = must((await h.history(clone)).comparison, "comparison");
    expect(switched.metrics.findings.status).toBe("not-comparable");
    expect(switched.metrics.findings.reasons.join(" ")).toContain("scope changed (new-only(default) -> new-only(HEAD~1))");
    expect(switched.metrics.gates.status).toBe("not-comparable");
    expect(switched.metrics.health.status).toBe("comparable");
    expect(fs.existsSync(keyFile(clone))).toBe(false);
  }, 420_000);

  it("keeps a relative --base the same scope as HEAD moves, tells HEAD~1 from HEAD~2, and treats HEAD^, HEAD~ and @~1 as HEAD~1", async () => {
    const dir = h.project(scopeFiles(), COMMENTS_ONLY);
    h.initGit(dir);
    h.write(dir, "src/a.ts", "export const a = 1;\n// one\n// two\n// second\n");
    h.commit(dir, "second");
    await h.ci(dir, ["--new-only", "--base", "HEAD~1"]);
    const firstBase = h.git(dir, ["rev-parse", "HEAD~1"]).trim();
    h.write(dir, "src/a.ts", "export const a = 1;\n// one\n// two\n// second\n// third\n");
    h.commit(dir, "third");
    await h.ci(dir, ["--new-only", "--base", "HEAD~1"]);
    const moved = must((await h.history(dir)).comparison, "comparison");
    expect(moved.previous.scope).toBe("new-only(HEAD~1)");
    expect(moved.latest.scope).toBe("new-only(HEAD~1)");
    expect(moved.metrics.findings).toEqual({ status: "comparable", reasons: [] });
    expect(moved.metrics.gates).toEqual({ status: "comparable", reasons: [] });
    expect(h.git(dir, ["rev-parse", "HEAD~2"]).trim()).toBe(firstBase);

    await h.ci(dir, ["--new-only", "--base", "HEAD~2"]);
    const different = must((await h.history(dir)).comparison, "comparison");
    expect(different.metrics.findings.status).toBe("not-comparable");
    expect(different.metrics.findings.reasons.join(" ")).toContain("scope changed (new-only(HEAD~1) -> new-only(HEAD~2))");
    expect(different.metrics.gates.status).toBe("not-comparable");
    expect(different.metrics.health.status).toBe("comparable");

    await h.ci(dir, ["--new-only", "--base", "HEAD~1"]);
    for (const spelling of ["HEAD^", "HEAD~", "@~1", "HEAD^1", "HEAD~1^0"]) {
      await h.ci(dir, ["--new-only", "--base", spelling]);
      const same = must((await h.history(dir)).comparison, "comparison");
      expect(same.metrics.findings.status, spelling).toBe("comparable");
    }
    const bases = storedScopes.parse(h.rawEntries(dir)).map((entry) => entry.basis.scope.base);
    expect(bases[0]).toEqual({ kind: "relative", form: "HEAD~1" });
    expect(bases[2]).toEqual({ kind: "relative", form: "HEAD~2" });
    expect(bases.slice(3).every((base) => JSON.stringify(base) === JSON.stringify(bases[0]))).toBe(true);
    expect(fs.existsSync(keyFile(dir))).toBe(false);
  }, 420_000);

  it("detects a changed --base as a scope change and a changed --changed-since the same way, with the same out-of-scope reading as before", async () => {
    const dir = h.project(scopeFiles(), COMMENTS_ONLY);
    h.initGit(dir);
    h.write(dir, "src/a.ts", "export const a = 1;\n// one\n// two\n// added to a\n");
    h.commit(dir, "touch a");
    h.write(dir, "src/b.ts", "export const b = 2;\n// three\n// added to b\n");
    h.commit(dir, "touch b");

    await h.ci(dir, ["--new-only", "--base", "HEAD~1"]);
    await h.ci(dir, ["--new-only", "--base", "HEAD~2"]);
    const base = must((await h.history(dir)).comparison, "comparison");
    const [firstBase, secondBase] = storedScopes.parse(h.rawEntries(dir)).map((entry) => entry.basis.scope.base);
    expect(firstBase).toEqual({ kind: "relative", form: "HEAD~1" });
    expect(secondBase).toEqual({ kind: "relative", form: "HEAD~2" });
    expect(base.metrics.findings.status).toBe("not-comparable");
    expect(base.metrics.findings.reasons.join(" ")).toContain("scope changed (new-only(HEAD~1) -> new-only(HEAD~2))");
    expect(must(base.findings, "findings").newlyInScope).toMatchObject({ total: 3, items: [{ file: "src/a.ts", count: 3 }] });
    expect(must(base.findings, "findings").added.total).toBe(0);
    expect(base.metrics.health.status).toBe("comparable");

    await h.ci(dir, ["--all", "--changed-since", "HEAD~1"]);
    await h.ci(dir, ["--all", "--changed-since", "HEAD~2"]);
    const since = must((await h.history(dir)).comparison, "comparison");
    expect(since.metrics.findings.status).toBe("not-comparable");
    expect(since.metrics.findings.reasons.join(" ")).toContain("changed-since(HEAD~1) -> changed-since(HEAD~2)");
    expect(must(since.findings, "findings").newlyInScope).toMatchObject({ total: 1, items: [{ file: "src/a.ts", count: 1 }] });
    expect(must(since.findings, "findings").added.total).toBe(0);
    expect(since.metrics.health.status).toBe("comparable");

    await h.ci(dir, ["--all", "--changed-since", "HEAD~2"]);
    expect(must((await h.history(dir)).comparison, "comparison").metrics.findings.status).toBe("comparable");
  }, 420_000);

  it("keeps the same named --base and --changed-since comparable after HEAD moved, and writes no ref or branch name anywhere", async () => {
    const dir = h.project(scopeFiles(), COMMENTS_ONLY);
    h.initGit(dir);
    h.git(dir, ["branch", "release/secret-base-name"]);
    h.git(dir, ["branch", "feature/secret-since-name"]);
    const tip = h.git(dir, ["rev-parse", "HEAD"]).trim();
    h.write(dir, "src/c.ts", "export const c = 3;\n// four\n");
    h.commit(dir, "first");
    await h.ci(dir, ["--new-only", "--base", "release/secret-base-name"]);
    h.write(dir, "src/d.ts", "export const d = 4;\n");
    h.commit(dir, "second");
    await h.ci(dir, ["--new-only", "--base", "release/secret-base-name"]);
    const base = must((await h.history(dir)).comparison, "comparison");
    expect(base.metrics.findings.status).toBe("comparable");
    expect(base.metrics.health.status).toBe("comparable");

    await h.ci(dir, ["--all", "--changed-since", "feature/secret-since-name"]);
    h.write(dir, "src/e.ts", "export const e = 5;\n");
    h.commit(dir, "third");
    await h.ci(dir, ["--all", "--changed-since", "feature/secret-since-name"]);
    const since = must((await h.history(dir)).comparison, "comparison");
    expect(since.metrics.findings.status).toBe("comparable");
    expect(since.metrics.health.status).toBe("comparable");

    const outputs = [
      fs.readFileSync(h.historyFile(dir), "utf-8"),
      JSON.stringify(await h.history(dir)),
      await h.historyText(dir),
      fs.readFileSync(keyFile(dir), "utf-8"),
    ];
    for (const text of outputs) {
      for (const secret of ["secret-base-name", "secret-since-name", "release/", "feature/", tip, tip.slice(0, 12)]) expect(text).not.toContain(secret);
    }
    const [baseScope, , sinceScope] = storedScopes.parse(h.rawEntries(dir)).map((entry) => entry.basis.scope);
    expect(must(baseScope, "scope").base).toEqual({ kind: "ref", hash: storedRefHash(dir, "release/secret-base-name") });
    expect(must(sinceScope, "scope").changedSince).toEqual({ kind: "ref", hash: storedRefHash(dir, "feature/secret-since-name") });
  }, 420_000);

  it("reads a scope the previous version stored with a keyed commit id as a changed scope once, without blaming a missing key", async () => {
    const dir = h.project(scopeFiles(), COMMENTS_ONLY);
    h.initGit(dir);
    const sha = h.git(dir, ["rev-parse", "HEAD"]).trim();
    await h.ci(dir, ["--new-only", "--base", sha]);
    h.rewriteEntries(dir, (entries) => {
      setPath(entries[0], ["basis", "scope", "base"], { kind: "sha", hash: "0123456789ab" });
    });
    const next = await h.ci(dir, ["--new-only", "--base", sha]);
    expect(next.stderr).not.toContain("history.json.key");
    const comparison = must((await h.history(dir)).comparison, "comparison");
    expect(comparison.metrics.findings.status).toBe("not-comparable");
    expect(comparison.metrics.findings.reasons.join(" ")).toContain("scope changed (new-only(sha:01234567) ->");
    await h.ci(dir, ["--new-only", "--base", sha]);
    expect(must((await h.history(dir)).comparison, "comparison").metrics.findings.status).toBe("comparable");
  }, 300_000);

  it("hashes a plaintext ref name written by an earlier tool version when reading it back", async () => {
    const dir = h.project(scopeFiles(), COMMENTS_ONLY);
    h.initGit(dir);
    await h.ci(dir, ["--new-only", "--base", "HEAD"]);
    await h.ci(dir, ["--new-only", "--base", "HEAD"]);
    h.rewriteEntries(dir, (entries) => {
      for (const entry of entries) setPath(entry, ["basis", "scope", "base"], "release/legacy-plaintext");
    });
    const result = await h.history(dir);
    const comparison = must(result.comparison, "comparison");
    expect(comparison.latest.scope).toBe(`new-only(${legacyRefLabel("release/legacy-plaintext")})`);
    expect(JSON.stringify(result)).not.toContain("legacy-plaintext");
    expect(comparison.metrics.findings.status).toBe("comparable");
  }, 240_000);

  it("records --changed-since and --diff-file scopes, and a moved HEAD keeps a changed-since scope comparable", async () => {
    const dir = h.project(scopeFiles(), COMMENTS_ONLY);
    h.initGit(dir);
    h.write(dir, "src/a.ts", "export const a = 1;\nexport const a2 = 1;\n// one\n// two\n");
    h.commit(dir, "second");
    await h.ci(dir, ["--all", "--changed-since", "HEAD~1"]);
    h.write(dir, "src/c.ts", "export const c = 3;\n");
    h.commit(dir, "third");
    await h.ci(dir, ["--all", "--changed-since", "HEAD~1"]);
    const moved = must((await h.history(dir)).comparison, "comparison");
    expect(moved.latest.scope).toBe("changed-since(HEAD~1)");
    expect(moved.metrics.findings.status).toBe("comparable");
    expect(moved.metrics.health.status).toBe("comparable");

    h.write(dir, "changes.diff", h.git(dir, ["diff", "HEAD~2", "HEAD"]));
    await h.ci(dir, ["--all", "--diff-file", "changes.diff"]);
    const diff = must((await h.history(dir)).comparison, "comparison");
    expect(diff.latest.scope).toBe("diff-file");
    expect(diff.metrics.findings.status).toBe("not-comparable");
    expect(diff.metrics.findings.reasons.join(" ")).toContain("changed-since(HEAD~1) -> diff-file");

    await h.ci(dir, ["--all", "--changed-since", "no-such-ref"]);
    const bad = must((await h.history(dir)).comparison, "comparison");
    expect(bad.latest.scope).toBe("all (fell back: changed-since)");
  }, 240_000);

  it("treats --production as part of the scope and does not call dropped test files fixed", async () => {
    const dir = h.project({ ...scopeFiles(), "tests/x.ts": "export const x = 1;\n// in tests\n" }, COMMENTS_ONLY);
    await h.ci(dir, ["--all"]);
    await h.ci(dir, ["--all", "--production"]);
    const comparison = must((await h.history(dir)).comparison, "comparison");
    const findings = must(comparison.findings, "findings");
    expect(comparison.latest.scope).toBe("production");
    expect(comparison.metrics.findings.reasons.join(" ")).toContain("scope changed (all -> production)");
    expect(findings.outOfScope).toMatchObject({ total: 1, items: [{ file: "tests/x.ts" }] });
    expect(findings.noLongerSeen.total).toBe(0);
  }, 180_000);

  it("ignores --changed-workspaces for comparability because it only adds a summary", async () => {
    const dir = h.project(scopeFiles(), COMMENTS_ONLY);
    await h.ci(dir, ["--all"]);
    await h.ci(dir, ["--all", "--changed-workspaces"]);
    const comparison = must((await h.history(dir)).comparison, "comparison");
    for (const metric of Object.values(comparison.metrics)) expect(metric.status).toBe("comparable");
    const [, second] = z.array(z.object({ basis: z.object({ scope: z.object({ changedWorkspaces: z.boolean() }) }) })).parse(h.rawEntries(dir));
    expect(must(second, "entry").basis.scope.changedWorkspaces).toBe(true);
  }, 120_000);
});

describe("ci without --history", () => {
  it("writes no history and prints the same JSON as with --history", async () => {
    const dir = h.project(COMMENT_FILES, COMMENTS_ONLY);
    const plain = await h.cli(["ci", dir, "--all", "--force", "--json"]);
    expect(fs.existsSync(h.historyFile(dir))).toBe(false);
    const recorded = await h.cli(["ci", dir, "--all", "--force", "--json", "--history"]);
    expect(fs.existsSync(h.historyFile(dir))).toBe(true);
    expect(plain.status).toBe(recorded.status);
    const strip = (stdout: string): unknown => {
      const parsed = z.record(z.string(), z.unknown()).parse(JSON.parse(stdout));
      return Object.keys(parsed).sort();
    };
    expect(strip(plain.stdout)).toEqual(strip(recorded.stdout));
    expect(strip(plain.stdout)).not.toContain("history");
    expect(ciJsonSchema.parse(JSON.parse(plain.stdout)).check.findings.map((f) => f.fingerprint)).toEqual(
      ciJsonSchema.parse(JSON.parse(recorded.stdout)).check.findings.map((f) => f.fingerprint),
    );
  }, 120_000);
});

describe("history file problems", () => {
  it("moves an unreadable history aside with a clear message instead of overwriting it, and keeps the gate exit code", async () => {
    const dir = h.project(COMMENT_FILES, COMMENTS_ONLY);
    fs.mkdirSync(path.dirname(h.historyFile(dir)), { recursive: true });
    fs.writeFileSync(h.historyFile(dir), "{ this is not json");
    const before = await h.history(dir);
    expect(before.warnings.join(" ")).toContain("not valid JSON");
    expect(fs.readFileSync(h.historyFile(dir), "utf-8")).toBe("{ this is not json");

    const run = await h.ci(dir, ["--all"]);
    expect(run.status).toBe(0);
    expect(run.stderr).toContain("moved to");
    const aside = fs.readdirSync(path.dirname(h.historyFile(dir))).filter((name) => name.startsWith("history.json.corrupt-"));
    expect(aside).toHaveLength(1);
    expect(fs.readFileSync(path.join(path.dirname(h.historyFile(dir)), must(aside[0])), "utf-8")).toBe("{ this is not json");
    expect(h.rawEntries(dir)).toHaveLength(1);
  }, 120_000);

  it("treats valid JSON that is not an array as unreadable history and preserves it", async () => {
    const dir = h.project(COMMENT_FILES, COMMENTS_ONLY);
    fs.mkdirSync(path.dirname(h.historyFile(dir)), { recursive: true });
    fs.writeFileSync(h.historyFile(dir), '{"entries":[]}');
    await h.ci(dir, ["--all"]);
    const aside = fs.readdirSync(path.dirname(h.historyFile(dir))).filter((name) => name.startsWith("history.json.corrupt-"));
    expect(aside).toHaveLength(1);
    expect(fs.readFileSync(path.join(path.dirname(h.historyFile(dir)), must(aside[0])), "utf-8")).toBe('{"entries":[]}');
  }, 120_000);

  it("keeps unknown stored items untouched when appending", async () => {
    const dir = h.project(COMMENT_FILES, COMMENTS_ONLY);
    fs.mkdirSync(path.dirname(h.historyFile(dir)), { recursive: true });
    const odd = [{ note: "kept as is" }, 42, { timestamp: "2026-01-01T00:00:00.000Z", verdict: "pass", summary: { error: 0, warn: 0 }, fingerprints: [] }];
    fs.writeFileSync(h.historyFile(dir), JSON.stringify(odd));
    await h.ci(dir, ["--all"]);
    const raw = h.rawEntries(dir);
    expect(raw.slice(0, 3)).toEqual(odd);
    expect(raw).toHaveLength(4);
    const result = await h.history(dir);
    expect(result.warnings.join(" ")).toContain("2 stored item(s) were not readable");
    expect(result.entries).toHaveLength(2);
  }, 120_000);

  it("keeps every entry when several ci --history processes finish at the same time", async () => {
    const dir = h.project(COMMENT_FILES, COMMENTS_ONLY);
    const runs = await Promise.all([1, 2, 3, 4].map(() => h.ci(dir, ["--all"])));
    expect(runs.map((run) => run.status)).toEqual([0, 0, 0, 0]);
    const entries = z.array(z.object({ schema: z.literal(2) })).parse(h.rawEntries(dir));
    expect(entries).toHaveLength(4);
    expect(fs.readdirSync(path.dirname(h.historyFile(dir))).filter((name) => name.endsWith(".lock") || name.endsWith(".tmp"))).toEqual([]);
    expect(must((await h.history(dir)).comparison, "comparison").metrics.findings.status).toBe("comparable");
  }, 120_000);

  it("does not change the gate result when history cannot be written", async () => {
    const dir = h.project(COMMENT_FILES, COMMENTS_ONLY);
    fs.mkdirSync(h.historyFile(dir), { recursive: true });
    const run = await h.ci(dir, ["--all"]);
    expect(run.status).toBe(0);
    expect(run.stderr).toContain("could not record history");
    expect(ciJsonSchema.parse(JSON.parse(run.stdout)).verdict).toBe("pass");
    const read = await h.cli(["history", dir, "--json"]);
    expect(read.status).toBe(0);
    expect(z.object({ warnings: z.array(z.string()) }).parse(JSON.parse(read.stdout)).warnings.join(" ")).toContain("cannot read");
  }, 120_000);

  it("skips the write with a clear warning when a live writer keeps the lock past the timeout, and keeps the exit code and the history", async () => {
    const dir = h.project(COMMENT_FILES, COMMENTS_ONLY);
    const plain = await h.cli(["ci", dir, "--all", "--force", "--json", "--fail-on", "warn"]);
    expect(plain.status).toBe(1);

    const holder = await h.holdLock(dir, 24_000);
    const blocked = await h.ci(dir, ["--all", "--fail-on", "warn"]);
    expect(blocked.status).toBe(plain.status);
    expect(ciJsonSchema.parse(JSON.parse(blocked.stdout)).verdict).toBe(ciJsonSchema.parse(JSON.parse(plain.stdout)).verdict);
    expect(blocked.stderr).toContain("could not record history");
    expect(blocked.stderr).toContain("history is locked");
    expect(blocked.stderr).toContain("running");
    expect(blocked.stderr).toContain("wrote nothing");
    expect(fs.existsSync(h.historyFile(dir))).toBe(false);
    expect(fs.readdirSync(path.dirname(h.historyFile(dir))).filter((name) => name.endsWith(".tmp"))).toEqual([]);

    await holder.done;
    const recorded = await h.ci(dir, ["--all", "--fail-on", "warn"]);
    expect(recorded.status).toBe(plain.status);
    expect(recorded.stderr).not.toContain("could not record history");
    expect(h.rawEntries(dir)).toHaveLength(1);
  }, 180_000);

  it("never takes the lock of a live local writer, however old its heartbeat looks, and leaves that lock exactly as it was", async () => {
    const dir = h.project(COMMENT_FILES, COMMENTS_ONLY);
    const plain = await h.cli(["ci", dir, "--all", "--force", "--json", "--fail-on", "warn"]);

    const holder = await h.holdLock(dir, 24_000);
    const lock = `${h.historyFile(dir)}.lock`;
    const before = fs.readFileSync(lock, "utf-8");
    const longAgo = new Date(Date.now() - 3_600_000);
    fs.utimesSync(lock, longAgo, longAgo);

    const blocked = await h.ci(dir, ["--all", "--fail-on", "warn"]);
    expect(blocked.status).toBe(plain.status);
    expect(ciJsonSchema.parse(JSON.parse(blocked.stdout)).verdict).toBe(ciJsonSchema.parse(JSON.parse(plain.stdout)).verdict);
    expect(blocked.stderr).toContain("could not record history");
    expect(blocked.stderr).toContain("history is locked");
    expect(blocked.stderr).toContain("running");
    expect(blocked.stderr).toContain("wrote nothing");
    expect(fs.existsSync(h.historyFile(dir))).toBe(false);
    expect(fs.readFileSync(lock, "utf-8")).toBe(before);

    await holder.done;
    const recorded = await h.ci(dir, ["--all", "--fail-on", "warn"]);
    expect(recorded.stderr).not.toContain("could not record history");
    expect(h.rawEntries(dir)).toHaveLength(1);
  }, 180_000);

  it("writes compact JSON, so the history grows by the entries and not by indentation", async () => {
    const dir = h.project(COMMENT_FILES, COMMENTS_ONLY);
    await h.ci(dir, ["--all"]);
    await h.ci(dir, ["--all"]);
    const text = fs.readFileSync(h.historyFile(dir), "utf-8");
    expect(text).toBe(`${JSON.stringify(h.rawEntries(dir))}\n`);
    expect(text.trimEnd().includes("\n")).toBe(false);
  }, 120_000);
});
