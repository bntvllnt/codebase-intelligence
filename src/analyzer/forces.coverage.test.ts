import { afterEach, describe, expect, it } from "vitest";
import { buildRepoGraph } from "../../tests/helpers/analyze-project.js";
import { createTempRepo, removeTempRepos } from "../../tests/helpers/temp-repo.js";
import { computeGroups } from "./modules.js";

afterEach(() => {
  removeTempRepos();
});

function testSupportRepo(): ReturnType<typeof buildRepoGraph> {
  const repo = createTempRepo(
    {
      "src/__tests__/helper.ts": "export const helperOne = 1;\nexport const helperTwo = 2;\n",
      "src/x/x.ts": 'import { helperOne } from "../__tests__/helper.js";\nexport const x = helperOne;\n',
      "src/y/y.ts": 'import { helperTwo } from "../__tests__/helper.js";\nexport const y = helperTwo;\n',
    },
    { git: false },
  );
  return buildRepoGraph(repo.dir);
}

describe("force analysis of a module made only of test files", () => {
  it("classifies it as a leaf, because it has no production file", () => {
    const { forceAnalysis } = testSupportRepo();

    const testModule = forceAnalysis.moduleCohesion.find((module) => module.path === "src/__tests__/");

    expect(testModule?.verdict).toBe("LEAF");
  });

  it("does not offer it as a shallow, deep or module-level seam candidate even when two modules depend on it", () => {
    const graph = testSupportRepo();
    const { forceAnalysis } = graph;

    expect(graph.moduleMetrics.get("src/__tests__/")?.dependedBy).toHaveLength(2);
    expect(forceAnalysis.shallowModules.map((item) => item.module)).not.toContain("src/__tests__/");
    expect(forceAnalysis.deepModules.map((item) => item.module)).not.toContain("src/__tests__/");
    expect(forceAnalysis.seamCandidates.filter((item) => item.scope === "module").map((item) => item.target)).not.toContain("src/__tests__/");
  });
});

describe("computeGroups with metrics that are missing for a file", () => {
  it("counts the file and its lines but adds no importance or fan counts for it", () => {
    const { nodes, fileMetrics } = testSupportRepo();
    const fileNodes = nodes.filter((node) => node.type === "file");
    const helperId = "src/__tests__/helper.ts";
    const withoutHelper = new Map([...fileMetrics].filter(([file]) => file !== helperId));

    const complete = computeGroups(fileNodes, fileMetrics);
    const partial = computeGroups(fileNodes, withoutHelper);

    const totalOf = (groups: typeof complete, key: "files" | "loc" | "fanIn" | "fanOut"): number => groups.reduce((sum, group) => sum + group[key], 0);
    const helperMetrics = fileMetrics.get(helperId);
    expect(totalOf(partial, "files")).toBe(totalOf(complete, "files"));
    expect(totalOf(partial, "loc")).toBe(totalOf(complete, "loc"));
    expect(totalOf(partial, "fanIn")).toBe(totalOf(complete, "fanIn") - (helperMetrics?.fanIn ?? 0));
    expect(totalOf(partial, "fanOut")).toBe(totalOf(complete, "fanOut") - (helperMetrics?.fanOut ?? 0));
    expect(helperMetrics?.fanIn).toBe(2);
  });
});
