import { afterEach, describe, expect, it } from "vitest";
import { computeHighways } from "../../src/highways/index.js";
import type {
  HighwayOpportunity,
  HighwayOpportunityKind,
  HighwaysResult,
} from "../../src/highways/index.js";
import { getFixturePipeline } from "../helpers/pipeline.js";
import { analyzeProject } from "../helpers/analyze-project.js";
import { cleanupTempDirs, createProject } from "../helpers/check-project.js";

afterEach(cleanupTempDirs);

const REC_TYPE = "export interface Rec { id: string }\n";

function recSink(file: string, name: string, returns: "void" | "Rec"): Record<string, string> {
  const body = returns === "Rec" ? "return r;" : "void r;";
  return {
    [file]: `import type { Rec } from "./types.js";\nexport function ${name}(r: Rec): ${returns} { ${body} }\n`,
  };
}

const MODULE_OF_CALL: Record<string, string> = {
  normalizeRecord: "normalize",
  validateRecord: "validate",
  insertRecord: "store",
  createRecord: "canon",
};

/** A function that calls each of `calls` in turn; `prefix` is the relative path from its file to `src/`. */
function entryFile(name: string, calls: string[], prefix: "./" | "../"): string {
  return [
    `import type { Rec } from "${prefix}types.js";`,
    ...calls.map((call) => `import { ${call} } from "${prefix}${MODULE_OF_CALL[call]}.js";`),
    `export function ${name}(r: Rec): void {`,
    ...calls.map((call) => `  ${call}(r);`),
    "}",
    "",
  ].join("\n");
}

/** Three entries reach the same sinks; only `createViaCanon` goes through `createRecord`. */
function canonicalProject(): string {
  return createProject({
    "src/types.ts": REC_TYPE,
    ...recSink("src/store.ts", "insertRecord", "void"),
    ...recSink("src/normalize.ts", "normalizeRecord", "Rec"),
    ...recSink("src/validate.ts", "validateRecord", "Rec"),
    "src/canon.ts": entryFile("createRecord", ["normalizeRecord", "validateRecord", "insertRecord"], "./"),
    "src/api/a.ts": entryFile("createFromApi", ["normalizeRecord", "validateRecord", "insertRecord"], "../"),
    "src/api/b.ts": entryFile("createFromCli", ["normalizeRecord", "validateRecord", "insertRecord"], "../"),
    "src/api/c.ts": entryFile("createViaCanon", ["createRecord"], "../"),
  });
}

/** Two entries that both normalize then insert, with no shared node above them. */
function synthesisProject(cliDir = "api"): string {
  return createProject({
    "src/types.ts": REC_TYPE,
    ...recSink("src/store.ts", "insertRecord", "void"),
    ...recSink("src/normalize.ts", "normalizeRecord", "Rec"),
    "src/api/a.ts": [
      'import type { Rec } from "../types.js";',
      'import { normalizeRecord } from "../normalize.js";',
      'import { insertRecord } from "../store.js";',
      "export function saveFromApi(r: Rec): void {",
      "  insertRecord(normalizeRecord(r));",
      "}",
      "",
    ].join("\n"),
    [`src/${cliDir}/b.ts`]: [
      'import type { Rec } from "../types.js";',
      'import { normalizeRecord } from "../normalize.js";',
      'import { insertRecord } from "../store.js";',
      "export function saveFromCli(r: Rec): void {",
      "  insertRecord(normalizeRecord(r));",
      "}",
      "",
    ].join("\n"),
  });
}

function pick(result: HighwaysResult, kind: HighwayOpportunityKind, sink: string): HighwayOpportunity {
  const found = result.opportunities.find((candidate) => candidate.kind === kind && candidate.sink.symbol === sink);
  if (!found) throw new Error(`missing ${kind} opportunity for ${sink}`);
  return found;
}

