import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { createHistoryHarness, must, rulesConfig, TSCONFIG } from "./helpers/history.js";

const h = createHistoryHarness("cbi-hist-basis");
beforeAll(h.setup, 120_000);
afterAll(h.cleanup);

const FILES = {
  "tsconfig.json": TSCONFIG,
  ".gitignore": ".codebase-intelligence/\n",
  "src/a.ts": "export const a = 1;\n// one\n",
  "src/b.ts": "export const b = 2;\n// two\n",
};
const COMMENTS_ONLY = rulesConfig({ "no-comments": "warn" });
const REINDEXING = "re-indexing";
const CACHE_HIT = "Using cached index";

/** The git reads that decide what churn and its basis are: the clone facts, the refs, the digest log and the churn log. */
type BasisCall = "facts" | "refs" | "digest" | "churn";

function basisCall(call: readonly string[]): BasisCall | null {
  if (call[0] === "rev-parse" && call.includes("--is-inside-work-tree")) return "facts";
  if (call[0] === "for-each-ref") return "refs";
  if (call[0] === "log" && call[1] === "--all") return call[2] === "--not" ? "digest" : "churn";
  return null;
}

function basisCalls(shim: ReturnType<typeof h.gitShim>): BasisCall[] {
  return shim.calls().flatMap((call) => {
    const kind = basisCall(call);
    return kind === null ? [] : [kind];
  });
}

function repo(): string {
  const dir = h.project(FILES, COMMENTS_ONLY);
  h.initGit(dir);
  return dir;
}

const metaFile = (dir: string): string => path.join(dir, ".codebase-intelligence", "meta.json");
const storedBasis = z.object({ basis: z.object({ git: z.string(), offHead: z.string().nullable().optional(), gitProblem: z.string().nullable().optional() }) });

async function latestComparison(dir: string): Promise<NonNullable<Awaited<ReturnType<typeof h.history>>["comparison"]>> {
  return must((await h.history(dir)).comparison, "comparison");
}

/** A commit that touches TypeScript and that no ref reaches, so a ref created later makes `git log --all` see it. */
function danglingTypeScriptCommit(dir: string): string {
  h.git(dir, ["checkout", "-q", "-b", "scratch-private-branch"]);
  h.write(dir, "src/a.ts", "export const a = 5;\n// one\n// raced\n");
  h.commit(dir, "raced");
  const sha = h.git(dir, ["rev-parse", "HEAD"]).trim();
  h.git(dir, ["checkout", "-q", "main"]);
  h.git(dir, ["branch", "-D", "scratch-private-branch"]);
  return sha;
}

describe("git basis: one coherent read around the churn read", () => {
  it("reads the clone facts, the refs and the digest before churn and checks facts and refs again after it, once each per history run", async () => {
    const dir = repo();
    const shim = h.gitShim();
    await h.ci(dir, ["--all"], shim.env());
    expect(basisCalls(shim)).toEqual(["facts", "refs", "digest", "churn", "facts", "refs"]);
  }, 180_000);

  it("reads churn exactly once and nothing else of the basis for a build without --history, and nothing at all from a warm cache", async () => {
    const dir = repo();
    const shim = h.gitShim();
    const cold = await h.cli(["ci", dir, "--all", "--json", "--force"], undefined, shim.env());
    expect(cold.status).toBe(0);
    expect(basisCalls(shim)).toEqual(["churn"]);
    expect(fs.existsSync(path.join(dir, ".codebase-intelligence", "history.json"))).toBe(false);
    expect(JSON.parse(fs.readFileSync(metaFile(dir), "utf-8"))).not.toHaveProperty("gitBasis");

    shim.clear();
    const warm = await h.cli(["ci", dir, "--all", "--json"], undefined, shim.env());
    expect(warm.stderr).toContain(CACHE_HIT);
    expect(basisCalls(shim)).toEqual([]);
  }, 240_000);

  it("reads the facts, the refs and the digest for a warm history run that hits the cache, and does not read churn again", async () => {
    const dir = repo();
    await h.cli(["ci", dir, "--all", "--json", "--history", "--force"]);
    const shim = h.gitShim();
    const warm = await h.cli(["ci", dir, "--all", "--json", "--history"], undefined, shim.env());
    expect(warm.stderr).toContain(CACHE_HIT);
    expect(basisCalls(shim)).toEqual(["facts", "refs", "digest"]);
  }, 240_000);

  it("reuses the first reading when the cache is stale: one digest, one churn read, no second look at the refs before it", async () => {
    const dir = repo();
    await h.cli(["ci", dir, "--all", "--json", "--history", "--force"]);
    h.git(dir, ["checkout", "-q", "-b", "side-private-branch"]);
    h.write(dir, "src/b.ts", "export const b = 3;\n// two\n// side\n");
    h.commit(dir, "side");
    h.git(dir, ["checkout", "-q", "main"]);
    const shim = h.gitShim();
    const stale = await h.cli(["ci", dir, "--all", "--json", "--history"], undefined, shim.env());
    expect(stale.stderr).toContain(REINDEXING);
    expect(basisCalls(shim)).toEqual(["facts", "refs", "digest", "churn", "facts", "refs"]);
  }, 240_000);

  it("reads the basis once for a non-Git directory and records no digest", async () => {
    const dir = h.project(FILES, COMMENTS_ONLY);
    const shim = h.gitShim();
    await h.ci(dir, ["--all"], shim.env());
    expect(basisCalls(shim)).toEqual(["facts", "churn", "facts"]);
    const [entry] = z.array(storedBasis).parse(h.rawEntries(dir));
    expect(must(entry).basis).toMatchObject({ git: "non-git", offHead: null, gitProblem: null });
  }, 180_000);
});

