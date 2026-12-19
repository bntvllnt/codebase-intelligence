import { afterEach, describe, expect, it } from "vitest";
import { analyzeProject } from "../helpers/analyze-project.js";
import { removeProject, writeProject } from "../helpers/temp-project.js";
import { fileMetricsOf } from "./cache-shapes.js";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) removeProject(root);
});

describe("fileMetricsOf", () => {
  it("returns the pipeline's metrics for an analyzed file and fails loudly for a file it never saw", () => {
    const root = writeProject({ "src/a.ts": "export const a = 1;\n" });
    roots.push(root);
    const graph = analyzeProject(root);

    expect(fileMetricsOf(graph, "src/a.ts").totalExports).toBe(1);
    expect(() => fileMetricsOf(graph, "src/missing.ts")).toThrow("no metrics for src/missing.ts");
  });
});
