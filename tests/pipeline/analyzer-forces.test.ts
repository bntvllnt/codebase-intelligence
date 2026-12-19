import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { CodebaseGraph } from "../../src/types/index.js";
import { analyzeProject } from "../helpers/analyze-project.js";
import { removeProject, writeProject } from "../helpers/temp-project.js";

const NUMBERS = [1, 2, 3, 4, 5];

function hubProject(): Record<string, string> {
  const rightImports = NUMBERS.map((n) => `import { r${n} } from "../right${n}/r";`).join("\n");
  const files: Record<string, string> = {
    "hubA/a.ts": `${rightImports}\nexport const hubA = [r1, r2, r3, r4, r5];\n`,
    "hubB/b.ts": `${rightImports}\nexport const hubB = [r1, r2, r3, r4, r5];\n`,
  };
  for (const n of NUMBERS) {
    files[`left${n}/l.ts`] = `import { hubA } from "../hubA/a";\nimport { hubB } from "../hubB/b";\nexport const l${n} = [hubA, hubB];\n`;
    files[`right${n}/r.ts`] = `export const r${n} = ${n};\n`;
  }
  return files;
}

function filler(count: number, prefix: string): string {
  return Array.from({ length: count }, (_, i) => `const ${prefix}${i} = ${i};`).join("\n");
}

function modularProject(): Record<string, string> {
  return {
    "lib/core.ts": "export const core = 1;\n",
    "deep1/impl.ts": `${filler(60, "a")}\nexport const deep1 = a0;\n`,
    "deep2/impl.ts": `${filler(40, "b")}\nexport const deep2 = b0;\n`,
    "shared/types.ts": "export type Shared = { id: string };\n",
    "shallow/consts.ts": [
      "import { core } from \"../lib/core\";",
      "import { deep1 } from \"../deep1/impl\";",
      "import type { Shared } from \"../shared/types\";",
      "export const s1 = core;",
      "export const s2 = deep1;",
      "export const s3 = 3;",
      "export const s4 = 4;",
      "export type S = Shared;",
    ].join("\n"),
    "junk/a.ts": "import { core } from \"../lib/core\";\nimport { deep2 } from \"../deep2/impl\";\nexport const ja = [core, deep2];\n",
    "junk/b.ts": "import { core } from \"../lib/core\";\nimport { deep2 } from \"../deep2/impl\";\nexport const jb = [core, deep2];\n",
    "feature1/f.ts": [
      "import { core } from \"../lib/core\";",
      "import { deep1 } from \"../deep1/impl\";",
      "import type { Shared } from \"../shared/types\";",
      "export const f1 = [core, deep1];",
      "export type F1 = Shared;",
    ].join("\n"),
    "feature2/f.ts": [
      "import { core } from \"../lib/core\";",
      "import { deep2 } from \"../deep2/impl\";",
      "import type { Shared } from \"../shared/types\";",
      "export const f2 = [core, deep2];",
      "export type F2 = Shared;",
    ].join("\n"),
    "cli.ts": [
      "import { f1 } from \"./feature1/f\";",
      "import { f2 } from \"./feature2/f\";",
      "import { core } from \"./lib/core\";",
      "export const cli = [f1, f2, core];",
    ].join("\n"),
  };
}

function edgeCaseProject(): Record<string, string> {
  const symbols = Array.from({ length: 20 }, (_, i) => `s${i}`);
  return {
    "cohesive/a.ts": "import { b } from \"./b\";\nimport { c } from \"./c\";\nexport const a = [b, c];\n",
    "cohesive/b.ts": "export const b = 1;\n",
    "cohesive/c.ts": "export const c = 1;\n",
    "moderate/a.ts": "import { b } from \"./b\";\nimport { ext } from \"../ext/e\";\nexport const a = [b, ext];\n",
    "moderate/b.ts": "export const b = 1;\n",
    "ext/e.ts": "export const ext = 1;\n",
    "big/m.ts": `${symbols.map((symbol) => `export const ${symbol} = 1;`).join("\n")}\n`,
    "core/f.ts": `import { ${symbols.join(", ")} } from "../big/m";\nexport const f = [${symbols.join(", ")}];\n`,
    "other/o.ts": "import { f } from \"../core/f\";\nexport const o = f;\n",
    "a/x.ts": "export const x = 1;\n",
    "b/y.ts": "export const y = 1;\n",
    "feat/index.ts": "import { x } from \"../a/x\";\nimport { y } from \"../b/y\";\nexport const feat = [x, y];\n",
    "index.ts": "import { x } from \"./a/x\";\nimport { y } from \"./b/y\";\nexport const root = [x, y];\n",
  };
}

