import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { normalizeSeverity, runEngine, runEngineWithSuppressions } from "../../src/rules/engine.js";
import type { ReportedFinding, Rule, RuleContext } from "../../src/rules/engine.js";
import { matchingDirective, parseSuppressions, ruleSetToIds } from "../../src/rules/suppressions.js";
import type { CodebaseIntelligenceConfig, Severity } from "../../src/types/index.js";
import { analyzeDir, cleanupTempDirs, createProject } from "../helpers/temp-project.js";

afterEach(() => {
  vi.restoreAllMocks();
  cleanupTempDirs();
});

function contextFor(files: Record<string, string>): RuleContext {
  const dir = createProject(files);
  const graph = analyzeDir(dir);
  return {
    graph,
    rootDir: dir,
    config: {},
    fileRelPaths: graph.nodes.filter((node) => node.type === "file").map((node) => node.id),
    sourceOf: (relPath) => {
      try {
        return fs.readFileSync(path.join(dir, relPath), "utf-8");
      } catch {
        return null;
      }
    },
  };
}

function rule(id: string, run: Rule["run"], defaultSeverity: Severity = "warn"): Rule {
  return { id, meta: { description: id, category: "test", fixable: false }, defaultSeverity, run };
}

function reportAt(file: string, ...lines: number[]): Rule["run"] {
  return () => lines.map((line): ReportedFinding => ({ file, line, column: 1, message: `at ${String(line)}` }));
}

function raise(value: unknown): never {
  throw value;
}

function captureStderr(): { text: () => string } {
  const chunks: string[] = [];
  vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
    chunks.push(String(chunk));
    return true;
  });
  return { text: () => chunks.join("") };
}

const THREE_LINES = "export const one = 1;\nexport const two = 2;\nexport const three = 3;\n";

describe("runEngine rule failures", () => {
  it("drops a rule that throws, says so on stderr and keeps every other rule", () => {
    const ctx = contextFor({ "src/a.ts": THREE_LINES });
    const stderr = captureStderr();

    const findings = runEngine(
      ctx,
      [rule("boom", () => raise(new Error("kaput"))), rule("steady", reportAt("src/a.ts", 2))],
      {},
    );

    expect(findings.map((finding) => finding.ruleId)).toEqual(["steady"]);
    expect(stderr.text()).toBe("Warning: rule 'boom' threw during analysis (kaput); its findings are omitted.\n");
  });

  it("reports a thrown non-error value by its string form", () => {
    const ctx = contextFor({ "src/a.ts": THREE_LINES });
    const stderr = captureStderr();

    expect(runEngine(ctx, [rule("odd", () => raise("plain text"))], {})).toEqual([]);
    expect(stderr.text()).toBe("Warning: rule 'odd' threw during analysis (plain text); its findings are omitted.\n");
  });

  it("does not run a rule that is switched off", () => {
    const ctx = contextFor({ "src/a.ts": THREE_LINES });
    const stderr = captureStderr();
    const config: CodebaseIntelligenceConfig = { rules: { boom: "off" } };

    expect(runEngine(ctx, [rule("boom", () => raise(new Error("never run")))], config)).toEqual([]);
    expect(stderr.text()).toBe("");
  });
});

