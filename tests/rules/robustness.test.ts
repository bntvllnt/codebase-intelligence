import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { afterEach, describe, expect, it } from "vitest";
import { runCheck } from "../../src/rules/check.js";
import { parseUnifiedDiff } from "../../src/rules/check-filters.js";
import { dependencyUseFromNode } from "../../src/rules/dead-code/dependency-uses.js";
import type { DependencyUse } from "../../src/rules/dead-code/dependency-uses.js";
import { entrypointReason } from "../../src/rules/dead-code/entrypoints.js";
import { collectPackageManifests, groupUsesByManifest } from "../../src/rules/dead-code/manifests.js";
import { collectSourceFacts } from "../../src/rules/dead-code/source-facts.js";
import { runEngineWithSuppressions } from "../../src/rules/engine.js";
import { parseSuppressions } from "../../src/rules/suppressions.js";
import type { CodebaseIntelligenceConfig } from "../../src/types/index.js";
import { analyzeProject } from "../helpers/analyze-project.js";
import { cleanupTempDirs, contextFor, createProject } from "../helpers/check-project.js";

afterEach(cleanupTempDirs);

const COMMENTS_ERROR: CodebaseIntelligenceConfig = { rules: { "no-comments": "error", "no-dead-exports": "off" } };

describe("sources that cannot be read", () => {
  it("skips a file deleted after analysis and still reports the others", () => {
    const dir = createProject(
      { "src/a.ts": "export const a = 1; // note\n", "src/b.ts": "export const b = 1; // note\n" },
      COMMENTS_ERROR,
    );
    const graph = analyzeProject(dir);
    fs.rmSync(path.join(dir, "src/b.ts"));

    const findings = runCheck(graph, dir).findings.filter((finding) => finding.ruleId === "no-comments");

    expect(findings.map((finding) => finding.file)).toEqual(["src/a.ts"]);
  });

  it("keeps the graph-based rules working when the whole project root is gone", () => {
    const dir = createProject({
      "src/a.ts": 'import { b } from "./b.js";\nexport const a = b;\n',
      "src/b.ts": 'import { a } from "./a.js";\nexport const b = a;\n',
    });
    const graph = analyzeProject(dir);
    fs.rmSync(dir, { recursive: true, force: true });

    const result = runCheck(graph, dir);

    expect(result.findings.some((finding) => finding.ruleId === "no-circular-deps")).toBe(true);
  });
});

describe("parseUnifiedDiff", () => {
  it("ignores a hunk header it cannot read and keeps the next valid one", () => {
    const diff = ["+++ b/src/a.ts", "@@ not a hunk header @@", "@@ -1 +3,2 @@", ""].join("\n");

    expect([...parseUnifiedDiff(diff)]).toEqual([["src/a.ts", [{ start: 3, end: 4 }]]]);
  });
});

describe("a ci-ignore-file directive under the diff-file gate", () => {
  const files = {
    "src/c.ts": "// ci-ignore-file no-comments\nexport const c1 = 1; // hidden\n",
  };

  it("is kept when the diff touches the directive line", () => {
    const dir = createProject({ ...files, "change.diff": "+++ b/src/c.ts\n@@ -0,0 +1,1 @@\n" }, COMMENTS_ERROR);

    const result = runCheck(analyzeProject(dir), dir, { diffFile: "change.diff" });

    expect(result.suppressions.map((item) => [item.directive, item.status, item.line])).toEqual([
      ["ci-ignore-file", "active", 1],
    ]);
  });

  it("is dropped when the diff touches only other lines", () => {
    const dir = createProject({ ...files, "change.diff": "+++ b/src/c.ts\n@@ -0,0 +2,1 @@\n" }, COMMENTS_ERROR);

    expect(runCheck(analyzeProject(dir), dir, { diffFile: "change.diff" }).suppressions).toEqual([]);
  });
});

describe("parseSuppressions", () => {
  it("ignores an @expected-unused tag that sits after a closed comment instead of inside a doc block", () => {
    const source = ["/* closed */", "// @expected-unused", "export const lonely = 1;", ""].join("\n");

    expect(parseSuppressions(source, "src/a.ts").directives).toEqual([]);
  });
});

describe("stale suppression order", () => {
  it("lists stale suppressions by file, then line, then directive kind", () => {
    const source = [
      "// ci-ignore-next-line no-comments",
      "export const a = 1;",
      "/** @expected-unused */ // ci-ignore-next-line no-comments",
      "export const b = 2;",
      "",
    ].join("\n");
    const ctx = contextFor({ "src/a.ts": source });

    const { suppressions } = runEngineWithSuppressions(ctx, [], {});

    expect(suppressions.map((item) => [item.line, item.directive, item.status])).toEqual([
      [1, "ci-ignore-next-line", "stale"],
      [3, "@expected-unused", "stale"],
      [3, "ci-ignore-next-line", "stale"],
    ]);
  });
});

