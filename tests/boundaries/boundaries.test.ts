import { afterEach, describe, expect, it } from "vitest";
import { computeBoundaries } from "../../src/boundaries/index.js";
import type { BoundariesConfig, BoundariesResult } from "../../src/types/index.js";
import { analyzeProject } from "../helpers/analyze-project.js";
import { cleanupTempDirs, createProject } from "../helpers/check-project.js";

afterEach(cleanupTempDirs);

function exportsOf(name: string): string {
  return `export const ${name} = 1;\n`;
}

/** A small layered project: ui -> application -> domain -> shared, plus a stray file and a few breaches. */
function layeredProject(): string {
  return createProject({
    "src/shared/util.ts": 'import { order } from "../domain/order.js";\nexport const util = order;\n',
    "src/domain/order.ts": [
      'import { util2 } from "../shared/util2.js";',
      'import { db } from "../infra/db.js";',
      "export const order = util2 + db;",
      "",
    ].join("\n"),
    "src/shared/util2.ts": exportsOf("util2"),
    "src/infra/db.ts": 'import { order } from "../domain/order.js";\nexport const db = order;\n',
    "src/application/svc.ts": 'import { order } from "../domain/order.js";\nexport const svc = order;\n',
    "src/ui/page.ts": [
      'import { svc } from "../application/svc.js";',
      'import type { db } from "../infra/db.js";',
      "export const page = svc;",
      "export type Page = typeof db;",
      "",
    ].join("\n"),
    "src/ui/barrel.ts": 'export * from "../infra/db.js";\n',
    "src/other/loose.ts": 'import { order } from "../domain/order.js";\nexport const loose = order;\n',
  });
}

function summarize(result: BoundariesResult): string[] {
  return result.violations.map((violation) => `${violation.kind}:${violation.source}->${violation.target}`);
}

describe("computeBoundaries with a preset", () => {
  it("reports every edge that leaves its zone's allow list", () => {
    const result = computeBoundaries(analyzeProject(layeredProject()), { preset: "layered" });

    expect(result.preset).toBe("layered");
    expect(result.verdict).toBe("fail");
    expect(summarize(result)).toEqual([
      "disallowed-edge:src/domain/order.ts->src/infra/db.ts",
      "disallowed-edge:src/shared/util.ts->src/domain/order.ts",
      "risky-re-export-chain:src/ui/barrel.ts->src/infra/db.ts",
      "disallowed-edge:src/ui/page.ts->src/infra/db.ts",
    ]);
    expect(result.summary).toMatchObject({ zones: 5, rules: 5, violations: 4, unassignedFiles: 1 });
  });

  it("describes a violation with its evidence, rule and follow-up actions", () => {
    const result = computeBoundaries(analyzeProject(layeredProject()), { preset: "layered" });
    const violation = result.violations.find((candidate) => candidate.source === "src/ui/page.ts");

    expect(violation).toMatchObject({
      kind: "disallowed-edge",
      ruleId: "ui:allow:application,domain,shared",
      fromZone: "ui",
      toZone: "infrastructure",
      isTypeOnly: true,
      symbols: ["db"],
      message: "Boundary violation: ui is not allowed to import infrastructure",
    });
    expect(violation?.id).toMatch(/^boundary:[0-9a-f]{10}$/);
    expect(violation?.evidence).toEqual([
      "edge=src/ui/page.ts->src/infra/db.ts",
      "fromZone=ui",
      "toZone=infrastructure",
      "symbols=db",
      "typeOnly=true",
    ]);
    expect(violation?.actions.map((action) => action.command)).toEqual([
      "codebase-intelligence dependents . src/infra/db.ts --json",
      "codebase-intelligence boundaries . --list --json",
    ]);
  });

  it("calls out a wildcard re-export across a boundary", () => {
    const result = computeBoundaries(analyzeProject(layeredProject()), { preset: "layered" });
    const risky = result.violations.find((candidate) => candidate.source === "src/ui/barrel.ts");

    expect(risky?.kind).toBe("risky-re-export-chain");
    expect(risky?.message).toBe("Boundary violation: ui re-exports infrastructure across a forbidden boundary");
    expect(risky?.evidence).toContain("symbols=*");
  });

  it("lists zones with the files they matched, and counts files outside every zone", () => {
    const result = computeBoundaries(analyzeProject(layeredProject()), { preset: "layered" });
    const byName = new Map(result.zones.map((zone) => [zone.name, zone.matchedFiles]));

    expect(byName.get("shared")).toEqual(["src/shared/util.ts", "src/shared/util2.ts"]);
    expect(byName.get("ui")).toEqual(["src/ui/barrel.ts", "src/ui/page.ts"]);
    expect(byName.get("domain")).toEqual(["src/domain/order.ts"]);
    expect(result.summary.unassignedFiles).toBe(1);
  });

  it("passes when every import respects the preset", () => {
    const dir = createProject({
      "src/shared/util.ts": exportsOf("util"),
      "src/domain/order.ts": 'import { util } from "../shared/util.js";\nexport const order = util;\n',
    });
    const result = computeBoundaries(analyzeProject(dir), { preset: "layered" });

    expect(result.verdict).toBe("pass");
    expect(result.violations).toEqual([]);
    expect(result.summary.violations).toBe(0);
  });

  it.each(["layered", "hexagonal", "feature-sliced", "bulletproof"] as const)("ships a working %s preset", (preset) => {
    const result = computeBoundaries(analyzeProject(layeredProject()), { preset });
    expect(result.preset).toBe(preset);
    expect(result.zones.length).toBeGreaterThanOrEqual(5);
    expect(result.rules.length).toBeGreaterThanOrEqual(5);
    expect(result.rules.map((rule) => rule.from)).toEqual([...result.rules.map((rule) => rule.from)].sort());
  });

  it("lets an explicit preset override the project config", () => {
    const configured: BoundariesConfig = { zones: [{ name: "only", patterns: ["src/**"] }], rules: [] };
    const result = computeBoundaries(analyzeProject(layeredProject()), { preset: "hexagonal", config: configured });
    expect(result.preset).toBe("hexagonal");
    expect(result.zones.map((zone) => zone.name)).not.toContain("only");
  });
});