describe("runEngine severity and options", () => {
  const ctx = contextFor({ "src/a.ts": THREE_LINES });
  const probe = rule("probe", (_ctx, options) => [
    { file: "src/a.ts", line: 1, column: 1, message: JSON.stringify(options ?? null) },
  ], "error");

  function severityUnder(config: CodebaseIntelligenceConfig): string[] {
    return runEngine(ctx, [probe], config).map((finding) => finding.severity);
  }

  it("uses the rule's default severity when the config does not mention it", () => {
    expect(severityUnder({})).toEqual(["error"]);
    expect(severityUnder({ rules: { other: "off" } })).toEqual(["error"]);
  });

  it("accepts severity names and the numeric 0, 1 and 2", () => {
    expect(severityUnder({ rules: { probe: "warn" } })).toEqual(["warn"]);
    expect(severityUnder({ rules: { probe: 1 } })).toEqual(["warn"]);
    expect(severityUnder({ rules: { probe: 2 } })).toEqual(["error"]);
    expect(severityUnder({ rules: { probe: 0 } })).toEqual([]);
    expect(severityUnder({ rules: { probe: "off" } })).toEqual([]);
  });

  it("passes the options of a [severity, options] setting to the rule", () => {
    const withOptions = runEngine(ctx, [probe], { rules: { probe: ["warn", { limit: 3 }] } });
    expect(withOptions.map((finding) => [finding.severity, finding.message])).toEqual([["warn", '{"limit":3}']]);
    expect(runEngine(ctx, [probe], {}).map((finding) => finding.message)).toEqual(["null"]);
  });

  it("normalizes severities", () => {
    expect(["off", "warn", "error"].map((name) => normalizeSeverity(name === "off" ? 0 : name === "warn" ? 1 : 2))).toEqual([
      "off",
      "warn",
      "error",
    ]);
    expect(normalizeSeverity("warn")).toBe("warn");
  });
});

describe("runEngine output", () => {
  it("sorts by file, then line, then rule id", () => {
    const ctx = contextFor({ "src/a.ts": THREE_LINES, "src/b.ts": THREE_LINES });
    const findings = runEngine(
      ctx,
      [
        rule("zzz", reportAt("src/b.ts", 2)),
        rule("mid", reportAt("src/a.ts", 3, 2)),
        rule("aaa", reportAt("src/a.ts", 2)),
      ],
      {},
    );

    expect(findings.map((finding) => `${finding.file}:${String(finding.line)}:${finding.ruleId}`)).toEqual([
      "src/a.ts:2:aaa",
      "src/a.ts:2:mid",
      "src/a.ts:3:mid",
      "src/b.ts:2:zzz",
    ]);
  });

  it("gives each finding a stable fingerprint that changes with its position", () => {
    const ctx = contextFor({ "src/a.ts": THREE_LINES });
    const rules = [rule("steady", reportAt("src/a.ts", 1, 2))];

    const first = runEngine(ctx, rules, {});
    const second = runEngine(ctx, rules, {});

    expect(first.map((finding) => finding.fingerprint)).toEqual(second.map((finding) => finding.fingerprint));
    expect(first.every((finding) => /^[0-9a-f]{12}$/.test(finding.fingerprint))).toBe(true);
    expect(new Set(first.map((finding) => finding.fingerprint)).size).toBe(2);
  });

  it("copies every field a rule reports onto the finding", () => {
    const ctx = contextFor({ "src/a.ts": THREE_LINES });
    const full = rule("full", () => [
      {
        file: "src/a.ts",
        line: 2,
        column: 3,
        endLine: 2,
        endColumn: 9,
        kind: "custom-kind",
        confidence: "low",
        message: "everything",
        evidence: ["one", "two"],
        actions: [{ kind: "review-finding", auto_fixable: false, reason: "look" }],
      },
    ]);

    const [finding] = runEngine(ctx, [full], {});

    expect(finding).toMatchObject({
      ruleId: "full",
      severity: "warn",
      file: "src/a.ts",
      line: 2,
      column: 3,
      endLine: 2,
      endColumn: 9,
      kind: "custom-kind",
      confidence: "low",
      message: "everything",
      evidence: ["one", "two"],
      actions: [{ kind: "review-finding", auto_fixable: false, reason: "look" }],
    });
  });

  it("returns the same findings as runEngineWithSuppressions", () => {
    const ctx = contextFor({ "src/a.ts": THREE_LINES });
    const rules = [rule("steady", reportAt("src/a.ts", 3))];

    expect(runEngine(ctx, rules, {})).toEqual(runEngineWithSuppressions(ctx, rules, {}).findings);
  });
});

