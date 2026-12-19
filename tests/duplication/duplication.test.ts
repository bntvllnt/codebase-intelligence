import { afterEach, describe, expect, it } from "vitest";
import { computeDuplication } from "../../src/duplication/index.js";
import { getFixturePipeline } from "../helpers/pipeline.js";
import { analyzeProject } from "../helpers/analyze-project.js";
import { cleanupTempDirs, createProject } from "../helpers/check-project.js";

afterEach(cleanupTempDirs);

const graph = getFixturePipeline().codebaseGraph;

function members(family: { members: Array<{ file: string; symbol: string }> }): string[] {
  return family.members.map((member) => `${member.file}::${member.symbol}`);
}

describe("computeDuplication on the fixture codebase", () => {
  it("groups renamed copies into one mild family", () => {
    const result = computeDuplication(graph);

    expect(result).toMatchObject({ mode: "mild", minTokens: 30, skipLocal: false, threshold: 1, totalFamilies: 1 });
    expect(result.trace).toBeUndefined();
    const [family] = result.families;
    expect(members(family)).toEqual([
      "duplication/exact-a.ts::normalizeEmail",
      "duplication/exact-b.ts::formatAccountEmail",
      "duplication/renamed.ts::sanitizeContactEmail",
    ]);
    expect(family.id).toMatch(/^dup-mild-[0-9a-f]{10}$/);
    expect(family.memberCount).toBe(3);
    expect(family.similarity).toEqual({ threshold: 1, average: 1, minimum: 1 });
    expect(family.evidence).toBe(`3 function-like symbols share at least ${family.tokenCount} normalized tokens`);
  });

  it("keeps the near-miss copy out of strict and mild families but pulls it into weak ones", () => {
    const weak = computeDuplication(graph, { mode: "weak", minTokens: 8 });

    expect(weak.threshold).toBe(0.72);
    const withNearMiss = weak.families.find((family) => members(family).includes("duplication/near-miss.ts::prepareInviteEmail"));
    expect(withNearMiss).toBeDefined();
    expect(withNearMiss?.similarity.minimum).toBeLessThan(1);
    expect(withNearMiss?.similarity.minimum).toBeGreaterThanOrEqual(0.72);
    expect(withNearMiss?.id).toMatch(/^dup-weak-/);

    for (const mode of ["strict", "mild"] as const) {
      const exact = computeDuplication(graph, { mode, minTokens: 8 });
      expect(exact.families.flatMap(members)).not.toContain("duplication/near-miss.ts::prepareInviteEmail");
    }
  });

  it("only reports families above the minimum token count", () => {
    const tiny = computeDuplication(graph, { minTokens: 1 });
    const huge = computeDuplication(graph, { minTokens: 10_000 });

    expect(tiny.totalCandidates).toBeGreaterThan(huge.totalCandidates);
    expect(huge).toMatchObject({ totalCandidates: 0, totalFamilies: 0, families: [] });
  });

  it("drops families that live in one file when skipLocal is set", () => {
    const keepLocal = computeDuplication(graph, { minTokens: 8 });
    const skipLocal = computeDuplication(graph, { minTokens: 8, skipLocal: true });
    const local = keepLocal.families.filter((family) => new Set(family.members.map((member) => member.file)).size === 1);

    expect(local.flatMap(members)).toEqual([
      "duplication/local-only.ts::localSortOne",
      "duplication/local-only.ts::localSortTwo",
      "users/user-repository.ts::deleteUser",
      "users/user-repository.ts::getUserById",
    ]);
    expect(skipLocal.skipLocal).toBe(true);
    expect(skipLocal.totalFamilies).toBe(keepLocal.totalFamilies - local.length);
    expect(skipLocal.families.flatMap(members)).toEqual(
      keepLocal.families.filter((family) => !local.includes(family)).flatMap(members),
    );
  });

  it("traces one family down to its tokens and pairwise similarity", () => {
    const [family] = computeDuplication(graph).families;
    const traced = computeDuplication(graph, { trace: family.id });

    expect(traced.families).toEqual([family]);
    expect(traced.trace).toMatchObject({ id: family.id, found: true, mode: "mild", threshold: 1 });
    expect(traced.trace?.members.map((member) => `${member.file}::${member.symbol}`)).toEqual(members(family));
    expect(traced.trace?.members.every((member) => member.tokens.length > 0 && !member.truncated)).toBe(true);
    expect(traced.trace?.pairwise).toHaveLength(3);
    expect(traced.trace?.pairwise.every((pair) => pair.similarity === 1)).toBe(true);
  });

  it("explains a trace id that matches no family", () => {
    const traced = computeDuplication(graph, { trace: "dup-nope" });

    expect(traced.families).toEqual([]);
    expect(traced.totalFamilies).toBe(1);
    expect(traced.trace).toEqual({
      id: "dup-nope",
      found: false,
      mode: "mild",
      threshold: 1,
      members: [],
      pairwise: [],
      reason: "No duplicate family matched the current mode, minTokens, and skipLocal filters.",
    });
  });
});

