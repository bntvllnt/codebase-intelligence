import { afterEach, describe, expect, it } from "vitest";
import { computeBoundaries } from "../../src/boundaries/index.js";
import type { BoundariesConfig } from "../../src/types/index.js";
import { analyzeProject } from "../helpers/analyze-project.js";
import { cleanupTempDirs, createProject } from "../helpers/check-project.js";

afterEach(cleanupTempDirs);

const ZONES: BoundariesConfig["zones"] = [
  { name: "ui", patterns: ["src/ui/**"] },
  { name: "data", patterns: ["src/data/**"] },
];

function violationsOf(files: Record<string, string>, rules: BoundariesConfig["rules"]): ReturnType<typeof computeBoundaries> {
  return computeBoundaries(analyzeProject(createProject(files)), { config: { zones: ZONES, rules } });
}

describe("computeBoundaries rule edge cases", () => {
  it("lets a zone import its own files even when the rule forbids everything", () => {
    const result = violationsOf(
      {
        "src/ui/a.ts": 'import { b } from "./b.js";\nexport const a = b;\n',
        "src/ui/b.ts": "export const b = 1;\n",
      },
      [{ from: "ui", forbid: ["*"] }],
    );

    expect(result.violations).toEqual([]);
    expect(result.verdict).toBe("pass");
  });

  it("lists every imported symbol, sorted, on the violation", () => {
    const result = violationsOf(
      {
        "src/ui/page.ts": 'import { zeta, alpha } from "../data/store.js";\nexport const page = [zeta, alpha];\n',
        "src/data/store.ts": "export const zeta = 1;\nexport const alpha = 2;\n",
      },
      [{ from: "ui", forbid: ["data"] }],
    );

    expect(result.violations).toHaveLength(1);
    expect(result.violations[0]).toMatchObject({
      kind: "forbidden-edge",
      ruleId: "ui:forbid:data",
      symbols: ["alpha", "zeta"],
    });
    expect(result.violations[0].evidence).toContain("symbols=zeta,alpha");
  });

  it("reports a side-effect import with a wildcard symbol in its evidence", () => {
    const result = violationsOf(
      {
        "src/ui/page.ts": 'import "../data/store.js";\nexport const page = 1;\n',
        "src/data/store.ts": "export const store = 1;\n",
      },
      [{ from: "ui", forbid: ["data"] }],
    );

    expect(result.violations).toHaveLength(1);
    expect(result.violations[0].symbols).toEqual([]);
    expect(result.violations[0].evidence).toContain("symbols=*");
  });
});