function expectDescending(values: number[]): void {
  expect(values).toEqual([...values].sort((a, b) => b - a));
}

describe("force analysis over two bridge hubs", () => {
  let root: string;
  let graph: CodebaseGraph;

  beforeAll(() => {
    root = writeProject(hubProject());
    graph = analyzeProject(root);
  });
  afterAll(() => {
    removeProject(root);
  });

  it("reports both hubs as bridges between every left and right module", () => {
    const bridges = graph.forceAnalysis.bridgeFiles;
    expect(bridges.map((bridge) => bridge.file)).toEqual(["hubA/a.ts", "hubB/b.ts"]);
    for (const bridge of bridges) {
      expect(bridge.connects).toHaveLength(10);
      expect(bridge.role).toBe("Bridge between 10 otherwise-disconnected modules");
    }
    expectDescending(bridges.map((bridge) => bridge.betweenness));
  });

  it("flags the hubs as bridge files and measures their blast radius from the five importers", () => {
    for (const hub of ["hubA/a.ts", "hubB/b.ts"]) {
      const metrics = graph.fileMetrics.get(hub);
      expect(metrics?.isBridge, hub).toBe(true);
      expect(metrics?.blastRadius, hub).toBe(5);
    }
  });

  it("ranks tension files by tension and recommends splitting along the strongest pulls", () => {
    const tension = graph.forceAnalysis.tensionFiles;
    expect(tension).toHaveLength(12);
    expectDescending(tension.map((file) => file.tension));
    const hubA = tension.find((file) => file.file === "hubA/a.ts");
    expect(hubA?.tension).toBe(0.98);
    expect(hubA?.pulledBy).toHaveLength(10);
    expect(hubA?.recommendation).toBe("Split into right1-a.ts and right2-a.ts");
  });

  it("records ripple-zone locality risks and file-scope seams for the hubs", () => {
    const risks = graph.forceAnalysis.localityRisks;
    expectDescending(risks.map((risk) => risk.blastRadius));
    const hubRisk = risks.find((risk) => risk.file === "hubA/a.ts");
    expect(hubRisk).toMatchObject({ kind: "ripple-zone", blastRadius: 5, pulledByModuleCount: 10 });

    const hubSeam = graph.forceAnalysis.seamCandidates.find((seam) => seam.target === "hubA/a.ts");
    expect(hubSeam).toMatchObject({ scope: "file", fanIn: 5, dependentModules: 10 });
  });

  it("summarizes the imbalance counts", () => {
    expect(graph.forceAnalysis.summary).toBe("12 tension file(s) need splitting. 7 locality risk(s).");
  });
});

describe("force analysis edge cases", () => {
  let root: string;
  let graph: CodebaseGraph;

  beforeAll(() => {
    root = writeProject(edgeCaseProject());
    graph = analyzeProject(root);
  });
  afterAll(() => {
    removeProject(root);
  });

  it("grades a module by how much of its dependency traffic stays inside it", () => {
    const verdicts = new Map(graph.forceAnalysis.moduleCohesion.map((module) => [module.path, module.verdict]));
    expect(verdicts.get("cohesive/")).toBe("COHESIVE");
    expect(verdicts.get("moderate/")).toBe("MODERATE");
  });

  it("does not report a file whose pulls are dominated by a single module as under tension", () => {
    expect(graph.forceAnalysis.tensionFiles.map((file) => file.file)).not.toContain("core/f.ts");
    expect(graph.fileMetrics.get("core/f.ts")).toMatchObject({ fanIn: 1, fanOut: 1, tension: 0 });
  });

  it("recommends splitting a nested index file but not the root entry point", () => {
    const recommendations = new Map(graph.forceAnalysis.tensionFiles.map((file) => [file.file, file.recommendation]));
    expect(recommendations.get("feat/index.ts")).toBe("Split into a-index.ts and b-index.ts");
    expect(recommendations.get("index.ts")).toBe("Entry point — split not recommended (CLI/app entry point)");
  });
});