describe("computeDuplication ordering and truncation", () => {
  const multiLine = (name: string): string => [
    `export function ${name}(x: number): number {`,
    "  const a = x + 1;",
    "  const b = a * 2;",
    "  const c = b - a;",
    "  if (c > 3) {",
    "    return c + a + b;",
    "  }",
    "  return a + b + c;",
    "}",
  ].join("\n");
  const oneLine = (name: string): string =>
    `export function ${name}(x: number): number { const q = x; const w = q * 3; const e = w - q; const r = e + w; const t = r * q; if (t > 9) { return t - e; } return t + w; }`;

  it("orders families by first file, then first member's line count (smallest first), then id", () => {
    const dir = createProject({
      "src/a.ts": [multiLine("alpha"), oneLine("beta"), oneLine("gamma"), ""].join("\n"),
      "src/b.ts": [multiLine("alpha2"), oneLine("beta2"), ""].join("\n"),
    });
    const result = computeDuplication(analyzeProject(dir), { minTokens: 5 });

    expect(result.families.map(members)).toEqual([
      ["src/a.ts::beta", "src/a.ts::gamma", "src/b.ts::beta2"],
      ["src/a.ts::alpha", "src/b.ts::alpha2"],
    ]);
    expect(result.families.map((family) => family.members[0].loc)).toEqual([1, 9]);
  });

  it("breaks a tie on first file and first member's line count by family id", () => {
    const dir = createProject({
      "src/a.ts": [oneLine("alpha"), "export function beta(x: number): number { return x * 41 + 17 - x * 5 + x * 3 + x * 2 - x; }", ""].join("\n"),
      "src/b.ts": [oneLine("alpha2"), "export function beta2(x: number): number { return x * 41 + 17 - x * 5 + x * 3 + x * 2 - x; }", ""].join("\n"),
    });
    const result = computeDuplication(analyzeProject(dir), { minTokens: 5 });
    const ids = result.families.map((family) => family.id);

    expect(result.families).toHaveLength(2);
    expect(result.families.map((family) => family.members[0].file)).toEqual(["src/a.ts", "src/a.ts"]);
    expect(ids).toEqual([...ids].sort());
  });

  it("truncates long token lists in a trace", () => {
    const longBody = Array.from({ length: 40 }, (_, index) => `  total += x * ${String(index + 2)};`).join("\n");
    const source = (name: string): string => `export function ${name}(x: number): number {\n  let total = 0;\n${longBody}\n  return total;\n}\n`;
    const dir = createProject({ "src/a.ts": source("first"), "src/b.ts": source("second") });
    const graphOfTemp = analyzeProject(dir);
    const [family] = computeDuplication(graphOfTemp, { minTokens: 5 }).families;
    const traced = computeDuplication(graphOfTemp, { minTokens: 5, trace: family.id });

    expect(traced.trace?.members).toHaveLength(2);
    expect(traced.trace?.members.every((member) => member.truncated && member.tokens.length === 120)).toBe(true);
  });
});
