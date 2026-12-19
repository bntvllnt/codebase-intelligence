import { afterEach, describe, expect, it } from "vitest";
import { runCheck } from "../../src/rules/check.js";
import type { CodebaseIntelligenceConfig } from "../../src/types/index.js";
import { analyzeProject } from "../helpers/analyze-project.js";
import { cleanupTempDirs, createProject, type CheckFinding } from "../helpers/check-project.js";

afterEach(cleanupTempDirs);

const RULES: CodebaseIntelligenceConfig["rules"] = {
  "no-unused-deps": "warn",
  "no-dead-exports": "off",
  "no-dead-files": "off",
};

function depFindings(files: Record<string, string>, config: CodebaseIntelligenceConfig = {}): CheckFinding[] {
  const dir = createProject(files, { ...config, rules: { ...RULES, ...config.rules } });
  return runCheck(analyzeProject(dir), dir).findings.filter((finding) => finding.ruleId === "no-unused-deps");
}

function evidenceOf(finding: CheckFinding): string[] {
  return finding.evidence ?? [];
}

function brief(findings: readonly CheckFinding[]): string[] {
  return findings.map((finding) => `${finding.kind} ${finding.file}:${String(finding.line)} ${finding.message}`);
}

const MANIFEST = JSON.stringify(
  {
    name: "app",
    main: "./src/server.ts",
    dependencies: {
      "used-lib": "1.0.0",
      "unused-lib": "1.0.0",
      "types-only-lib": "1.0.0",
      "named-types-lib": "1.0.0",
      "test-only-lib": "1.0.0",
      "@scope/pkg": "1.0.0",
      "ignored-lib": "1.0.0",
      "dyn-lib": "1.0.0",
      "eq-lib": "1.0.0",
      "reexport-lib": "1.0.0",
      "import-type-lib": "1.0.0",
      "required-lib": "1.0.0",
    },
    optionalDependencies: { "opt-unused": "1.0.0" },
    peerDependencies: { "peer-lib": "1.0.0" },
    devDependencies: {
      "dev-runtime": "1.0.0",
      "dev-test-only": "1.0.0",
      "dev-types": "1.0.0",
      "dev-unused": "1.0.0",
    },
  },
  null,
  2,
);

const SERVER = [
  'import { readFileSync } from "node:fs";',
  'import path from "path";',
  'import { used } from "used-lib";',
  'import { sub } from "@scope/pkg/sub/deep";',
  'import type { OnlyType } from "types-only-lib";',
  'import { type NamedType } from "named-types-lib";',
  'import { devRuntime } from "dev-runtime";',
  'import type { DevType } from "dev-types";',
  'import "unlisted-side-effect";',
  'import { local } from "./helpers.js";',
  'import { aliased } from "#internal/alias";',
  'import eq = require("eq-lib");',
  'export * from "reexport-lib";',
  'export type { Tx } from "type-reexport-lib";',
  'export { type Ty } from "named-type-reexport-lib";',
  "",
  'export type Imported = import("import-type-lib").Shape;',
  'export const lazy = (): Promise<unknown> => import("dyn-lib");',
  'export const sync = require("required-lib");',
  'export const unlistedRequire = require("unlisted-require");',
  'export const dynamicName = (name: string): unknown => require(name);',
  "export const noArgs = require();",
  "export const dynamicNoArgs = (): unknown => import();",
  "export const templated = require(`template-lib`);",
  'export const relative = import("./helpers.js");',
  "export const all = [readFileSync, path, used, sub, devRuntime, aliased, eq, local];",
  "export type { OnlyType, NamedType, DevType };",
  "",
].join("\n");

const BASE_FILES: Record<string, string> = {
  "package.json": MANIFEST,
  "src/server.ts": SERVER,
  "src/helpers.ts": "export const local = 1;\n",
  "src/server.test.ts": [
    'import { testOnly } from "test-only-lib";',
    'import { devTestOnly } from "dev-test-only";',
    'import { local } from "./helpers.js";',
    "export const checks = [testOnly, devTestOnly, local];",
    "",
  ].join("\n"),
};