describe("no-comments", () => {
  it("keeps JSDoc but reports plain block comments when only block comments are forbidden", () => {
    const dir = createProject(
      { "src/a.ts": "export const first = 1;\n/** docs */\nexport const second = 2;\n/* plain */\nexport const third = 3;\n" },
      { rules: { "no-comments": ["error", { style: "block" }], "no-dead-exports": "off" } },
    );

    const findings = runCheck(analyzeProject(dir), dir).findings.filter((finding) => finding.ruleId === "no-comments");

    expect(findings.map((finding) => finding.line)).toEqual([4]);
  });
});

describe("collectSourceFacts", () => {
  it("parses a project once per rule context and reuses the result", () => {
    const ctx = contextFor({ "src/a.ts": "type Unused = string;\nexport const a = 1;\n" });

    const first = collectSourceFacts(ctx);

    expect(collectSourceFacts(ctx)).toBe(first);
    expect(first.flatMap((facts) => facts.types.map((type) => type.name))).toEqual(["Unused"]);
  });

  it("reads JSX in a .tsx file", () => {
    const ctx = contextFor({
      "src/view.tsx": [
        'import { label } from "label-lib";',
        "export const View = () => <div>{label}</div>;",
        "type Props = { label: string };",
        "",
      ].join("\n"),
    });

    const [facts] = collectSourceFacts(ctx);

    expect(facts.dependencyUses.map((use) => use.packageName)).toEqual(["label-lib"]);
    expect(facts.types.map((type) => type.name)).toEqual(["Props"]);
  });

  it("falls back to the file name to spot a test file when the graph has no metrics for it", () => {
    const ctx = contextFor({
      "src/a.test.ts": 'import { thing } from "test-lib";\nexport const t = thing;\n',
      "src/b.ts": 'import { other } from "app-lib";\nexport const o = other;\n',
    });
    const withoutMetrics = { ...ctx, graph: { ...ctx.graph, fileMetrics: new Map() } };

    const uses = collectSourceFacts(withoutMetrics).flatMap((facts) => facts.dependencyUses);

    expect(uses.map((use) => [use.packageName, use.isTestFile])).toEqual([
      ["test-lib", true],
      ["app-lib", false],
    ]);
  });

  it("counts a string-keyed access on a named owner as a use, and one on a call result as nothing", () => {
    const ctx = contextFor({
      "src/color.ts": [
        "enum Color { Red, Green, Blue }",
        "function pick(): typeof Color { return Color; }",
        'export const red = Color["Red"];',
        'export const green = pick()["Green"];',
        "",
      ].join("\n"),
    });

    const [facts] = collectSourceFacts(ctx);

    expect(facts.members.map((member) => [member.name, member.used])).toEqual([
      ["Red", true],
      ["Green", false],
      ["Blue", false],
    ]);
  });

  it("leaves out a file whose source cannot be read", () => {
    const ctx = contextFor({ "src/a.ts": "type A = string;\n", "src/b.ts": "type B = string;\n" });
    const withoutB = { ...ctx, sourceOf: (file: string) => (file === "src/b.ts" ? null : ctx.sourceOf(file)) };

    expect(collectSourceFacts(withoutB).flatMap((facts) => facts.types.map((type) => type.name))).toEqual(["A"]);
  });
});

describe("dependencyUseFromNode", () => {
  function usesIn(source: string): Array<[string, string, boolean]> {
    const sourceFile = ts.createSourceFile("src/x.ts", source, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS);
    const uses: DependencyUse[] = [];
    const visit = (node: ts.Node): void => {
      const use = dependencyUseFromNode(node, { sourceFile, file: "src/x.ts", isTestFile: false });
      if (use) uses.push(use);
      ts.forEachChild(node, visit);
    };
    visit(sourceFile);
    return uses.map((use) => [use.packageName, use.specifier, use.isTypeOnly]);
  }

  it("reads the package out of every import form and skips the ones that name no package", () => {
    const source = [
      'import "";',
      'import "@scope";',
      'import * as ns from "star-pkg";',
      "import Alias = Outer.Inner;",
      "import broken = require(variable);",
      'import fine = require("req-pkg");',
      "type Bad = import(Foo).Bar;",
      'type Good = import("typed-pkg").Thing;',
      "",
    ].join("\n");

    expect(usesIn(source)).toEqual([
      ["@scope", "@scope", false],
      ["star-pkg", "star-pkg", false],
      ["req-pkg", "req-pkg", false],
      ["typed-pkg", "typed-pkg", true],
    ]);
  });
});