describe("highways: bypass and cowpath", () => {
  it("reports routes that skip the canonical node and the callees they duplicate", () => {
    const result = computeHighways(analyzeProject(canonicalProject()));

    expect(result).toMatchObject({ totalRoutes: 9, totalSinks: 3, totalOpportunities: 6, minRoutes: 2 });
    expect(result.summary).toBe("6 highway opportunities across 3 sinks.");
    expect(result.opportunities.map((opportunity) => `${opportunity.sink.symbol}:${opportunity.kind}`)).toEqual([
      "normalizeRecord:bypass",
      "normalizeRecord:cowpath",
      "insertRecord:bypass",
      "insertRecord:cowpath",
      "validateRecord:bypass",
      "validateRecord:cowpath",
    ]);

    const bypass = pick(result, "bypass", "insertRecord");
    expect(bypass.canonicalNode).toMatchObject({ file: "src/canon.ts", symbol: "createRecord" });
    expect(bypass.operation).toBe("create");
    expect(bypass.shape).toBe("Rec");
    expect(bypass.routes).toHaveLength(3);
    expect(bypass.bypassRoutes.map((route) => route.entryPoint.symbol)).toEqual(["createFromApi", "createFromCli"]);
    expect(bypass.routes.filter((route) => route.includesCanonical).map((route) => route.entryPoint.symbol)).toEqual([
      "createViaCanon",
    ]);
    expect(bypass.duplicatedCallees).toBeUndefined();
    expect(bypass.proposal).toBeUndefined();
    expect(bypass.recommendation).toBe("Route createFromApi, createFromCli through createRecord before insertRecord.");
    expect(bypass.contextPack).toMatchObject({
      affectedRoutes: ["createFromApi", "createFromCli"],
      nextSafeCommand: "codebase-intelligence impact . createRecord",
      summary: "bypass routes for create reach insertRecord without createRecord.",
    });
    expect(bypass.evidence).toEqual([
      "operation=create",
      "shape=Rec",
      "sink=src/store.ts::insertRecord",
      "canonical=src/canon.ts::createRecord",
      "routes=3",
      "bypasses=2",
    ]);
    expect(bypass.blastRadius).toBe(5);
  });

  it("flags a cowpath when bypassing entries repeat two or more of the canonical callees", () => {
    const result = computeHighways(analyzeProject(canonicalProject()));
    const cowpath = pick(result, "cowpath", "insertRecord");

    expect(cowpath.duplicatedCallees?.map((step) => step.symbol)).toEqual([
      "normalizeRecord",
      "insertRecord",
      "validateRecord",
    ]);
    expect(cowpath.evidence).toContain("duplicatedCallees=normalizeRecord,insertRecord,validateRecord");
    expect(cowpath.id).not.toBe(pick(result, "bypass", "insertRecord").id);
    expect(cowpath.id).toMatch(/^hwy-cowpath-[0-9a-f]{10}$/);
  });

  it("gives identical results for identical input", () => {
    const graph = analyzeProject(canonicalProject());
    expect(computeHighways(graph)).toEqual(computeHighways(graph));
  });

  it("does not synthesize a new node unless asked, even when a canonical node exists", () => {
    const kinds = computeHighways(analyzeProject(canonicalProject()), { propose: true }).opportunities.map(
      (opportunity) => opportunity.kind,
    );
    expect(new Set(kinds)).toEqual(new Set(["bypass", "cowpath"]));
  });

  it("filters routes by operation, case- and whitespace-insensitively", () => {
    const graph = analyzeProject(canonicalProject());
    expect(computeHighways(graph, { operation: "  CREATE " })).toMatchObject({
      operation: "create",
      totalOpportunities: 6,
    });
    const none = computeHighways(graph, { operation: "delete" });
    expect(none).toMatchObject({ totalRoutes: 0, totalOpportunities: 0, operation: "delete" });
    expect(none.summary).toBe("No highway opportunities found.");
    expect(computeHighways(graph, { operation: "   " }).operation).toBeUndefined();
  });

  it("filters routes by shape", () => {
    const graph = analyzeProject(canonicalProject());
    expect(computeHighways(graph, { shape: " Rec " })).toMatchObject({ shape: "Rec", totalOpportunities: 6 });
    expect(computeHighways(graph, { shape: "Other" }).totalOpportunities).toBe(0);
  });

  it("requires at least minRoutes routes per sink", () => {
    const graph = analyzeProject(canonicalProject());
    expect(computeHighways(graph, { minRoutes: 3 }).totalOpportunities).toBe(6);
    expect(computeHighways(graph, { minRoutes: 4 })).toMatchObject({ totalOpportunities: 0, minRoutes: 4 });
  });

  it("reports nothing for an entry-only project", () => {
    const dir = createProject({ "src/solo.ts": "export function lonely(): number { return 1; }\n" });
    expect(computeHighways(analyzeProject(dir)).summary).toBe("No highway opportunities found.");
  });
});