describe("force analysis over a modular project", () => {
  let root: string;
  let graph: CodebaseGraph;

  beforeAll(() => {
    root = writeProject(modularProject());
    graph = analyzeProject(root);
  });
  afterAll(() => {
    removeProject(root);
  });

  it("labels a multi-file module with only outward dependencies a junk drawer and the rest leaves", () => {
    const verdicts = new Map(graph.forceAnalysis.moduleCohesion.map((module) => [module.path, module.verdict]));
    expect(verdicts.get("junk/")).toBe("JUNK_DRAWER");
    expect(verdicts.get("lib/")).toBe("LEAF");
    expect(verdicts.get("shallow/")).toBe("LEAF");
  });

  it("offers the dependency-free, widely used lib module for extraction", () => {
    expect(graph.forceAnalysis.extractionCandidates).toEqual([
      {
        target: "lib/",
        escapeVelocity: 0.63,
        internalDeps: 0,
        externalDeps: 0,
        dependedByModules: 5,
        recommendation: "Extract to standalone package — 0 deps on host codebase",
      },
    ]);
  });

  it("lists shallow modules with the most exports per file first", () => {
    const shallow = graph.forceAnalysis.shallowModules;
    expect(shallow.map((module) => module.module)).toEqual(["shallow/", "feature1/", "feature2/"]);
    expect(shallow[0]).toEqual({
      module: "shallow/",
      files: 1,
      exports: 5,
      exportsPerFile: 5,
      cohesion: 0,
      locPerExport: 1.6,
      evidence: "5 exports across 1 file(s), 1.6 LOC/export, cohesion 0.00",
    });
  });

  it("lists deep modules with the most code behind each export first", () => {
    const deep = graph.forceAnalysis.deepModules;
    expect(deep.map((module) => module.module)).toEqual(["deep1/", "deep2/"]);
    expect(deep[0]).toEqual({
      module: "deep1/",
      files: 1,
      exports: 1,
      exportsPerFile: 1,
      locPerExport: 61,
      dependedByModules: 2,
      evidence: "1 exports hide 61 LOC across 1 file(s); reused by 2 module(s)",
    });
  });

  it("does not recommend splitting type hubs or entry points", () => {
    const byFile = new Map(graph.forceAnalysis.tensionFiles.map((file) => [file.file, file.recommendation]));
    expect(byFile.get("shared/types.ts")).toBe("Type hub — split not recommended (design-intentional shared types)");
    expect(byFile.get("cli.ts")).toBe("Entry point — split not recommended (CLI/app entry point)");
    expect(byFile.get("feature1/f.ts")).toBe("Split into lib-f.ts and deep1-f.ts");
  });

  it("ranks seams by dependent modules then fan-in, mixing file and module scope", () => {
    const seams = graph.forceAnalysis.seamCandidates;
    expect(seams.slice(0, 2).map((seam) => [seam.target, seam.scope])).toEqual([
      ["lib/core.ts", "file"],
      ["lib/", "module"],
    ]);
    const keys = seams.map((seam) => seam.dependentModules * 1000 + seam.fanIn);
    expectDescending(keys);
  });

  it("classifies locality risks as ripple zones or concept spread", () => {
    const kinds = new Map(graph.forceAnalysis.localityRisks.map((risk) => [risk.file, risk.kind]));
    expect(kinds.get("lib/core.ts")).toBe("ripple-zone");
    expect(kinds.get("feature1/f.ts")).toBe("concept-spread");
    expectDescending(graph.forceAnalysis.localityRisks.map((risk) => risk.blastRadius));
  });

  it("summarizes every non-empty force in a fixed order", () => {
    expect(graph.forceAnalysis.summary).toBe(
      "1 junk-drawer module(s) (junk/). 10 tension file(s) need splitting. lib/ ready for extraction. 3 shallow module candidate(s). 6 locality risk(s).",
    );
  });

  it("groups modules into cloud groups ordered by importance with distinct colors", () => {
    const names = graph.groups.map((group) => group.name);
    expect(names).toContain("root");
    expect(new Set(graph.groups.map((group) => group.color)).size).toBe(graph.groups.length);
    expectDescending(graph.groups.map((group) => group.importance));
  });
});
