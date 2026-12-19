import { afterAll, describe, expect, it } from "vitest";
import { detectCircularDeps } from "../../src/graph/cycles.js";
import { buildGraph } from "../../src/graph/index.js";
import { parseCodebase } from "../../src/parser/index.js";
import { removeProject, writeProject } from "../helpers/temp-project.js";

const roots: string[] = [];

afterAll(() => {
  roots.forEach(removeProject);
});

function cyclesOf(files: Record<string, string>): string[][] {
  const root = writeProject(files);
  roots.push(root);
  return detectCircularDeps(buildGraph(parseCodebase(root)).graph);
}

function ringProject(size: number): Record<string, string> {
  const files: Record<string, string> = {};
  for (let i = 0; i < size; i++) {
    const next = (i + 1) % size;
    files[`f${i}.ts`] = `import { v${next} } from "./f${next}";\nexport const v${i} = [v${next}];\n`;
  }
  return files;
}

function cliqueProject(size: number): Record<string, string> {
  const files: Record<string, string> = {};
  for (let i = 0; i < size; i++) {
    const others = Array.from({ length: size }, (_, j) => j).filter((j) => j !== i);
    const imports = others.map((j) => `import { v${j} } from "./f${j}";`).join("\n");
    files[`f${i}.ts`] = `${imports}\nexport const v${i} = ${i};\n`;
  }
  return files;
}

describe("circular dependency detection on real projects", () => {
  it("reports an acyclic project as having no cycles", () => {
    expect(cyclesOf({ "a.ts": "import { b } from \"./b\";\nexport const a = b;\n", "b.ts": "export const b = 1;\n" })).toEqual([]);
  });

  it("reports a ring of imports as one cycle that returns to its first file", () => {
    const cycles = cyclesOf(ringProject(4));
    expect(cycles).toEqual([["f0.ts", "f1.ts", "f2.ts", "f3.ts", "f0.ts"]]);
  });

  it("reports a self-contained pair cycle next to unrelated files", () => {
    const cycles = cyclesOf({
      "a.ts": "import { b } from \"./b\";\nexport const a = b;\n",
      "b.ts": "import { a } from \"./a\";\nexport const b = a;\n",
      "c.ts": "export const c = 1;\n",
    });
    expect(cycles).toEqual([["a.ts", "b.ts", "a.ts"]]);
  });

  it("stops at 100 cycles in a densely connected project", () => {
    const cycles = cyclesOf(cliqueProject(15));
    expect(cycles).toHaveLength(100);
    for (const cycle of cycles) {
      expect(cycle[0]).toBe(cycle[cycle.length - 1]);
    }
    expect(new Set(cycles.map((cycle) => cycle.join(">"))).size).toBe(100);
  });
});
