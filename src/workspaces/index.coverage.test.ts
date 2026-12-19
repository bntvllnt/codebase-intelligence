import { afterEach, describe, expect, it } from "vitest";
import { buildRepoGraph } from "../../tests/helpers/analyze-project.js";
import { createTempRepo, removeTempRepos } from "../../tests/helpers/temp-repo.js";
import { computeWorkspaces } from "./index.js";

afterEach(() => {
  removeTempRepos();
});

describe("computeWorkspaces cross-package cycles", () => {
  it("counts a cycle between a package and the repository root as crossing packages", () => {
    const repo = createTempRepo({
      "package.json": JSON.stringify({ name: "mono", private: true }),
      "index.ts": 'import { main } from "./packages/app/src/main.js";\nexport const root = main;\n',
      "packages/app/package.json": JSON.stringify({ name: "@mono/app" }),
      "packages/app/src/main.ts": 'import { root } from "../../../index.js";\nexport const main = 1;\nexport const again = root;\n',
    });
    const graph = buildRepoGraph(repo.dir);

    const result = computeWorkspaces(graph, repo.dir, { base: "HEAD" });

    expect(result.crossPackageCycles).toHaveLength(1);
    expect([...new Set(result.crossPackageCycles[0])].sort()).toEqual(["index.ts", "packages/app/src/main.ts"]);
    expect(result.summary).toContain("1 cross-package cycle(s)");
  });
});
