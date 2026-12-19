import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { runCheck } from "../../src/rules/check.js";
import {
  formatCompact,
  formatJson,
  formatMarkdown,
  formatPrComment,
  formatResult,
  formatSummaryLine,
  formatText,
} from "../../src/rules/format.js";
import { formatAnnotations, formatBadge, formatCodeClimate, formatSarif } from "../../src/rules/format-ci.js";
import type { CheckResult, OutputFormat } from "../../src/types/index.js";
import { analyzeProject } from "../helpers/analyze-project.js";
import { cleanupTempDirs, createProject } from "../helpers/check-project.js";

afterEach(cleanupTempDirs);

const ALL_FORMATS: OutputFormat[] = [
  "text",
  "json",
  "sarif",
  "markdown",
  "annotations",
  "pr-comment-github",
  "pr-comment-gitlab",
  "badge",
  "codeclimate",
  "compact",
];

const SECRET_FILLER = "k".repeat(16);

function check(files: Record<string, string>, rules: Record<string, "off" | "warn" | "error">): CheckResult {
  const dir = createProject(files, { rules });
  return runCheck(analyzeProject(dir), dir);
}

function manyDeadExports(count: number): string {
  return Array.from({ length: count }, (_, index) => `export const unused${String(index)} = ${String(index)};`).join("\n") + "\n";
}

let mixed: CheckResult;
let warnOnly: CheckResult;
let clean: CheckResult;
let crowded: CheckResult;

beforeAll(() => {
  const mixedDir = createProject(
    {
      "src/a.ts": 'import { b } from "./b.js";\nexport function a(): number { return b() + 1; }\n',
      "src/b.ts": 'import { a } from "./a.js";\nexport function b(): number { return a === undefined ? 0 : 1; }\n',
      "src/loose.ts": "export const loose = 1;\nexport const tail = loose; // trailing comment\n",
      "src/secret.ts": `export const settings = { apiKey: "${SECRET_FILLER}" };\n`,
    },
    {
      rules: {
        "no-circular-deps": "error",
        "no-dead-exports": "warn",
        "no-comments": "warn",
        "no-secrets": "error",
      },
    },
  );
  mixed = runCheck(analyzeProject(mixedDir), mixedDir);
  warnOnly = check({ "src/x.ts": "export const y = 1; // note\n" }, { "no-comments": "warn", "no-dead-exports": "off" });
  clean = check({ "src/x.ts": "export const y = 1;\n" }, { "no-dead-exports": "off" });
  crowded = check({ "src/many.ts": manyDeadExports(60) }, { "no-dead-exports": "warn" });
});

describe("the fixture results used by the format tests", () => {
  it("cover errors, warnings, a clean pass and an overflowing report", () => {
    expect(mixed.verdict).toBe("fail");
    expect(new Set(mixed.findings.map((finding) => finding.ruleId))).toEqual(
      new Set(["no-circular-deps", "no-dead-exports", "no-comments", "no-secrets"]),
    );
    expect(mixed.findings.some((finding) => finding.severity === "error")).toBe(true);
    expect(mixed.findings.some((finding) => finding.severity === "warn")).toBe(true);
    expect(warnOnly.verdict).toBe("warn");
    expect(clean.verdict).toBe("pass");
    expect(crowded.findings.length).toBeGreaterThan(50);
  });
});

describe("formatResult", () => {
  it.each(ALL_FORMATS)("renders %s for a failing result", (format) => {
    const output = formatResult(mixed, format);
    expect(output.length).toBeGreaterThan(0);
    expect(output).toContain(format === "badge" ? "fail" : "no-secrets");
  });

  it.each(ALL_FORMATS)("renders %s for a clean result without throwing", (format) => {
    expect(() => formatResult(clean, format)).not.toThrow();
  });

  it("renders the text format through the default branch", () => {
    expect(formatResult(mixed, "text")).toBe(formatText(mixed));
  });

  it.each([
    ["json", formatJson],
    ["markdown", formatMarkdown],
    ["annotations", formatAnnotations],
    ["badge", formatBadge],
    ["codeclimate", formatCodeClimate],
    ["compact", formatCompact],
    ["sarif", formatSarif],
  ] as const)("routes %s to its formatter", (format, formatter) => {
    expect(formatResult(mixed, format)).toBe(formatter(mixed));
  });

  it("routes the pr comment formats to the matching platform", () => {
    expect(formatResult(mixed, "pr-comment-github")).toBe(formatPrComment(mixed, "github"));
    expect(formatResult(mixed, "pr-comment-gitlab")).toBe(formatPrComment(mixed, "gitlab"));
  });
});

