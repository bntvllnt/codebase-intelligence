import { afterEach, describe, expect, it } from "vitest";
import { buildCallIndex, reachableFrom } from "../../src/highways/call-index.js";
import { computeHighways } from "../../src/highways/index.js";
import type { HighwayOpportunity } from "../../src/highways/index.js";
import { enumerateRoutes } from "../../src/highways/routes.js";
import type { CallConfidence, CallEdge } from "../../src/types/index.js";
import { analyzeProject } from "../helpers/analyze-project.js";
import { cleanupTempDirs, createProject } from "../helpers/check-project.js";

afterEach(cleanupTempDirs);

function onlyProposal(opportunities: readonly HighwayOpportunity[], sink: string): NonNullable<HighwayOpportunity["proposal"]> {
  const proposal = opportunities.find((opportunity) => opportunity.sink.symbol === sink)?.proposal;
  if (!proposal) throw new Error(`no proposal for ${sink}`);
  return proposal;
}

/** Two root-level entry points that both validate and then save a string. */
function rootLevelProject(): string {
  return createProject({
    "normalize.ts": "export function normalize(value: string): string { return value.trim(); }\n",
    "store.ts": "export function save(value: string): void { void value; }\n",
    "a.ts": [
      'import { normalize } from "./normalize.js";',
      'import { save } from "./store.js";',
      "export function handleApi(value: string): void {",
      "  save(normalize(value));",
      "}",
      "",
    ].join("\n"),
    "b.ts": [
      'import { normalize } from "./normalize.js";',
      'import { save } from "./store.js";',
      "export function handleCli(value: string): void {",
      "  save(normalize(value));",
      "}",
      "",
    ].join("\n"),
  });
}

describe("highways proposals", () => {
  it("names a proposal after the sink and keeps its file at the root when the entry points live there", () => {
    const result = computeHighways(analyzeProject(rootLevelProject()), { propose: true });

    const proposal = onlyProposal(result.opportunities, "save");

    expect(proposal.name).toBe("handleSave");
    expect(proposal.file).toBe("handle-save.highway.ts");
    expect(proposal.signature).toBe("handleSave(input: string): void");
  });

  it("orders a transform step between parse and validate when it builds the skeleton", () => {
    const dir = createProject({
      "transform.ts": "export function transformData(value: string): string { return value; }\n",
      "validate.ts": "export function validateData(value: string): string { return value; }\n",
      "store.ts": "export function saveData(value: string): void { void value; }\n",
      "a.ts": [
        'import { transformData } from "./transform.js";',
        'import { validateData } from "./validate.js";',
        'import { saveData } from "./store.js";',
        "export function handleApi(value: string): void {",
        "  saveData(validateData(transformData(value)));",
        "}",
        "",
      ].join("\n"),
      "b.ts": [
        'import { transformData } from "./transform.js";',
        'import { validateData } from "./validate.js";',
        'import { saveData } from "./store.js";',
        "export function handleCli(value: string): void {",
        "  saveData(validateData(transformData(value)));",
        "}",
        "",
      ].join("\n"),
    });

    const proposal = onlyProposal(computeHighways(analyzeProject(dir), { propose: true }).opportunities, "saveData");

    expect(proposal.skeleton).toBe(
      [
        "export function handleData(input: string): void {",
        "  const transformed = transformData(input);",
        "  const valid = validateData(transformed);",
        "  return saveData(valid);",
        "}",
      ].join("\n"),
    );
  });

  it("falls back to unknown types for module-level code that nothing describes", () => {
    const dir = createProject({
      "boot.ts": "const store = { put(x: number): number { return x; } };\nstore.put(1);\n",
    });

    const result = computeHighways(analyzeProject(dir), { propose: true, minRoutes: 1 });

    expect(onlyProposal(result.opportunities, "put").signature).toBe("unknownPut(input: unknown): unknown");
  });
});

describe("highways call chains", () => {
  const cyclicProject = (): string =>
    createProject({
      "src/main.ts": 'import { a } from "./a.js";\nexport function main(): number { return a(); }\n',
      "src/a.ts": 'import { b } from "./b.js";\nexport function a(): number { return b(); }\n',
      "src/b.ts": 'import { a } from "./a.js";\nexport function b(): number { return a() + 1; }\n',
    });

  it("answers reachability through a call cycle", () => {
    const index = buildCallIndex(analyzeProject(cyclicProject()));

    expect(reachableFrom("src/a.ts::a", "src/b.ts::b", index)).toBe(true);
    expect(reachableFrom("src/a.ts::a", "src/a.ts::a", index)).toBe(true);
    expect(reachableFrom("src/b.ts::b", "src/main.ts::main", index)).toBe(false);
  });

  it("stops a route where it would re-enter a symbol already on the chain", () => {
    const graph = analyzeProject(cyclicProject());

    const routes = enumerateRoutes(graph, buildCallIndex(graph), {});

    expect(routes.map((route) => route.steps.map((step) => step.symbol))).toEqual([["main", "a", "b"]]);
    expect(routes[0].confidence).toBe("type-resolved");
  });

  it("skips an entry point that the call index does not know about", () => {
    const graph = analyzeProject(cyclicProject());
    const staleIndex = buildCallIndex({ ...graph, symbolNodes: graph.symbolNodes.filter((symbol) => symbol.name !== "main") });

    expect(enumerateRoutes(graph, staleIndex, {})).toEqual([]);
    expect(enumerateRoutes(graph, buildCallIndex(graph), {})).toHaveLength(1);
  });

  it("leaves wrapper types such as String and Number out of the inferred shape", () => {
    const dir = createProject({
      "src/user.ts": "export interface User { id: string }\n",
      "src/store.ts": [
        'import type { User } from "./user.js";',
        "export function saveUser(label: String, user: User): Number { return label.length + user.id.length; }",
        "",
      ].join("\n"),
      "src/api.ts": [
        'import { saveUser } from "./store.js";',
        'import type { User } from "./user.js";',
        'export function handleApi(user: User): Number { return saveUser("a", user); }',
        "",
      ].join("\n"),
    });
    const graph = analyzeProject(dir);

    const routes = enumerateRoutes(graph, buildCallIndex(graph), {});

    expect(routes.map((route) => [route.entryPoint.symbol, route.sink.symbol, route.shape])).toEqual([["handleApi", "saveUser", "User"]]);
  });

  function withConfidence(edge: CallEdge, confidence: CallConfidence): CallEdge {
    return { ...edge, confidence };
  }

  it("is only as confident as its best call edge", () => {
    const graph = analyzeProject(cyclicProject());
    const everyEdge = { ...graph, callEdges: graph.callEdges.map((edge) => withConfidence(edge, "text-inferred")) };
    const oneResolved = {
      ...graph,
      callEdges: graph.callEdges.map((edge) => withConfidence(edge, edge.callerSymbol === "main" ? "type-resolved" : "text-inferred")),
    };

    const guessed = enumerateRoutes(everyEdge, buildCallIndex(everyEdge), {});
    const mixed = enumerateRoutes(oneResolved, buildCallIndex(oneResolved), {});

    expect(guessed.map((route) => route.confidence)).toEqual(["text-inferred"]);
    expect(mixed.map((route) => route.confidence)).toEqual(["type-resolved"]);
  });
});
