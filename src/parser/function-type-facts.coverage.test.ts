import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import ts from "typescript";
import { afterEach, describe, expect, it } from "vitest";
import { analyzeProject } from "../../tests/helpers/analyze-project.js";
import { createTempRepo, removeTempRepos } from "../../tests/helpers/temp-repo.js";
import { functionTypeFactsFromChecker } from "./function-type-facts.js";

const created: string[] = [];

afterEach(() => {
  for (const dir of created.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  removeTempRepos();
});

describe("function type facts for generic functions", () => {
  it("writes constraints and defaults of type parameters into the signature", () => {
    const repo = createTempRepo(
      {
        "src/generic.ts": [
          'export function pick<T extends object, K extends keyof T = keyof T>(value: T, key: K): T[K] { return value[key]; }',
          "export function first<T>(items: T[]): T { return items[0]; }",
        ].join("\n"),
      },
      { git: false },
    );

    const graph = analyzeProject(repo.dir);

    const signatureOf = (name: string): string | undefined => graph.symbolNodes.find((symbol) => symbol.name === name)?.typeFacts?.signature;
    expect(signatureOf("pick")).toBe("pick<T extends object, K extends keyof T = keyof T>(value: T, key: K): T[K]");
    expect(signatureOf("first")).toBe("first<T>(items: T[]): T");
  });
});

describe("functionTypeFactsFromChecker", () => {
  it("returns nothing for a declaration that is not part of any parsed source", () => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "cbi-type-facts-")));
    created.push(dir);
    const file = path.join(dir, "a.ts");
    fs.writeFileSync(file, "export const a = 1;\n");
    const checker = ts.createProgram([file], { noLib: true }).getTypeChecker();
    const synthesized = ts.factory.createFunctionDeclaration(undefined, undefined, "generated", undefined, [], undefined, ts.factory.createBlock([]));

    expect(functionTypeFactsFromChecker("generated", synthesized, checker)).toBeUndefined();
  });
});