describe("text, summary line and json", () => {
  it("groups text findings under their file with line:column, severity, message and rule", () => {
    const lines = formatText(mixed).split("\n");
    const header = lines.indexOf("src/secret.ts");
    expect(header).toBeGreaterThan(-1);
    const fileLines = lines.slice(header + 1, lines.indexOf("", header + 1));
    expect(fileLines).toContainEqual(expect.stringMatching(/^ {2}1:\d+ {2}error {2}Likely hardcoded secret \(generic-token\) {2}\(no-secrets\)$/));
    expect(fileLines).toContainEqual(expect.stringMatching(/^ {2}1:\d+ {2}warn {3}Unused export: settings {2}\(no-dead-exports\)$/));
    expect(lines.at(-1)).toBe(formatSummaryLine(mixed));
  });

  it("says so when there are no findings", () => {
    expect(formatText(clean)).toBe(`No findings.\n${formatSummaryLine(clean)}`);
    expect(formatSummaryLine(clean)).toBe("0 error(s), 0 warning(s) — PASS");
  });

  it("includes suppression counts only when something was suppressed or stale", () => {
    const suppressed = check(
      { "src/x.ts": "export const x = 1;\n// ci-ignore-next-line no-comments\nexport const y = x; // note\n" },
      { "no-comments": "warn", "no-dead-exports": "off" },
    );
    expect(suppressed.summary.suppressed).toBe(1);
    expect(formatSummaryLine(suppressed)).toMatch(/, 1 suppressed, 0 stale suppression\(s\) — PASS$/);
    expect(formatSummaryLine(warnOnly)).not.toContain("suppressed");
  });

  it("serializes the verdict, summary, config path, suppressions and findings as json", () => {
    const parsed: unknown = JSON.parse(formatJson(mixed));
    expect(parsed).toEqual({
      verdict: mixed.verdict,
      summary: mixed.summary,
      configPath: mixed.configPath,
      suppressions: mixed.suppressions,
      findings: JSON.parse(JSON.stringify(mixed.findings)),
    });
  });
});

describe("markdown and pr comments", () => {
  it("renders a findings table with escaped pipes", () => {
    const piped: CheckResult = {
      ...mixed,
      findings: mixed.findings.map((finding) => ({ ...finding, message: "left | right" })),
    };
    const markdown = formatMarkdown(piped);
    expect(markdown).toContain("| Severity | Rule | Location | Finding |");
    expect(markdown).toContain("left \\| right");
    expect(markdown).toContain(`**Verdict:** ${mixed.verdict.toUpperCase()}`);
  });

  it("reports an empty result as no findings", () => {
    expect(formatMarkdown(clean)).toMatch(/No findings\.$/);
  });

  it("truncates past fifty rows and says how many were omitted", () => {
    const rows = formatMarkdown(crowded).split("\n").filter((line) => line.startsWith("| warn "));
    expect(rows).toHaveLength(50);
    expect(formatMarkdown(crowded)).toContain(
      `| info | truncated | - | ${String(crowded.findings.length - 50)} more finding(s) omitted from markdown output. |`,
    );
  });

  it("appends a platform marker to pr comments", () => {
    expect(formatPrComment(mixed, "github")).toBe(`${formatMarkdown(mixed)}\n\n<!-- codebase-intelligence:pr-comment-github -->`);
    expect(formatPrComment(mixed, "gitlab")).toMatch(/<!-- codebase-intelligence:pr-comment-gitlab -->$/);
  });
});

describe("compact", () => {
  it("starts with the summary and lists each finding", () => {
    const lines = formatCompact(mixed).split("\n");
    expect(lines[0]).toBe(formatSummaryLine(mixed));
    expect(lines.length).toBe(mixed.findings.length + 1);
    expect(lines.some((line) => line.startsWith("ERROR src/secret.ts:1 no-secrets — "))).toBe(true);
  });

  it("caps the list at ten and counts the rest", () => {
    const lines = formatCompact(crowded).split("\n");
    expect(lines).toHaveLength(12);
    expect(lines.at(-1)).toBe(`… ${String(crowded.findings.length - 10)} more finding(s)`);
  });
});

