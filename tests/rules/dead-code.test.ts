import { afterEach, describe, expect, it } from "vitest";
import { runCheck } from "../../src/rules/check.js";
import type { CodebaseIntelligenceConfig } from "../../src/types/index.js";
import { analyzeProject } from "../helpers/analyze-project.js";
import { cleanupTempDirs, createProject, type CheckFinding } from "../helpers/check-project.js";

afterEach(cleanupTempDirs);

type DeadCodeRule = "no-dead-files" | "no-unused-types" | "no-unused-members";

function findingsOf(
  rule: DeadCodeRule,
  files: Record<string, string>,
  config: CodebaseIntelligenceConfig = {},
): CheckFinding[] {
  const dir = createProject(files, {
    ...config,
    rules: { "no-dead-exports": "off", [rule]: "warn", ...config.rules },
  });
  return runCheck(analyzeProject(dir), dir).findings.filter((finding) => finding.ruleId === rule);
}

function where(findings: readonly CheckFinding[]): string[] {
  return findings.map((finding) => `${finding.file}:${String(finding.line)}:${String(finding.column)} ${finding.message}`);
}

const NOTHING = "export const value = 1;\n";

describe("no-dead-files", () => {
  const files: Record<string, string> = {
    "package.json": JSON.stringify({ name: "proj", bin: { proj: "./src/bin.ts" } }),
    "src/bin.ts": 'import { used } from "./used.js";\nexport const run = used;\n',
    "src/used.ts": "export const used = 1;\n",
    "src/orphan.ts": NOTHING,
    "src/orphan-importer.ts": 'import { used } from "./used.js";\nexport const again = used;\n',
    "src/index.ts": NOTHING,
    "src/main.ts": NOTHING,
    "src/cli.ts": NOTHING,
    "lib/main.ts": NOTHING,
    "lib/index.ts": NOTHING,
    "app/layout.tsx": "export default function Layout() { return null; }\n",
    "src/app/dashboard/page.tsx": "export default function Page() { return null; }\n",
    "src/app/dashboard/helper.ts": NOTHING,
    "pages/api/hello.ts": NOTHING,
    "src/pages/about.tsx": "export default function About() { return null; }\n",
    "convex/tasks.ts": NOTHING,
    "scripts/build.ts": NOTHING,
    "scripts/deep/more.ts": NOTHING,
    "tools/one.ts": NOTHING,
    "tools/two.ts": NOTHING,
    "src/used.test.ts": 'import { used } from "./used.js";\nexport const t = used;\n',
    "src/other.spec.ts": NOTHING,
    "__tests__/loose.ts": NOTHING,
  };
  const config: CodebaseIntelligenceConfig = { entry: ["scripts/**", "./tools/one.ts"] };

  it("reports files nobody imports that are not entrypoints, with fan-out deciding confidence", () => {
    const findings = findingsOf("no-dead-files", files, config);

    expect(where(findings)).toEqual([
      "lib/main.ts:1:1 Unused file: lib/main.ts",
      "src/app/dashboard/helper.ts:1:1 Unused file: src/app/dashboard/helper.ts",
      "src/orphan-importer.ts:1:1 Unused file: src/orphan-importer.ts",
      "src/orphan.ts:1:1 Unused file: src/orphan.ts",
      "tools/two.ts:1:1 Unused file: tools/two.ts",
    ]);
    const byFile = new Map(findings.map((finding) => [finding.file, finding]));
    expect(byFile.get("src/orphan.ts")).toMatchObject({
      kind: "unused-file",
      confidence: "high",
      severity: "warn",
      evidence: ["fanIn=0", "fanOut=0", "exports=1", "entrypoint=false"],
    });
    expect(byFile.get("src/orphan-importer.ts")).toMatchObject({
      confidence: "medium",
      evidence: ["fanIn=0", "fanOut=1", "exports=1", "entrypoint=false"],
    });
  });

  it("never reports package, conventional, framework, configured or test entrypoints", () => {
    const reported = new Set(findingsOf("no-dead-files", files, config).map((finding) => finding.file));
    const entrypoints = [
      "src/bin.ts",
      "src/index.ts",
      "src/main.ts",
      "src/cli.ts",
      "lib/index.ts",
      "app/layout.tsx",
      "src/app/dashboard/page.tsx",
      "pages/api/hello.ts",
      "src/pages/about.tsx",
      "convex/tasks.ts",
      "scripts/build.ts",
      "scripts/deep/more.ts",
      "tools/one.ts",
      "src/used.test.ts",
      "src/other.spec.ts",
      "__tests__/loose.ts",
    ];
    for (const file of entrypoints) expect(reported.has(file), file).toBe(false);
  });

  it("reports the configured-entry files once the configuration is removed", () => {
    const reported = new Set(findingsOf("no-dead-files", files).map((finding) => finding.file));
    for (const file of ["scripts/build.ts", "scripts/deep/more.ts", "tools/one.ts"]) expect(reported.has(file), file).toBe(true);
  });

  it("does not report an imported file", () => {
    const reported = findingsOf("no-dead-files", files, config).map((finding) => finding.file);
    expect(reported).not.toContain("src/used.ts");
  });

  it("is off by default", () => {
    const dir = createProject(files, {});
    expect(runCheck(analyzeProject(dir), dir).findings.filter((finding) => finding.ruleId === "no-dead-files")).toEqual([]);
  });
});