describe("no-unused-deps", () => {
  it("reports declared dependencies that nothing imports", () => {
    const findings = depFindings(BASE_FILES);
    const unused = findings.filter((finding) => finding.kind === "unused-dependency");

    expect(unused.map((finding) => finding.message)).toEqual([
      "Unused dependency: unused-lib",
      "Unused dependency: ignored-lib",
      "Unused dependency: opt-unused",
    ]);
    expect(unused[0]).toMatchObject({
      file: "package.json",
      severity: "warn",
      confidence: "medium",
      evidence: ["package=.", "declaredIn=dependencies", "imports=0"],
    });
    expect(unused[2].evidence).toContain("declaredIn=optionalDependencies");
  });

  it("points each finding at the line where the package is declared", () => {
    const findings = depFindings(BASE_FILES);
    const lines = MANIFEST.split("\n");
    for (const finding of findings.filter((entry) => entry.file === "package.json")) {
      const name = /: ([^ ]+)$/.exec(finding.message)?.[1] ?? "";
      expect(lines[finding.line - 1]).toContain(`"${name}"`);
    }
  });

  it("skips packages listed in ignore.dependencies", () => {
    const findings = depFindings(BASE_FILES, { ignore: { dependencies: ["ignored-lib", "unlisted-side-effect"] } });
    const messages = findings.map((finding) => finding.message);

    expect(messages).not.toContain("Unused dependency: ignored-lib");
    expect(messages).not.toContain("Unlisted dependency import: unlisted-side-effect");
    expect(messages).toContain("Unused dependency: unused-lib");
  });

  it("reports dependencies that are only used as types or only from tests", () => {
    const findings = depFindings(BASE_FILES);

    expect(findings.filter((finding) => finding.kind === "type-only-dependency").map((finding) => finding.message)).toEqual([
      "Dependency is only used as types: types-only-lib",
      "Dependency is only used as types: named-types-lib",
      "Dependency is only used as types: import-type-lib",
    ]);
    const testOnly = findings.filter((finding) => finding.kind === "test-only-dependency");
    expect(testOnly.map((finding) => finding.message)).toEqual(["Dependency is only used from tests: test-only-lib"]);
    expect(testOnly[0].evidence).toEqual([
      "package=.",
      "declaredIn=dependencies",
      "usedIn=src/server.test.ts:1:runtime",
    ]);
  });

  it("treats export-from and import() types as uses, and leaves used packages alone", () => {
    const messages = depFindings(BASE_FILES).map((finding) => finding.message);

    for (const name of ["used-lib", "@scope/pkg", "dyn-lib", "eq-lib", "reexport-lib", "required-lib"]) {
      expect(messages.join("\n")).not.toContain(`: ${name}`);
    }
    expect(messages).toContain("Dependency is only used as types: import-type-lib");
  });

  it("reports a runtime import of a devDependency, not a test-only or type-only one", () => {
    const findings = depFindings(BASE_FILES);
    const runtimeDev = findings.filter((finding) => finding.kind === "runtime-dev-dependency");

    expect(runtimeDev.map((finding) => finding.message)).toEqual([
      "Runtime import is declared in devDependencies: dev-runtime",
    ]);
    expect(runtimeDev[0]).toMatchObject({ confidence: "high" });
    expect(runtimeDev[0].evidence).toEqual([
      "package=.",
      "declaredIn=devDependencies",
      "usedIn=src/server.ts:7:runtime",
    ]);
    const messages = findings.map((finding) => finding.message).join("\n");
    expect(messages).not.toContain("dev-types");
    expect(messages).not.toContain("dev-test-only");
    expect(messages).not.toContain("dev-unused");
    expect(messages).not.toContain("peer-lib");
  });

  it("reports imports of packages that no manifest declares, ignoring built-ins, relative and alias specifiers", () => {
    const findings = depFindings(BASE_FILES);
    const unlisted = findings.filter((finding) => finding.kind === "unlisted-dependency");

    expect(unlisted.map((finding) => finding.message)).toEqual([
      "Unlisted dependency import: unlisted-side-effect",
      "Unlisted dependency import: type-reexport-lib",
      "Unlisted dependency import: named-type-reexport-lib",
      "Unlisted dependency import: unlisted-require",
      "Unlisted dependency import: template-lib",
    ]);
    expect(unlisted.every((finding) => finding.confidence === "high" && finding.file === "src/server.ts")).toBe(true);
    const sideEffect = unlisted.find((finding) => finding.message.endsWith("unlisted-side-effect"));
    expect(sideEffect?.evidence).toEqual(["package=.", "specifier=unlisted-side-effect", "declared=false"]);
    expect(sideEffect?.line).toBe(9);
  });

  it("attributes imports to the nearest package.json and honours a package's own name", () => {
    const findings = depFindings({
      ...BASE_FILES,
      "packages/sub/package.json": JSON.stringify({ name: "sub", dependencies: { "sub-dep": "1.0.0", "sub-unused": "1.0.0" } }),
      "packages/sub/src/index.ts": [
        'import { dep } from "sub-dep";',
        'import { used } from "used-lib";',
        'import { self } from "sub/self";',
        "export const all = [dep, used, self];",
        "",
      ].join("\n"),
    });
    const sub = findings.filter((finding) => evidenceOf(finding).includes("package=packages/sub") || finding.file.startsWith("packages/sub"));

    expect(brief(sub)).toEqual([
      expect.stringMatching(/^unused-dependency packages\/sub\/package\.json:\d+ Unused dependency: sub-unused$/),
      "unlisted-dependency packages/sub/src/index.ts:2 Unlisted dependency import: used-lib",
    ]);
    expect(sub[0].evidence).toEqual(["package=packages/sub", "declaredIn=dependencies", "imports=0"]);
  });

  it("falls back to the root manifest when a nested package.json is unreadable", () => {
    const findings = depFindings({
      ...BASE_FILES,
      "packages/broken/package.json": "{ not json",
      "packages/broken/index.ts": 'import { b } from "broken-only-lib";\nexport const all = [b];\n',
      "packages/array/package.json": "[]",
      "packages/array/index.ts": 'import { a } from "array-only-lib";\nexport const all = [a];\n',
    });
    const unlisted = findings.filter((finding) => finding.kind === "unlisted-dependency" && finding.file.startsWith("packages/"));

    expect(unlisted.map((finding) => `${finding.file} ${finding.message}`)).toEqual([
      "packages/array/index.ts Unlisted dependency import: array-only-lib",
      "packages/broken/index.ts Unlisted dependency import: broken-only-lib",
    ]);
    expect(unlisted.every((finding) => evidenceOf(finding)[0] === "package=.")).toBe(true);
  });

  it("treats a project without package.json as an empty manifest", () => {
    const findings = depFindings({ "src/a.ts": 'import { x } from "somewhere";\nimport { y } from "node:path";\nexport const all = [x, y];\n' });

    expect(brief(findings)).toEqual(["unlisted-dependency src/a.ts:1 Unlisted dependency import: somewhere"]);
    expect(evidenceOf(findings[0])[0]).toBe("package=.");
  });

  it("stays silent when every dependency is used and declared", () => {
    const findings = depFindings({
      "package.json": JSON.stringify({ name: "ok", dependencies: { "used-lib": "1.0.0" }, devDependencies: { tool: "1.0.0" } }),
      "src/a.ts": 'import { used } from "used-lib";\nexport const a = used;\n',
      "src/a.test.ts": 'import { tool } from "tool";\nexport const t = tool;\n',
    });
    expect(findings).toEqual([]);
  });

  it("is off unless enabled", () => {
    const dir = createProject(BASE_FILES, {});
    const result = runCheck(analyzeProject(dir), dir);
    expect(result.findings.filter((finding) => finding.ruleId === "no-unused-deps")).toEqual([]);
  });
});