describe("computeBoundaries with project config", () => {
  function webDbProject(): string {
    return createProject({
      "src/web/page.ts": [
        'import { query } from "../db/query.js";',
        'import { fmt } from "../lib/fmt.js";',
        "export const page = query + fmt;",
        "",
      ].join("\n"),
      "src/web/deep/widget.ts": 'import { fmt } from "../../lib/fmt.js";\nexport const widget = fmt;\n',
      "src/db/query.ts": 'import { fmt } from "../lib/fmt.js";\nexport const query = fmt;\n',
      "src/lib/fmt.ts": exportsOf("fmt"),
    });
  }

  const zones = [
    { name: "web", patterns: ["src/web/**"] },
    { name: "db", patterns: ["src/db/**"] },
    { name: "lib", patterns: ["src/lib/**"] },
  ];

  it("flags a forbidden edge", () => {
    const result = computeBoundaries(analyzeProject(webDbProject()), {
      config: { zones, rules: [{ from: "web", forbid: ["db"] }] },
    });

    expect(result.preset).toBe("custom");
    expect(summarize(result)).toEqual(["forbidden-edge:src/web/page.ts->src/db/query.ts"]);
    expect(result.violations[0]).toMatchObject({
      ruleId: "web:forbid:db",
      message: "Boundary violation: web must not import db",
    });
  });

  it("treats a wildcard forbid as 'no other zone'", () => {
    const result = computeBoundaries(analyzeProject(webDbProject()), {
      config: { zones, rules: [{ from: "web", forbid: ["*"] }] },
    });
    expect(summarize(result)).toEqual([
      "forbidden-edge:src/web/deep/widget.ts->src/lib/fmt.ts",
      "forbidden-edge:src/web/page.ts->src/db/query.ts",
      "forbidden-edge:src/web/page.ts->src/lib/fmt.ts",
    ]);
  });

  it("merges rules that share a source zone and sorts their lists", () => {
    const result = computeBoundaries(analyzeProject(webDbProject()), {
      config: {
        zones,
        rules: [
          { from: "web", forbid: ["lib"] },
          { from: "web", forbid: ["db", "lib"] },
          { from: "db", allow: ["lib"] },
          { from: "db", allow: ["lib", "web"] },
        ],
      },
    });

    expect(result.rules).toEqual([
      { from: "db", allow: ["lib", "web"] },
      { from: "web", forbid: ["db", "lib"] },
    ]);
    expect(result.summary).toMatchObject({ rules: 2, violations: 3 });
  });

  it("names an allow-everything rule when a rule has neither list", () => {
    const result = computeBoundaries(analyzeProject(webDbProject()), {
      config: { zones, rules: [{ from: "web", allow: [] }] },
    });
    expect(result.violations.every((violation) => violation.ruleId === "web:allow:")).toBe(true);
    expect(result.violations).toHaveLength(3);
  });

  it("ignores edges inside one zone and edges from zones without a rule", () => {
    const result = computeBoundaries(analyzeProject(webDbProject()), {
      config: { zones, rules: [{ from: "lib", forbid: ["web"] }] },
    });
    expect(result.violations).toEqual([]);
    expect(result.verdict).toBe("pass");
  });

  it("applies a zone glob: * stays in one folder, ** crosses folders, ties go to the earlier name", () => {
    const result = computeBoundaries(analyzeProject(webDbProject()), {
      config: {
        zones: [
          { name: "wide", patterns: ["src/web/**"] },
          { name: "flat", patterns: ["src/web/*"] },
        ],
        rules: [],
      },
    });
    const byName = new Map(result.zones.map((zone) => [zone.name, zone.matchedFiles]));

    expect(result.zones.map((zone) => zone.name)).toEqual(["flat", "wide"]);
    expect(byName.get("flat")).toEqual(["src/web/page.ts"]);
    expect(byName.get("wide")).toEqual(["src/web/deep/widget.ts"]);
  });

  it("gives a file to the most specific matching zone", () => {
    const result = computeBoundaries(analyzeProject(webDbProject()), {
      config: {
        zones: [
          { name: "everything", patterns: ["src/**"] },
          { name: "web", patterns: ["src/web/**"] },
        ],
        rules: [],
      },
    });
    const byName = new Map(result.zones.map((zone) => [zone.name, zone.matchedFiles]));

    expect(byName.get("web")).toEqual(["src/web/deep/widget.ts", "src/web/page.ts"]);
    expect(byName.get("everything")).toEqual(["src/db/query.ts", "src/lib/fmt.ts"]);
    expect(result.zones.map((zone) => zone.name)).toEqual(["web", "everything"]);
  });

  it("discovers conventional folders for autoDiscover zones", () => {
    const result = computeBoundaries(analyzeProject(webDbProject()), {
      config: { zones: [{ name: "DB", patterns: [], autoDiscover: true }, { name: "ghost", patterns: [] }], rules: [] },
    });
    const [db, ghost] = result.zones;

    expect(db).toMatchObject({ name: "DB", autoDiscover: true, matchedFiles: ["src/db/query.ts"] });
    expect(db.patterns).toEqual(["app/db/**", "db/**", "packages/*/db/**", "src/db/**"]);
    expect(ghost).toMatchObject({ name: "ghost", autoDiscover: false, matchedFiles: [] });
  });

  it("escapes regex characters in zone patterns", () => {
    const dir = createProject({ "src/a+b/x.ts": exportsOf("x"), "src/aab/y.ts": exportsOf("y") });
    const result = computeBoundaries(analyzeProject(dir), {
      config: { zones: [{ name: "plus", patterns: ["src/a+b/**"] }], rules: [] },
    });
    expect(result.zones[0].matchedFiles).toEqual(["src/a+b/x.ts"]);
  });
});

