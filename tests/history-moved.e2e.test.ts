import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { createHistoryHarness, must, rulesConfig, setPath, TSCONFIG } from "./helpers/history.js";

const h = createHistoryHarness("cbi-hist-moved");
beforeAll(h.setup, 120_000);
afterAll(h.cleanup);

const COMMENTS_ONLY = rulesConfig({ "no-comments": "warn" });
const BODY = "export const SENTINEL_RENAME_BODY = 1;\n// sentinel rename comment\n";
const KEEP = "export const keep = 2;\n";

type Comparison = NonNullable<Awaited<ReturnType<typeof h.history>>["comparison"]>;
type Findings = NonNullable<Comparison["findings"]>;

async function compare(dir: string): Promise<{ comparison: Comparison; findings: Findings }> {
  const comparison = must((await h.history(dir)).comparison, "comparison");
  return { comparison, findings: must(comparison.findings, "findings") };
}

/** Totals in a fixed order, so a failure shows the whole picture. */
function totals(findings: Findings): Record<string, number> {
  return {
    added: findings.added.total,
    persisting: findings.persisting.total,
    noLongerSeen: findings.noLongerSeen.total,
    outOfScope: findings.outOfScope.total,
    newlyInScope: findings.newlyInScope.total,
    moved: findings.moved.total,
  };
}

function project(files: Record<string, string>): string {
  return h.project({ "tsconfig.json": TSCONFIG, "src/keep.ts": KEEP, ...files }, COMMENTS_ONLY);
}

function rename(dir: string, from: string, to: string): void {
  fs.renameSync(path.join(dir, from), path.join(dir, to));
}

