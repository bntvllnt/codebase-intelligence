import path from "path";
import { describe, expect, it } from "vitest";
import { parseCodebase } from "../../src/parser/index.js";

const SRC = path.resolve(__dirname, "../../src");

function externalImportSpecifiers(moduleDir: string): string[] {
  return parseCodebase(path.join(SRC, moduleDir))
    .filter((file) => !file.isTestFile)
    .flatMap((file) => file.imports.map((imp) => imp.from));
}

describe("declared module boundaries", () => {
  it("analyzer does not import from the parser", () => {
    const specifiers = externalImportSpecifiers("analyzer");
    expect(specifiers.length).toBeGreaterThan(0);
    expect(specifiers.filter((from) => from.startsWith("../parser/"))).toEqual([]);
  });

  it("persistence does not import from the parser", () => {
    const specifiers = externalImportSpecifiers("persistence");
    expect(specifiers.length).toBeGreaterThan(0);
    expect(specifiers.filter((from) => from.startsWith("../parser/"))).toEqual([]);
  });
});
