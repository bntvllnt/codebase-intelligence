import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHistoryHarness, must, rulesConfig, TSCONFIG } from "./helpers/history.js";

const h = createHistoryHarness("cbi-hist-cache");
beforeAll(h.setup, 120_000);
afterAll(h.cleanup);

const FILES = {
  "tsconfig.json": TSCONFIG,
  ".gitignore": ".codebase-intelligence/\n",
  "src/a.ts": "export const a = 1;\n// one\n",
  "src/b.ts": "export const b = 2;\n// two\n",
};
const COMMENTS_ONLY = rulesConfig({ "no-comments": "warn" });
const EXTRA_BRANCH = "extra-private-branch";
const REINDEXING = "re-indexing";
const CACHE_HIT = "Using cached index";

/** `ci --history` the way a user runs it twice in a row: no `--force`, so the index cache is a candidate. */
const run = (dir: string, flags: readonly string[]): ReturnType<typeof h.cli> => h.cli(["ci", dir, "--all", "--json", ...flags]);

/** A clone that knows one remote branch, plus an origin branch with its own history that a later fetch can bring in. */
function scenario(): string {
  const origin = h.project(FILES, COMMENTS_ONLY);
  h.initGit(origin);
  h.git(origin, ["checkout", "-q", "-b", EXTRA_BRANCH]);
  for (let round = 0; round < 8; round++) {
    h.write(origin, "src/a.ts", `export const a = ${String(round + 2)};\n// one\n// round ${String(round)}\n`);
    h.commit(origin, `extra ${String(round)}`);
  }
  h.git(origin, ["checkout", "-q", "main"]);
  const clone = path.join(h.project({}), "clone");
  h.git(path.dirname(clone), ["clone", "-q", "--single-branch", "--no-tags", `file://${origin}`, clone]);
  return clone;
}

function fetchExtra(clone: string): void {
  h.git(clone, ["fetch", "-q", "origin", `+refs/heads/${EXTRA_BRANCH}:refs/remotes/origin/${EXTRA_BRANCH}`]);
}

async function latestComparison(dir: string): Promise<NonNullable<Awaited<ReturnType<typeof h.history>>["comparison"]>> {
  return must((await h.history(dir)).comparison, "comparison");
}

const metaFile = (dir: string): string => path.join(dir, ".codebase-intelligence", "meta.json");

