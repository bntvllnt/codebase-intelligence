import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import ts from "typescript";
import { afterEach, describe, expect, it } from "vitest";
import { extractExports } from "./extract-exports.js";

const created: string[] = [];

interface BuiltProgram {
  checker: ts.TypeChecker;
  sourceFile: (name: string) => ts.SourceFile;
}

function build(files: Record<string, string>): BuiltProgram {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "cbi-exports-")));
  created.push(dir);
  const roots = Object.entries(files).map(([name, text]) => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, text);
    return file;
  });
  const program = ts.createProgram(roots, { noLib: true, target: ts.ScriptTarget.ES2022 });
  return {
    checker: program.getTypeChecker(),
    sourceFile: (name) => {
      const found = program.getSourceFile(path.join(dir, name));
      if (!found) throw new Error(`missing source file ${name}`);
      return found;
    },
  };
}

afterEach(() => {
  for (const dir of created.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("extractExports", () => {
  it("finds no exports in a script file that has no import or export", () => {
    const { checker, sourceFile } = build({
      "script.ts": "const local = 1;\nfunction helper(): number { return local; }\n",
      "module.ts": "export const shared = 1;\n",
    });

    expect(extractExports(sourceFile("script.ts"), checker)).toEqual([]);
    expect(extractExports(sourceFile("module.ts"), checker).map((item) => item.name)).toEqual(["shared"]);
  });
});
