import { afterEach, describe, expect, it } from "vitest";
import { computeContentDrift } from "../../src/drift/index.js";
import { addEvidence, createEvidenceRegistry, evidenceSummaries } from "../../src/drift/evidence.js";
import { basename, dirname, normalizePath, scopeOf, splitWords } from "../../src/drift/tokens.js";
import { getFixturePipeline } from "../helpers/pipeline.js";
import { analyzeProject } from "../helpers/analyze-project.js";
import { cleanupTempDirs, createProject } from "../helpers/check-project.js";

afterEach(cleanupTempDirs);

const graph = getFixturePipeline().codebaseGraph;

function keys(result: ReturnType<typeof computeContentDrift>, kind: string): string[] {
  return result.findings.filter((finding) => finding.kind === kind).map((finding) => finding.file);
}

describe("computeContentDrift without file metrics", () => {
  const full = computeContentDrift(graph, { minScore: 0 });
  const bare = computeContentDrift({ ...graph, fileMetrics: new Map() }, { minScore: 0 });

  it("cannot tell a file is disconnected, so it reports no orphan scopes", () => {
    expect(keys(full, "orphan-scope").length).toBeGreaterThan(0);
    expect(keys(bare, "orphan-scope")).toEqual([]);
  });

  it("still finds the drift that needs only names, calls and types", () => {
    expect(keys(bare, "name-drift")).toEqual(keys(full, "name-drift"));
    expect(keys(bare, "hidden-side-effect")).toEqual(keys(full, "hidden-side-effect"));
    expect(keys(bare, "shape-drift")).toEqual(keys(full, "shape-drift"));
  });

  it("scores mixed responsibility from the import edges when fan-out and tension are unknown", () => {
    const fullFiles = new Set(keys(full, "mixed-responsibility"));
    const bareFiles = keys(bare, "mixed-responsibility");

    expect(bareFiles.length).toBeGreaterThan(0);
    expect(bareFiles.every((file) => fullFiles.has(file))).toBe(true);
    expect(bareFiles.length).toBeLessThan(fullFiles.size);
  });
});

describe("computeContentDrift on a file with nothing to say", () => {
  it("reports no drift for a module that exports and calls nothing", () => {
    const dir = createProject({ "lonely.ts": "export {};\n" });

    expect(computeContentDrift(analyzeProject(dir), { minScore: 0 }).findings).toEqual([]);
  });
});

describe("drift evidence registry", () => {
  it("stores one entry per kind, summary, file and symbol", () => {
    const registry = createEvidenceRegistry();

    const first = addEvidence(registry, "name", "summary", "src/a.ts");
    const again = addEvidence(registry, "name", "summary", "src/a.ts");
    const forSymbol = addEvidence(registry, "name", "summary", "src/a.ts", "run");

    expect(again).toBe(first);
    expect(forSymbol).not.toBe(first);
    expect([...registry.byId.keys()]).toEqual([first, forSymbol]);
    expect(evidenceSummaries(registry, [first, "evidence-unknown", forSymbol])).toEqual(["summary", "summary"]);
  });
});

describe("drift token helpers", () => {
  it("singularizes plural words, keeping short words and double-s words whole", () => {
    expect(splitWords("categories ties glass")).toEqual(["category", "tie", "glass"]);
  });

  it("splits camel case and drops stop words and one-letter words", () => {
    expect(splitWords("getUserAccounts_v2")).toEqual(["get", "user", "account", "v2"]);
  });

  it("reads the same path however it is written", () => {
    expect(normalizePath(".\\src\\api\\users.ts")).toBe("src/api/users.ts");
    expect(basename("src/api/users.ts")).toBe("users.ts");
    expect(basename("users.ts")).toBe("users.ts");
    expect(basename("/users.ts")).toBe("users.ts");
    expect(dirname("src/api/users.ts")).toBe("src/api/");
    expect(dirname("users.ts")).toBe("");
    expect(scopeOf("src/api/users.ts")).toBe("src/api/");
    expect(scopeOf("users.ts")).toBe(".");
  });
});