describe("no-unused-types", () => {
  const files: Record<string, string> = {
    "package.json": JSON.stringify({ name: "proj", main: "./src/entry.ts" }),
    "src/entry.ts": [
      'import { LiveExport } from "./types-holder.js";',
      "type EntryLocal = string;",
      "export type EntryExported = number;",
      "export const live: LiveExport = 1;",
      "",
    ].join("\n"),
    "src/types-holder.ts": [
      "export type DeadExport = string;",
      "export type LiveExport = number;",
      "/** Kept for consumers. @public */",
      "export type KeptPublic = boolean;",
      "export interface DeadInterface { a: string }",
      "type LocalUnusedType = string;",
      "interface LocalUnusedInterface { b: number }",
      "type LocalUsed = string;",
      "export const value: LocalUsed = 'x';",
      "",
    ].join("\n"),
  };

  it("reports unused local type aliases and interfaces at their declaration", () => {
    const findings = findingsOf("no-unused-types", files).filter((finding) => finding.kind !== "unused-exported-type");

    expect(where(findings)).toEqual([
      "src/entry.ts:2:6 Unused type: EntryLocal",
      "src/types-holder.ts:6:6 Unused type: LocalUnusedType",
      "src/types-holder.ts:7:11 Unused interface: LocalUnusedInterface",
    ]);
    expect(findings.map((finding) => finding.kind)).toEqual(["unused-type", "unused-type", "unused-interface"]);
    expect(findings[1]).toMatchObject({ confidence: "high", evidence: ["localDeclaration=true", "references=0"] });
  });

  it("lowers confidence for a local type in a package entrypoint", () => {
    const findings = findingsOf("no-unused-types", files);
    expect(findings.find((finding) => finding.file === "src/entry.ts")?.confidence).toBe("medium");
  });

  it("reports exported types that nothing imports, except @public ones and types in entrypoints", () => {
    const findings = findingsOf("no-unused-types", files).filter((finding) => finding.kind === "unused-exported-type");

    expect(where(findings)).toEqual([
      "src/types-holder.ts:1:13 Unused exported type: DeadExport",
      "src/types-holder.ts:5:18 Unused exported interface: DeadInterface",
    ]);
    expect(findings[0]).toMatchObject({ confidence: "medium", evidence: ["deadExport=true", "entrypoint=false"] });
  });

  it("does not report a type that is referenced", () => {
    const messages = findingsOf("no-unused-types", files).map((finding) => finding.message).join("\n");
    for (const name of ["LiveExport", "LocalUsed", "KeptPublic", "EntryExported"]) expect(messages).not.toContain(name);
  });
});

describe("no-unused-members", () => {
  const files: Record<string, string> = {
    "src/members.ts": [
      "enum Color {",
      "  Red,",
      "  Green,",
      '  "quoted-key" = 3,',
      "  Blue = 4,",
      "}",
      "export enum Exported { A, B }",
      "export class Widget {",
      "  private secret = 1;",
      "  private used = 2;",
      "  #hidden = 3;",
      "  #seen = 4;",
      "  private unusedMethod(): void {}",
      "  private get computed(): number { return 1; }",
      "  private static internal = 5;",
      "  public visible = 6;",
      "  run(): number { return this.used + this.#seen + Widget.internal; }",
      "}",
      "export const colors = [Color.Red, Color['Blue']];",
      "",
    ].join("\n"),
    "src/anonymous.ts": "export default class { private anon = 1; }\n",
  };

  it("reports unused private class members and non-exported enum members", () => {
    const findings = findingsOf("no-unused-members", files);

    expect(where(findings)).toEqual([
      "src/members.ts:3:3 Unused enum member: Color.Green",
      "src/members.ts:4:3 Unused enum member: Color.quoted-key",
      "src/members.ts:9:11 Unused private class member: Widget.secret",
      "src/members.ts:11:3 Unused private class member: Widget.hidden",
      "src/members.ts:13:11 Unused private class member: Widget.unusedMethod",
      "src/members.ts:14:15 Unused private class member: Widget.computed",
    ]);
    expect(findings.map((finding) => finding.kind)).toEqual([
      "enum-member",
      "enum-member",
      "private-class-member",
      "private-class-member",
      "private-class-member",
      "private-class-member",
    ]);
    expect(findings[0]).toMatchObject({ confidence: "high", evidence: ["localMember=true", "references=0"] });
  });

  it("treats this.x, #x, Class.x and enum element access as uses, and skips public, exported and anonymous members", () => {
    const messages = findingsOf("no-unused-members", files).map((finding) => finding.message).join("\n");

    for (const name of ["Widget.used", "Widget.seen", "Widget.internal", "Widget.visible", "Color.Red", "Color.Blue", "Exported", "anon"]) {
      expect(messages).not.toContain(name);
    }
  });

  it("is off by default", () => {
    const dir = createProject(files, {});
    expect(runCheck(analyzeProject(dir), dir).findings.filter((finding) => finding.ruleId === "no-unused-members")).toEqual([]);
  });
});