describe("computeBoundaries without rules", () => {
  it("reports preset 'none' and no zones when nothing is configured", () => {
    const result = computeBoundaries(analyzeProject(layeredProject()));
    expect(result).toMatchObject({ preset: "none", zones: [], rules: [], verdict: "pass" });
    expect(result.summary).toMatchObject({ zones: 0, rules: 0, violations: 0, unassignedFiles: 8 });
  });

  it("falls back to the configured preset's zones and rules", () => {
    const result = computeBoundaries(analyzeProject(layeredProject()), { config: { preset: "layered" } });
    expect(result.preset).toBe("layered");
    expect(result.summary.violations).toBe(4);
  });

  it("keeps the configured preset name when custom zones or rules are added on top", () => {
    const result = computeBoundaries(analyzeProject(layeredProject()), {
      config: { preset: "layered", rules: [{ from: "ui", forbid: ["infrastructure"] }] },
    });
    expect(result.preset).toBe("layered");
    expect(result.rules).toEqual([{ from: "ui", forbid: ["infrastructure"] }]);
    expect(result.zones.map((zone) => zone.name)).toContain("infrastructure");
    expect(summarize(result)).toEqual(
      expect.arrayContaining(["forbidden-edge:src/ui/page.ts->src/infra/db.ts"]),
    );
  });
});
