import { afterEach, describe, expect, it } from "vitest";
import { runCheck } from "../../src/rules/check.js";
import type { CheckResult, CodebaseIntelligenceConfig } from "../../src/types/index.js";
import { analyzeProject } from "../helpers/analyze-project.js";
import { cleanupTempDirs, createProject, type CheckFinding } from "../helpers/check-project.js";

afterEach(cleanupTempDirs);

const FILES: Record<string, string> = {
  "src/web/page.ts": 'import { query } from "../db/query.js";\nexport const page = query;\n',
  "src/web/barrel.ts": 'export * from "../db/query.js";\n',
  "src/db/query.ts": "export const query = 1;\n",
};

function run(config: CodebaseIntelligenceConfig): CheckResult {
  const dir = createProject(FILES, { ...config, rules: { "no-dead-exports": "off", ...config.rules } });
  return runCheck(analyzeProject(dir), dir);
}

function boundaryFindings(result: CheckResult): CheckFinding[] {
  return result.findings.filter((finding) => finding.ruleId === "no-boundary-violations");
}

const BOUNDARIES: CodebaseIntelligenceConfig["boundaries"] = {
  zones: [
    { name: "web", patterns: ["src/web/**"] },
    { name: "db", patterns: ["src/db/**"] },
  ],
  rules: [{ from: "web", forbid: ["db"] }],
};

describe("no-boundary-violations rule", () => {
  it("turns each boundary violation into an error finding at the importing file", () => {
    const result = run({ boundaries: BOUNDARIES });
    const findings = boundaryFindings(result);

    expect(findings.map((finding) => `${finding.kind} ${finding.file}`)).toEqual([
      "risky-re-export-chain src/web/barrel.ts",
      "forbidden-edge src/web/page.ts",
    ]);
    expect(findings[1]).toMatchObject({
      severity: "error",
      confidence: "high",
      line: 1,
      column: 1,
      message: "Boundary violation: web must not import db",
      evidence: [
        "edge=src/web/page.ts->src/db/query.ts",
        "fromZone=web",
        "toZone=db",
        "symbols=query",
        "typeOnly=false",
      ],
    });
    expect(findings[1].actions).toEqual([{ kind: "inspect-boundary", auto_fixable: false }]);
    expect(result.verdict).toBe("fail");
  });

  it("reports nothing when no boundaries are configured", () => {
    expect(boundaryFindings(run({}))).toEqual([]);
  });

  it("reports nothing when the configured boundaries are respected", () => {
    const result = run({ boundaries: { ...BOUNDARIES, rules: [{ from: "db", forbid: ["web"] }] } });
    expect(boundaryFindings(result)).toEqual([]);
  });

  it("can be turned down to a warning or off", () => {
    expect(boundaryFindings(run({ boundaries: BOUNDARIES, rules: { "no-boundary-violations": "warn" } })).every(
      (finding) => finding.severity === "warn",
    )).toBe(true);
    expect(boundaryFindings(run({ boundaries: BOUNDARIES, rules: { "no-boundary-violations": "off" } }))).toEqual([]);
  });

  it("enforces allow lists as disallowed edges, with wildcard re-exports called out", () => {
    const result = run({
      boundaries: {
        zones: [{ name: "ui", patterns: ["src/web/**"] }, { name: "shared", patterns: ["src/db/**"] }],
        rules: [{ from: "ui", allow: [] }],
      },
    });
    expect(boundaryFindings(result).map((finding) => finding.kind)).toEqual(["risky-re-export-chain", "disallowed-edge"]);
  });
});