describe("highways: synthesis proposals", () => {
  it("proposes a new canonical function when routes share no node", () => {
    const graph = analyzeProject(synthesisProject());

    expect(computeHighways(graph).totalOpportunities).toBe(0);

    const result = computeHighways(graph, { propose: true });
    expect(result).toMatchObject({ totalRoutes: 4, totalSinks: 2, totalOpportunities: 2 });

    const synthesis = pick(result, "synthesis", "insertRecord");
    expect(synthesis.canonicalNode).toMatchObject({
      file: "src/api/save-rec.highway.ts",
      symbol: "saveRec",
      proposed: true,
    });
    expect(synthesis.canonicalNode.id).toMatch(/^proposed::[0-9a-f]{10}$/);
    expect(synthesis.bypassRoutes).toHaveLength(2);
    expect(synthesis.routes.every((route) => !route.includesCanonical)).toBe(true);
    expect(synthesis.duplicatedCallees?.map((step) => step.symbol)).toEqual(["normalizeRecord", "insertRecord"]);
    expect(synthesis.proposal).toEqual({
      name: "saveRec",
      file: "src/api/save-rec.highway.ts",
      signature: "saveRec(input: Rec): void",
      skeleton: [
        "export function saveRec(input: Rec): void {",
        "  const normalized = normalizeRecord(input);",
        "  return insertRecord(normalized);",
        "}",
      ].join("\n"),
      reroutePlan: [
        { entryPoint: "saveFromApi", replaceSteps: ["normalizeRecord", "insertRecord"], call: "saveRec" },
        { entryPoint: "saveFromCli", replaceSteps: ["normalizeRecord", "insertRecord"], call: "saveRec" },
      ],
      cycleSafety: {
        safe: true,
        checkedEdges: ["saveFromApi -> saveRec", "saveFromCli -> saveRec", "saveRec -> insertRecord"],
        reason: "saveRec is a new node and insertRecord does not reach the affected entry points.",
      },
    });
    expect(synthesis.evidence).toEqual([
      "operation=save",
      "shape=Rec",
      "sink=src/store.ts::insertRecord",
      "canonical=src/api/save-rec.highway.ts::saveRec",
      "routes=2",
      "bypasses=2",
      "duplicatedCallees=normalizeRecord,insertRecord",
      "proposal=src/api/save-rec.highway.ts::saveRec",
      "cycleSafe=true",
    ]);
    expect(synthesis.contextPack.nextSafeCommand).toBe("codebase-intelligence impact . insertRecord");
  });

  it("falls back to the repository root when the entry points share no directory", () => {
    const result = computeHighways(analyzeProject(synthesisProject("cli")), { propose: true });
    expect(pick(result, "synthesis", "insertRecord").proposal?.file).toBe("save-rec.highway.ts");
  });

  it("infers types, ordering and variable names when no shape is declared", () => {
    const dir = createProject({
      "src/ingest/parse.ts": "export function parseInput(raw: string): string { return raw.trim(); }\n",
      "src/ingest/check.ts": "export function validateInput(value: string): string { return value; }\n",
      "src/db/rows.ts": "export function writeRow(value: string): number { return value.length; }\n",
      "src/web/a.ts": [
        'import { parseInput } from "../ingest/parse.js";',
        'import { validateInput } from "../ingest/check.js";',
        'import { writeRow } from "../db/rows.js";',
        "export function saveFromWeb(raw: string): number {",
        "  return writeRow(validateInput(parseInput(raw)));",
        "}",
        "",
      ].join("\n"),
      "src/cli/b.ts": [
        'import { parseInput } from "../ingest/parse.js";',
        'import { validateInput } from "../ingest/check.js";',
        'import { writeRow } from "../db/rows.js";',
        "export function saveFromCli(raw: string): number {",
        "  return writeRow(validateInput(parseInput(raw)));",
        "}",
        "",
      ].join("\n"),
    });

    const synthesis = pick(computeHighways(analyzeProject(dir), { propose: true }), "synthesis", "writeRow");
    expect(synthesis.shape).toBeUndefined();
    expect(synthesis.evidence).not.toContain("shape=undefined");
    expect(synthesis.proposal).toMatchObject({
      name: "saveRow",
      file: "save-row.highway.ts",
      signature: "saveRow(input: string): number",
      skeleton: [
        "export function saveRow(input: string): number {",
        "  const parsed = parseInput(input);",
        "  const valid = validateInput(parsed);",
        "  return writeRow(valid);",
        "}",
      ].join("\n"),
    });
  });

  it("marks a proposal cycle-unsafe when the sink is itself an entry point", () => {
    const dir = createProject({ "src/solo.ts": "export function lonely(): number { return 1; }\n" });
    const [synthesis] = computeHighways(analyzeProject(dir), { propose: true, minRoutes: 1 }).opportunities;

    expect(synthesis.kind).toBe("synthesis");
    expect(synthesis.operation).toBe("unknown");
    expect(synthesis.proposal).toMatchObject({
      name: "unknownLonely",
      file: "src/unknown-lonely.highway.ts",
      signature: "unknownLonely(input: unknown): number",
      cycleSafety: {
        safe: false,
        reason: "lonely already reaches lonely; rerouting through unknownLonely could create a cycle.",
      },
    });
    expect(synthesis.evidence).toContain("cycleSafe=false");
  });
});