describe("collectPackageManifests", () => {
  it("records line 1 for a dependency whose key is escaped in the file and skips non-string versions", () => {
    const manifest = [
      "{",
      '  "name": "root",',
      '  "dependencies": {',
      '    "@scope\\/pkg": "^1.0.0",',
      '    "numeric": 3,',
      '    "plain": "^2.0.0"',
      "  }",
      "}",
      "",
    ].join("\n");
    const ctx = contextFor({ "package.json": manifest, "src/a.ts": "export const a = 1;\n" });

    const [root] = collectPackageManifests(ctx);

    expect([...root.declarations.values()].map((declaration) => [declaration.name, declaration.line])).toEqual([
      ["@scope/pkg", 1],
      ["plain", 6],
    ]);
  });

  it("gives a manifest without a name a null name", () => {
    const ctx = contextFor({ "package.json": '{ "dependencies": {} }\n', "src/a.ts": "export const a = 1;\n" });

    expect(collectPackageManifests(ctx).map((manifest) => manifest.name)).toEqual([null]);
  });

  it("finishes when a file path is anchored at the filesystem root", () => {
    const ctx = contextFor({ "package.json": '{ "name": "root" }\n', "src/a.ts": "export const a = 1;\n" });

    const manifests = collectPackageManifests({ ...ctx, fileRelPaths: ["/ghost.ts"] });

    expect(manifests.map((manifest) => manifest.name)).toContain("root");
  });
});

describe("groupUsesByManifest", () => {
  it("gives a file to its nearest manifest even when a shallower one is listed after it", () => {
    const ctx = contextFor({
      "package.json": JSON.stringify({ name: "root" }),
      "packages/package.json": JSON.stringify({ name: "packages" }),
      "packages/a/package.json": JSON.stringify({ name: "a" }),
      "packages/a/src/x.ts": 'import { thing } from "near-lib";\nexport const x = thing;\n',
    });
    const manifests = collectPackageManifests(ctx);
    const uses = collectSourceFacts(ctx).flatMap((facts) => facts.dependencyUses);

    const grouped = groupUsesByManifest(uses, manifests);

    expect(manifests.map((manifest) => manifest.relPath)).toEqual([
      "package.json",
      "packages/a/package.json",
      "packages/package.json",
    ]);
    expect([...grouped].map(([manifest, packages]) => [manifest.relPath, [...packages.keys()]])).toEqual([
      ["packages/a/package.json", ["near-lib"]],
    ]);
  });
});

describe("no-unused-deps on a workspace package", () => {
  it("reports a dependency of a package that imports nothing external", () => {
    const dir = createProject(
      {
        "package.json": JSON.stringify({ name: "root", dependencies: { "used-lib": "1.0.0" } }),
        "src/app.ts": 'import { used } from "used-lib";\nexport const app = used;\n',
        "packages/lib/package.json": JSON.stringify({ name: "lib", dependencies: { "orphan-dep": "1.0.0" } }),
        "packages/lib/src/x.ts": "export const x = 1;\n",
      },
      { rules: { "no-unused-deps": "warn", "no-dead-exports": "off", "no-dead-files": "off" } },
    );

    const findings = runCheck(analyzeProject(dir), dir).findings.filter((finding) => finding.ruleId === "no-unused-deps");

    expect(findings.map((finding) => `${finding.file} ${finding.message}`)).toEqual([
      "packages/lib/package.json Unused dependency: orphan-dep",
    ]);
  });
});

describe("entrypointReason", () => {
  it("names a package entrypoint even when its recorded reason is empty", () => {
    const ctx = contextFor({ "src/a.ts": "export const a = 1;\n" });
    const metrics = ctx.graph.fileMetrics.get("src/a.ts");
    if (!metrics) throw new Error("fixture file has no metrics");

    expect(entrypointReason(ctx, "src/a.ts", { ...metrics, isPackageEntrypoint: true, packageEntrypointReason: "" })).toBe(
      "package entrypoint",
    );
  });
});

describe("dead-code member scanning", () => {
  it("handles constructors, static blocks, computed names and computed enum members", () => {
    const dir = createProject(
      {
        "src/a.ts": [
          "enum Mode {",
          '  ["on"] = 1,',
          "  Off = 2,",
          "}",
          "export class Box {",
          "  static count = 0;",
          "  static {",
          "    Box.count = 1;",
          "  }",
          "  private hidden = 1;",
          "  #secret = 2;",
          "  constructor() {}",
          "  [Symbol.iterator](): Iterator<number> {",
          "    return [this.#secret][Symbol.iterator]();",
          "  }",
          "}",
          "export const mode = Mode.Off;",
          "",
        ].join("\n"),
      },
      { rules: { "no-unused-members": "warn", "no-dead-exports": "off", "no-dead-files": "off" } },
    );

    const findings = runCheck(analyzeProject(dir), dir).findings.filter((finding) => finding.ruleId === "no-unused-members");

    expect(findings.map((finding) => finding.message)).toEqual(["Unused private class member: Box.hidden"]);
  });
});