describe("runEngineWithSuppressions", () => {
  const SOURCE = [
    "export const one = 1;",
    "// ci-ignore-next-line quiet",
    "export const two = 2;",
    "export const three = 3;",
    "",
  ].join("\n");

  it("hides findings covered by a next-line directive and records the active suppression", () => {
    const ctx = contextFor({ "src/a.ts": SOURCE });
    const { findings, suppressions } = runEngineWithSuppressions(
      ctx,
      [rule("quiet", reportAt("src/a.ts", 3, 4)), rule("loud", reportAt("src/a.ts", 3))],
      {},
    );

    expect(findings.map((finding) => `${finding.ruleId}:${String(finding.line)}`)).toEqual(["loud:3", "quiet:4"]);
    expect(suppressions).toEqual([
      {
        directive: "ci-ignore-next-line",
        status: "active",
        file: "src/a.ts",
        line: 2,
        targetLine: 3,
        ruleIds: ["quiet"],
        matchesAllRules: false,
        suppressed: 1,
        message: "ci-ignore-next-line suppressed 1 finding(s)",
      },
    ]);
  });

  it("hides every finding of a file under a ci-ignore-file directive", () => {
    const ctx = contextFor({ "src/a.ts": `// ci-ignore-file\n${THREE_LINES}`, "src/b.ts": THREE_LINES });
    const { findings, suppressions } = runEngineWithSuppressions(
      ctx,
      [rule("one", reportAt("src/a.ts", 2)), rule("two", reportAt("src/a.ts", 3)), rule("three", reportAt("src/b.ts", 1))],
      {},
    );

    expect(findings.map((finding) => finding.file)).toEqual(["src/b.ts"]);
    expect(suppressions).toMatchObject([
      { directive: "ci-ignore-file", status: "active", suppressed: 2, ruleIds: ["one", "two"], matchesAllRules: true },
    ]);
  });

  it("reports a directive that suppresses nothing as a stale suppression", () => {
    const ctx = contextFor({ "src/a.ts": SOURCE });
    const { findings, suppressions } = runEngineWithSuppressions(ctx, [rule("quiet", reportAt("src/a.ts", 4))], {});

    expect(findings).toMatchObject([
      {
        ruleId: "no-stale-suppressions",
        severity: "warn",
        kind: "stale-suppression",
        confidence: "high",
        file: "src/a.ts",
        line: 2,
        column: 1,
        message: "Stale suppression: ci-ignore-next-line does not suppress any finding",
        evidence: ["directive=ci-ignore-next-line", "targetLine=3", "rules=quiet"],
      },
      { ruleId: "quiet", line: 4 },
    ]);
    expect(suppressions).toMatchObject([{ status: "stale", suppressed: 0, ruleIds: ["quiet"] }]);
  });

  it("describes a stale file-level directive that covers all rules", () => {
    const ctx = contextFor({ "src/a.ts": `// ci-ignore-file\n${THREE_LINES}` });
    const [stale] = runEngine(ctx, [], {});

    expect(stale.evidence).toEqual(["directive=ci-ignore-file", "scope=file", "rules=all"]);
  });

  it("lets the config raise or silence the stale-suppression rule", () => {
    const ctx = contextFor({ "src/a.ts": SOURCE });
    const quiet = [rule("quiet", reportAt("src/a.ts", 4))];

    const raised = runEngine(ctx, quiet, { rules: { "no-stale-suppressions": "error" } });
    expect(raised.find((finding) => finding.ruleId === "no-stale-suppressions")?.severity).toBe("error");

    const silenced = runEngineWithSuppressions(ctx, quiet, { rules: { "no-stale-suppressions": "off" } });
    expect(silenced.findings.map((finding) => finding.ruleId)).toEqual(["quiet"]);
    expect(silenced.suppressions).toMatchObject([{ status: "stale" }]);
  });

  it("treats a file it cannot read as having no suppressions", () => {
    const ctx = contextFor({ "src/a.ts": THREE_LINES });
    const findings = runEngine(ctx, [rule("ghost", reportAt("src/ghost.ts", 1))], {});

    expect(findings.map((finding) => finding.file)).toEqual(["src/ghost.ts"]);
  });

  it("honours @expected-unused on the next code line for the dead-code rules only", () => {
    const source = ["/**", " * @expected-unused", " */", "export const kept = 1;", ""].join("\n");
    const ctx = contextFor({ "src/a.ts": source });
    const { findings, suppressions } = runEngineWithSuppressions(
      ctx,
      [rule("no-dead-exports", reportAt("src/a.ts", 4)), rule("other-rule", reportAt("src/a.ts", 4))],
      {},
    );

    expect(findings.map((finding) => finding.ruleId)).toEqual(["other-rule"]);
    expect(suppressions).toMatchObject([
      { directive: "@expected-unused", status: "active", line: 2, targetLine: 4, ruleIds: ["no-dead-exports"] },
    ]);
  });
});