describe("history on a cached index: the score is tied to the refs the index was built against", () => {
  it("does not report a trend between a cached score and a fresh one after a fetch changed what git log --all sees", async () => {
    const clone = scenario();
    await run(clone, ["--history", "--force"]);

    fetchExtra(clone);
    const cached = await run(clone, ["--history"]);
    expect(cached.stderr).toContain(REINDEXING);
    const afterFetch = await latestComparison(clone);
    expect(afterFetch.metrics.health.status).toBe("not-comparable");
    expect(afterFetch.health.delta).toBeNull();
    expect(afterFetch.health.previous).not.toBe(afterFetch.health.current);

    await run(clone, ["--history", "--force"]);
    const forced = await latestComparison(clone);
    expect(forced.metrics.health).toEqual({ status: "comparable", reasons: [] });
    expect(forced.health.previous).toBe(forced.health.current);
    expect(forced.health.delta).toBe(0);
  }, 300_000);

  it("re-indexes when an index primed by a command without --history is older than the refs, and reuses it when nothing changed", async () => {
    const stale = scenario();
    await run(stale, ["--force"]);
    fetchExtra(stale);
    const rebuilt = await run(stale, ["--history"]);
    expect(rebuilt.stderr).toContain(REINDEXING);
    await run(stale, ["--history", "--force"]);
    const staleComparison = await latestComparison(stale);
    expect(staleComparison.metrics.health).toEqual({ status: "comparable", reasons: [] });
    expect(staleComparison.health.delta).toBe(0);

    const warm = scenario();
    await run(warm, ["--history", "--force"]);
    const reused = await run(warm, ["--history"]);
    expect(reused.stderr).toContain(CACHE_HIT);
    expect(reused.stderr).not.toContain(REINDEXING);
    await run(warm, ["--history"]);
    const warmComparison = await latestComparison(warm);
    expect(warmComparison.metrics.health).toEqual({ status: "comparable", reasons: [] });
    expect(warmComparison.health.delta).toBe(0);
  }, 300_000);

  it("re-indexes once an index primed by a command without --history, because it recorded no git state, then reuses what that run recorded", async () => {
    const primed = scenario();
    await run(primed, ["--force"]);
    expect(JSON.parse(fs.readFileSync(metaFile(primed), "utf-8"))).not.toHaveProperty("gitBasis");
    const first = await run(primed, ["--history"]);
    expect(first.stderr).toContain(REINDEXING);
    expect(JSON.parse(fs.readFileSync(metaFile(primed), "utf-8"))).toHaveProperty("gitBasis");
    const second = await run(primed, ["--history"]);
    expect(second.stderr).toContain(CACHE_HIT);
    expect(second.stderr).not.toContain(REINDEXING);
    const comparison = await latestComparison(primed);
    expect(comparison.metrics.health).toEqual({ status: "comparable", reasons: [] });
    expect(comparison.health.delta).toBe(0);
  }, 300_000);

  it("keeps the index when a fetch only adds branches and tags that point at commits HEAD reaches, and drops it for a real TypeScript commit", async () => {
    const origin = h.project(FILES, COMMENTS_ONLY);
    h.initGit(origin);
    h.git(origin, ["branch", "alias-private-branch"]);
    h.git(origin, ["tag", "first-private-tag"]);
    const clone = path.join(h.project({}), "clone");
    h.git(path.dirname(clone), ["clone", "-q", "--single-branch", "--no-tags", `file://${origin}`, clone]);
    await run(clone, ["--history", "--force"]);

    h.git(clone, ["fetch", "-q", "origin", "+refs/heads/*:refs/remotes/origin/*", "--tags"]);
    expect(h.git(clone, ["branch", "-r"])).toContain("origin/alias-private-branch");
    const warm = await run(clone, ["--history"]);
    expect(warm.stderr).toContain(CACHE_HIT);
    expect(warm.stderr).not.toContain(REINDEXING);
    const aliasOnly = await latestComparison(clone);
    expect(aliasOnly.metrics.health).toEqual({ status: "comparable", reasons: [] });
    expect(aliasOnly.health.delta).toBe(0);

    h.git(origin, ["checkout", "-q", "alias-private-branch"]);
    h.write(origin, "src/a.ts", "export const a = 2;\n// one\n// real work\n");
    h.commit(origin, "real work");
    h.git(clone, ["fetch", "-q", "origin", "+refs/heads/*:refs/remotes/origin/*"]);
    const real = await run(clone, ["--history"]);
    expect(real.stderr).toContain(REINDEXING);
    expect((await latestComparison(clone)).metrics.health.status).toBe("not-comparable");
  }, 300_000);

  it("keeps a warm run with unchanged refs on the cache and comparable", async () => {
    const clone = scenario();
    await run(clone, ["--history", "--force"]);
    const warm = await run(clone, ["--history"]);
    expect(warm.stderr).toContain(CACHE_HIT);
    expect(warm.stderr).not.toContain(REINDEXING);
    const comparison = await latestComparison(clone);
    expect(comparison.metrics.health).toEqual({ status: "comparable", reasons: [] });
    expect(comparison.health.delta).toBe(0);
  }, 240_000);

  it("re-indexes an index that did not record its git state, and records it", async () => {
    const clone = scenario();
    await run(clone, ["--history", "--force"]);
    const meta: Record<string, unknown> = JSON.parse(fs.readFileSync(metaFile(clone), "utf-8"));
    expect(meta).toHaveProperty("gitBasis");
    delete meta["gitBasis"];
    fs.writeFileSync(metaFile(clone), JSON.stringify(meta));

    const result = await run(clone, ["--history"]);
    expect(result.stderr).toContain(REINDEXING);
    expect(JSON.parse(fs.readFileSync(metaFile(clone), "utf-8"))).toHaveProperty("gitBasis");
  }, 240_000);

  it("leaves every command without --history on the cache, however the refs moved", async () => {
    const clone = scenario();
    await run(clone, ["--force"]);
    const before = fs.readFileSync(metaFile(clone), "utf-8");
    fetchExtra(clone);
    const result = await run(clone, []);
    expect(result.stderr).toContain(CACHE_HIT);
    expect(result.stderr).not.toContain(REINDEXING);
    expect(fs.readFileSync(metaFile(clone), "utf-8")).toBe(before);
    const overview = await h.cli(["overview", clone]);
    expect(overview.stderr).toContain(CACHE_HIT);
    expect(fs.readFileSync(metaFile(clone), "utf-8")).toBe(before);
  }, 240_000);

  it("records the git state in the index as a shape and a versioned digest, never a branch name or a commit id", async () => {
    const clone = scenario();
    fetchExtra(clone);
    await run(clone, ["--history", "--force"]);
    const meta: Record<string, unknown> = JSON.parse(fs.readFileSync(metaFile(clone), "utf-8"));
    const recorded = JSON.stringify(meta["gitBasis"]);
    expect(recorded).toMatch(/"offHead":"v1:[0-9a-f]{16}"/);
    expect(recorded).not.toContain("gitRefs");
    expect(recorded).not.toContain(EXTRA_BRANCH);
    expect(recorded).not.toContain("main");
    expect(recorded).not.toMatch(/[0-9a-f]{40}/);
  }, 240_000);
});
