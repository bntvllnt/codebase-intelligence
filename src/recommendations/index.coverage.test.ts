import { afterEach, describe, expect, it } from "vitest";
import { buildRepoGraph } from "../../tests/helpers/analyze-project.js";
import { createTempRepo, removeTempRepos } from "../../tests/helpers/temp-repo.js";
import type { ArchitectureRecommendation } from "./index.js";
import { computeArchitectureRecommendations } from "./index.js";

afterEach(() => {
  removeTempRepos();
});

function recommendationOf(items: ArchitectureRecommendation[], id: string): ArchitectureRecommendation {
  const found = items.find((item) => item.id === id);
  if (!found) throw new Error(`missing recommendation ${id}`);
  return found;
}

describe("computeArchitectureRecommendations on repositories built for one force", () => {
  it("names the seam of the repository root module `root` and keeps the id stable", () => {
    const repo = createTempRepo(
      {
        "rootfile.ts": "export const top = 1;\n",
        "a/p.ts": 'import { top } from "../rootfile.js";\nexport const p = top;\n',
        "b/q.ts": 'import { top } from "../rootfile.js";\nexport const q = top;\n',
      },
      { git: false },
    );
    const graph = buildRepoGraph(repo.dir);

    const result = computeArchitectureRecommendations(graph);

    const seam = recommendationOf(result.recommendations, "arch:add-seam:root");
    expect(seam.kind).toBe("add-seam");
    expect(seam.title).toBe("Formalize . as an explicit interface seam");
    expect(seam.affectedFiles).toEqual(["rootfile.ts"]);
    expect(seam.evidence).toContain("fanIn=2");
  });

  it("adds ten points to the locality score of a bridge file", () => {
    const repo = createTempRepo(
      {
        "a/a1.ts": 'import { h } from "../hub/hub.js";\nexport const a1 = h;\n',
        "a/a2.ts": 'import { h } from "../hub/hub.js";\nexport const a2 = h;\n',
        "hub/hub.ts": 'import { c1 } from "../c/c1.js";\nimport { c2 } from "../c/c2.js";\nexport const h = c1 + c2;\n',
        "c/c1.ts": "export const c1 = 1;\n",
        "c/c2.ts": "export const c2 = 2;\n",
      },
      { git: false },
    );
    const graph = buildRepoGraph(repo.dir);
    const risk = graph.forceAnalysis.localityRisks.find((item) => item.file === "hub/hub.ts");
    if (!risk) throw new Error("the hub is expected to be a locality risk");

    const result = computeArchitectureRecommendations(graph);

    expect(risk.isBridge).toBe(true);
    const locality = recommendationOf(result.recommendations, "arch:improve-locality:hub-hub-ts");
    expect(locality.score).toBe(risk.tension * 40 + risk.blastRadius + 10);
    expect(locality.evidence).toContain("bridge=true");
  });

  it("reports no top recommendation when no force finds anything", () => {
    const repo = createTempRepo({ "src/only.ts": "export const only = 1;\n" }, { git: false });
    const graph = buildRepoGraph(repo.dir);

    const result = computeArchitectureRecommendations(graph);

    expect(result.recommendations).toEqual([]);
    expect(result.summary).toBe("0 architecture recommendation(s); top none.");
  });
});