describe("moved: only on content-hash evidence", () => {
  it("labels a pure rename as moved, not as outOfScope plus added, in JSON and in text", async () => {
    const dir = project({ "src/before.ts": BODY });
    await h.ci(dir, ["--all"]);
    rename(dir, "src/before.ts", "src/after.ts");
    await h.ci(dir, ["--all"]);

    const { comparison, findings } = await compare(dir);
    expect(totals(findings)).toEqual({ added: 0, persisting: 0, noLongerSeen: 0, outOfScope: 0, newlyInScope: 0, moved: 1 });
    expect(findings.moved).toEqual({ total: 1, items: [{ ruleId: "no-comments", from: "src/before.ts", to: "src/after.ts", count: 1 }], truncated: false });
    expect(comparison.metrics.findings.status).toBe("comparable");
    const text = await h.historyText(dir);
    expect(text).toContain("0 added, 0 persisting, 0 noLongerSeen, 0 outOfScope, 0 newlyInScope, 1 moved");
    expect(text).toContain("> no-comments src/before.ts -> src/after.ts");
  }, 240_000);

  it("stores a content hash per file with findings and never the content", async () => {
    const dir = project({ "src/before.ts": BODY });
    await h.ci(dir, ["--all"]);
    const text = fs.readFileSync(h.historyFile(dir), "utf-8");
    expect(text).not.toContain("SENTINEL_RENAME_BODY");
    expect(text).not.toContain("sentinel rename comment");
    const [entry] = z.array(z.object({ scopeFiles: z.object({ contents: z.record(z.string(), z.string()) }) })).parse(h.rawEntries(dir));
    const contents = Object.entries(must(entry).scopeFiles.contents);
    expect(contents).toHaveLength(1);
    for (const [fileHash, contentHash] of contents) {
      expect(fileHash).toMatch(/^[0-9a-f]{10}$/);
      expect(contentHash).toMatch(/^[0-9a-f]{16}$/);
    }
  }, 120_000);

  it("does not call a different file with the same rule and message a move (the extension-change control)", async () => {
    const dir = project({ "src/before.ts": BODY });
    await h.ci(dir, ["--all"]);
    rename(dir, "src/before.ts", "src/before.txt");
    h.write(dir, "src/different.ts", "export const different = 3;\n// an unrelated comment\n");
    await h.ci(dir, ["--all"]);

    const { findings } = await compare(dir);
    expect(totals(findings)).toEqual({ added: 1, persisting: 0, noLongerSeen: 0, outOfScope: 1, newlyInScope: 0, moved: 0 });
    expect(findings.outOfScope.items).toMatchObject([{ ruleId: "no-comments", file: "src/before.ts" }]);
    expect(findings.added.items).toMatchObject([{ ruleId: "no-comments", file: "src/different.ts" }]);
    const identities = z.array(z.object({ identities: z.array(z.object({ messageHash: z.string() })) })).parse(h.rawEntries(dir));
    const hashes = identities.map((entry) => must(entry.identities[0]).messageHash);
    expect(hashes[1]).toBe(hashes[0]);
  }, 240_000);

  it("does not call a rename that also edits the file a move", async () => {
    const dir = project({ "src/before.ts": BODY });
    await h.ci(dir, ["--all"]);
    rename(dir, "src/before.ts", "src/after.ts");
    h.write(dir, "src/after.ts", `${BODY}export const extra = 2;\n`);
    await h.ci(dir, ["--all"]);
    const { findings } = await compare(dir);
    expect(totals(findings)).toEqual({ added: 1, persisting: 0, noLongerSeen: 0, outOfScope: 1, newlyInScope: 0, moved: 0 });
  }, 240_000);

  it("does not guess when two files that disappeared share one content with two that appeared", async () => {
    const dir = project({ "src/a1.ts": BODY, "src/a2.ts": BODY });
    await h.ci(dir, ["--all"]);
    for (const name of ["a1", "a2"]) fs.rmSync(path.join(dir, `src/${name}.ts`));
    for (const name of ["b1", "b2"]) h.write(dir, `src/${name}.ts`, BODY);
    await h.ci(dir, ["--all"]);
    const { findings } = await compare(dir);
    expect(totals(findings)).toEqual({ added: 2, persisting: 0, noLongerSeen: 0, outOfScope: 2, newlyInScope: 0, moved: 0 });
  }, 240_000);

  it("does not guess when one file that disappeared has two identical successors", async () => {
    const dir = project({ "src/a1.ts": BODY });
    await h.ci(dir, ["--all"]);
    fs.rmSync(path.join(dir, "src/a1.ts"));
    for (const name of ["b1", "b2"]) h.write(dir, `src/${name}.ts`, BODY);
    await h.ci(dir, ["--all"]);
    const { findings } = await compare(dir);
    expect(totals(findings)).toEqual({ added: 2, persisting: 0, noLongerSeen: 0, outOfScope: 1, newlyInScope: 0, moved: 0 });
  }, 240_000);

  it("does not guess when two identical files that disappeared have one successor", async () => {
    const dir = project({ "src/a1.ts": BODY, "src/a2.ts": BODY });
    await h.ci(dir, ["--all"]);
    for (const name of ["a1", "a2"]) fs.rmSync(path.join(dir, `src/${name}.ts`));
    h.write(dir, "src/b1.ts", BODY);
    await h.ci(dir, ["--all"]);
    const { findings } = await compare(dir);
    expect(totals(findings)).toEqual({ added: 1, persisting: 0, noLongerSeen: 0, outOfScope: 2, newlyInScope: 0, moved: 0 });
  }, 240_000);

  it("reports no move when an older entry carries no content hashes", async () => {
    const dir = project({ "src/before.ts": BODY });
    await h.ci(dir, ["--all"]);
    rename(dir, "src/before.ts", "src/after.ts");
    await h.ci(dir, ["--all"]);
    h.rewriteEntries(dir, (entries) => {
      for (const entry of entries) setPath(entry, ["scopeFiles", "contents"], undefined);
    });
    const { findings } = await compare(dir);
    expect(totals(findings)).toEqual({ added: 1, persisting: 0, noLongerSeen: 0, outOfScope: 1, newlyInScope: 0, moved: 0 });
  }, 240_000);

  it("moves every finding of a renamed file together and keeps their count", async () => {
    const dir = project({ "src/before.ts": `${BODY}// second comment\n` });
    await h.ci(dir, ["--all"]);
    rename(dir, "src/before.ts", "src/after.ts");
    await h.ci(dir, ["--all"]);
    const { findings } = await compare(dir);
    expect(findings.moved).toMatchObject({ total: 2, items: [{ ruleId: "no-comments", from: "src/before.ts", to: "src/after.ts", count: 2 }] });
    expect(findings.outOfScope.total + findings.added.total).toBe(0);
  }, 240_000);
});