describe("parseSuppressions", () => {
  it("reads line and block comment directives with optional rule lists", () => {
    const parsed = parseSuppressions(
      [
        "// ci-ignore-next-line",
        "export const a = 1;",
        "/* ci-ignore-next-line  no-dead-exports, no-secrets */",
        "export const b = 2;",
        "// ci-ignore-file some-rule",
        "",
      ].join("\n"),
      "src/a.ts",
    );

    expect(parsed.directives.map((directive) => [directive.directive, directive.line, directive.targetLine])).toEqual([
      ["ci-ignore-next-line", 1, 2],
      ["ci-ignore-next-line", 3, 4],
      ["ci-ignore-file", 5, undefined],
    ]);
    expect(parsed.directives.map((directive) => ruleSetToIds(directive.rules))).toEqual([
      [],
      ["no-dead-exports", "no-secrets"],
      ["some-rule"],
    ]);
    expect(parsed.directives.map((directive) => directive.rules === "all")).toEqual([true, false, false]);
  });

  it("splits CRLF sources into lines", () => {
    const parsed = parseSuppressions("// ci-ignore-next-line\r\nexport const a = 1;\r\n", "src/a.ts");

    expect(parsed.directives).toMatchObject([{ line: 1, targetLine: 2 }]);
  });

  it("prefers a line directive over a file directive and ignores rules they do not list", () => {
    const parsed = parseSuppressions(
      ["// ci-ignore-file broad", "// ci-ignore-next-line narrow", "export const a = 1;", ""].join("\n"),
      "src/a.ts",
    );

    expect(matchingDirective(parsed, 3, "narrow")?.directive).toBe("ci-ignore-next-line");
    expect(matchingDirective(parsed, 3, "broad")?.directive).toBe("ci-ignore-file");
    expect(matchingDirective(parsed, 3, "unrelated")).toBeNull();
    expect(matchingDirective(parsed, 9, "narrow")).toBeNull();
  });

  it("targets the first code line after a JSDoc block holding @expected-unused, skipping blanks and comments", () => {
    const parsed = parseSuppressions(
      ["/**", " * Why.", " * @expected-unused", " */", "", "// note", "export const kept = 1;", ""].join("\n"),
      "src/a.ts",
    );

    expect(parsed.directives).toMatchObject([{ directive: "@expected-unused", line: 3, targetLine: 7 }]);
  });

  it("counts one directive per JSDoc block however often the tag repeats", () => {
    const parsed = parseSuppressions(
      ["/**", " * @expected-unused", " * @expected-unused", " */", "export const kept = 1;", ""].join("\n"),
      "src/a.ts",
    );

    expect(parsed.directives).toHaveLength(1);
  });

  it("ignores @expected-unused that is not inside a JSDoc block", () => {
    const outside = parseSuppressions("// @expected-unused\nexport const a = 1;\n", "src/a.ts");
    const afterClosedBlock = parseSuppressions("/** docs */\n// @expected-unused\nexport const a = 1;\n", "src/a.ts");

    expect(outside.directives).toEqual([]);
    expect(afterClosedBlock.directives).toEqual([]);
  });

  it("ignores @expected-unused in a JSDoc block that is followed by no code", () => {
    const parsed = parseSuppressions("export const a = 1;\n\n/** @expected-unused */\n\n// trailing note\n", "src/a.ts");

    expect(parsed.directives).toEqual([]);
  });
});