describe("git basis: a health score is certified only for the churn it was measured against", () => {
  it("records the health basis as unknown, with the reason, when churn could not be read from a git repository, and keeps the gate result", async () => {
    const dir = repo();
    const healthy = await h.ci(dir, ["--all"]);
    const shim = h.gitShim();
    const failed = await h.ci(dir, ["--all"], shim.env({ failChurn: true }));
    expect(failed.status).toBe(healthy.status);
    const [, entry] = z.array(storedBasis).parse(h.rawEntries(dir));
    expect(must(entry).basis).toMatchObject({ git: "full", offHead: null, gitProblem: "churn-failed" });
    const comparison = await latestComparison(dir);
    expect(comparison.metrics.health).toEqual({
      status: "unknown",
      reasons: ["latest entry's churn could not be read from git, so its health is not certified"],
    });
    expect(comparison.health.delta).toBeNull();
    expect(comparison.metrics.findings.status).toBe("comparable");

    await h.ci(dir, ["--all"]);
    const next = await latestComparison(dir);
    expect(next.metrics.health).toEqual({
      status: "unknown",
      reasons: ["previous entry's churn could not be read from git, so its health is not certified"],
    });
    await h.ci(dir, ["--all"]);
    expect((await latestComparison(dir)).metrics.health).toEqual({ status: "comparable", reasons: [] });
  }, 420_000);

  it("does not cache an index whose churn could not be read as if it matched the digest", async () => {
    const dir = repo();
    const shim = h.gitShim();
    await h.cli(["ci", dir, "--all", "--json", "--history", "--force"], undefined, shim.env({ failChurn: true }));
    const meta: unknown = JSON.parse(fs.readFileSync(metaFile(dir), "utf-8"));
    expect(JSON.stringify(meta)).toContain('"problem":"churn-failed"');
    const rerun = await h.cli(["ci", dir, "--all", "--json", "--history"]);
    expect(rerun.stderr).toContain(REINDEXING);
    expect(await latestComparison(dir).then((comparison) => comparison.metrics.health.status)).toBe("unknown");
  }, 300_000);

  it("records the health basis as unknown when git changed between the basis read and the churn read, and certifies it again once git is quiet", async () => {
    const dir = repo();
    await h.ci(dir, ["--all"]);
    const raced = danglingTypeScriptCommit(dir);
    const shim = h.gitShim();
    await h.ci(dir, ["--all"], shim.env({ raceCommit: raced }));
    expect(h.git(dir, ["branch", "--list", "raced-private-branch"]).trim()).toBe("raced-private-branch");
    const [, entry] = z.array(storedBasis).parse(h.rawEntries(dir));
    expect(must(entry).basis).toMatchObject({ git: "full", offHead: null, gitProblem: "refs-changed" });
    const comparison = await latestComparison(dir);
    expect(comparison.metrics.health).toEqual({
      status: "unknown",
      reasons: ["latest entry's git refs changed while its churn was being read, so its health is not certified"],
    });
    expect(comparison.health.delta).toBeNull();
    expect(comparison.metrics.findings.status).toBe("comparable");

    await h.ci(dir, ["--all"]);
    await h.ci(dir, ["--all"]);
    expect((await latestComparison(dir)).metrics.health).toEqual({ status: "comparable", reasons: [] });
    const text = fs.readFileSync(h.historyFile(dir), "utf-8");
    expect(text).not.toContain(raced);
    expect(text).not.toContain("raced-private-branch");
  }, 420_000);
});