describe("highways: trace", () => {
  it("narrows the output to the traced opportunity", () => {
    const graph = analyzeProject(synthesisProject());
    const all = computeHighways(graph, { propose: true });
    const target = all.opportunities[1];

    const traced = computeHighways(graph, { propose: true, trace: target.id });
    expect(traced.trace).toEqual({ id: target.id, found: true, opportunity: target });
    expect(traced.opportunities).toEqual([target]);
    expect(traced.totalOpportunities).toBe(all.totalOpportunities);
  });

  it("reports an unknown id as not found and keeps every opportunity visible", () => {
    const graph = analyzeProject(synthesisProject());
    const traced = computeHighways(graph, { propose: true, trace: "hwy-missing" });

    expect(traced.trace).toEqual({ id: "hwy-missing", found: false });
    expect(traced.opportunities).toHaveLength(2);
  });

  it("omits the trace when no id is given", () => {
    expect(computeHighways(analyzeProject(synthesisProject()), { propose: true }).trace).toBeUndefined();
  });
});

describe("highways on the fixture codebase", () => {
  const graph = getFixturePipeline().codebaseGraph;

  it("finds bypass opportunities and, with propose, one synthesis proposal", () => {
    const plain = computeHighways(graph);
    const proposed = computeHighways(graph, { propose: true });

    expect(plain.opportunities.every((opportunity) => opportunity.kind === "bypass")).toBe(true);
    expect(proposed.totalOpportunities).toBe(plain.totalOpportunities + 1);

    const synthesis = proposed.opportunities.find((opportunity) => opportunity.kind === "synthesis");
    expect(synthesis?.proposal).toMatchObject({
      name: "unknownRequestContext",
      file: "api/unknown-request-context.highway.ts",
      cycleSafety: { safe: true },
    });
  });

  it("narrows by operation and traces one opportunity", () => {
    const proposed = computeHighways(graph, { propose: true });
    const [first] = proposed.opportunities;

    const narrowed = computeHighways(graph, { operation: first.operation });
    expect(narrowed.operation).toBe(first.operation);
    expect(narrowed.totalRoutes).toBeLessThanOrEqual(proposed.totalRoutes);

    const traced = computeHighways(graph, { propose: true, trace: first.id });
    expect(traced.opportunities.map((opportunity) => opportunity.id)).toEqual([first.id]);
  });
});