describe("sarif", () => {
  it("emits a SARIF 2.1.0 log with one rule entry per rule id and one result per finding", () => {
    const sarif: {
      version: string;
      runs: Array<{
        tool: { driver: { name: string; rules: Array<{ id: string; shortDescription: { text: string } }> } };
        results: Array<{
          ruleId: string;
          level: string;
          partialFingerprints: { ciFingerprint: string };
          properties?: { kind?: string };
          locations: Array<{ physicalLocation: { artifactLocation: { uri: string }; region: { startLine: number } } }>;
        }>;
      }>;
    } = JSON.parse(formatSarif(mixed));
    const [run] = sarif.runs;

    expect(sarif.version).toBe("2.1.0");
    expect(run.tool.driver.name).toBe("codebase-intelligence");
    expect(run.tool.driver.rules.map((rule) => rule.id).sort()).toEqual(
      ["no-circular-deps", "no-comments", "no-dead-exports", "no-secrets"],
    );
    expect(run.tool.driver.rules.every((rule) => rule.shortDescription.text.length > 0)).toBe(true);
    expect(run.results).toHaveLength(mixed.findings.length);

    const secret = run.results.find((result) => result.ruleId === "no-secrets");
    expect(secret?.level).toBe("error");
    expect(secret?.properties?.kind).toBe("secret-leak");
    expect(secret?.locations[0].physicalLocation.artifactLocation.uri).toBe("src/secret.ts");
    expect(secret?.partialFingerprints.ciFingerprint).toMatch(/\S/);
    expect(run.results.find((result) => result.level === "warning")).toBeDefined();
  });

  it("falls back to the rule id when a rule has no description and carries end positions", () => {
    const [first] = mixed.findings;
    const custom: CheckResult = {
      ...mixed,
      findings: [{ ...first, ruleId: "custom-rule", endLine: 9, endColumn: 4, kind: undefined, confidence: undefined, evidence: undefined }],
    };
    const sarif: {
      runs: Array<{
        tool: { driver: { rules: Array<{ shortDescription: { text: string } }> } };
        results: Array<{ properties?: unknown; locations: Array<{ physicalLocation: { region: { endLine: number; endColumn: number } } }> }>;
      }>;
    } = JSON.parse(formatSarif(custom));
    expect(sarif.runs[0].tool.driver.rules[0].shortDescription.text).toBe("custom-rule");
    expect(sarif.runs[0].results[0].properties).toBeUndefined();
    expect(sarif.runs[0].results[0].locations[0].physicalLocation.region).toMatchObject({ endLine: 9, endColumn: 4 });
  });
});

describe("annotations, badge and code climate", () => {
  it("emits one workflow command per finding at the matching level", () => {
    const lines = formatAnnotations(mixed).split("\n");
    expect(lines).toHaveLength(mixed.findings.length);
    expect(lines.some((line) => line.startsWith("::error file=src/secret.ts,line=1,col="))).toBe(true);
    expect(lines.some((line) => line.startsWith("::warning file="))).toBe(true);
  });

  it("escapes reserved characters in the file and message", () => {
    const [first] = mixed.findings;
    const tricky: CheckResult = {
      ...mixed,
      findings: [{ ...first, file: "src/a,b:c.ts", message: "50% done\r\nnext: step, now" }],
    };
    const [line] = formatAnnotations(tricky).split("\n");
    expect(line).toContain("file=src/a%2Cb%3Ac.ts,");
    expect(line).toContain("50%25 done%0D%0Anext%3A step%2C now");
  });

  it("returns an empty string when there is nothing to annotate", () => {
    expect(formatAnnotations(clean)).toBe("");
  });

  it.each([
    ["pass", () => clean, "brightgreen"],
    ["warn", () => warnOnly, "yellow"],
    ["fail", () => mixed, "red"],
  ] as const)("colours the badge for a %s verdict", (verdict, result, color) => {
    expect(JSON.parse(formatBadge(result()))).toEqual({ schemaVersion: 1, label: "codebase", message: verdict, color });
  });

  it("maps errors to major and warnings to minor in the code climate report", () => {
    const issues: Array<{
      check_name: string;
      severity: string;
      remediation_points: number;
      fingerprint: string;
      location: { path: string; lines: { begin: number; end: number } };
    }> = JSON.parse(formatCodeClimate(mixed));
    expect(issues).toHaveLength(mixed.findings.length);
    const secret = issues.find((issue) => issue.check_name === "no-secrets");
    expect(secret).toMatchObject({ severity: "major", remediation_points: 50000, location: { path: "src/secret.ts" } });
    const warning = issues.find((issue) => issue.severity === "minor");
    expect(warning?.remediation_points).toBe(10000);
    expect(issues.every((issue) => issue.location.lines.end >= issue.location.lines.begin)).toBe(true);
  });
});
