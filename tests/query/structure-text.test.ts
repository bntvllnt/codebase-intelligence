import { afterEach, describe, expect, it } from "vitest";
import { loadCodebaseGraph } from "../../src/graph-loader/index.js";
import { operations } from "../../src/operations/index.js";
import { parseOperationInput, runOperation } from "../../src/operations/run.js";
import { createGitRepo, removeTempDirs } from "./git-repo.js";

afterEach(removeTempDirs);

function createCyclicRepo(): string {
  return createGitRepo("cbi-structure-cycle-", {
    "a/one.ts": 'import { two } from "../b/two.js";\nexport const one = two + 1;\n',
    "b/two.ts": 'import { one } from "../a/one.js";\nexport const two = 2;\nexport const back = one;\n',
  });
}

describe("module structure text for a repository with a module cycle", () => {
  it("lists cross-module dependencies and the circular dependency", () => {
    const repo = createCyclicRepo();
    const { graph } = loadCodebaseGraph({ targetPath: repo, cliVersion: "test", force: true, persist: false });
    const parsed = parseOperationInput(operations.moduleStructure, {});
    if (!parsed.ok) throw new Error(parsed.error);

    const result = runOperation(operations.moduleStructure, graph, parsed.data, { rootDir: repo });
    if (!result.ok) throw new Error(result.error);
    const text = operations.moduleStructure.formatText(result.data);

    expect(result.data.circularDeps.length).toBeGreaterThan(0);
    expect(text).toContain("Cross-Module Dependencies (2):");
    expect(text).toContain("a/ → b/ (weight: 1)");
    expect(text).toContain("b/ → a/ (weight: 1)");
    expect(text).toContain(`Circular Dependencies (${result.data.circularDeps.length}):`);
    expect(text).toContain("a/one.ts → b/two.ts → a/one.ts");
  });
});
