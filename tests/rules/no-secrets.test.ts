import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runCheck } from "../../src/rules/check.js";
import type { CheckResult } from "../../src/types/index.js";
import { analyzeProject } from "../helpers/analyze-project.js";
import { cleanupTempDirs, createProject, makeTempDir } from "../helpers/check-project.js";

afterEach(cleanupTempDirs);

const FILLER = "k".repeat(16);
const PRIVATE_KEY_HEADER = ["-----BEGIN", "RSA PRIVATE KEY-----"].join(" ");

function scan(files: Record<string, string>, severity: "error" | "off" = "error"): CheckResult {
  const dir = createProject(files, { rules: { "no-secrets": severity, "no-dead-exports": "off" } });
  return runCheck(analyzeProject(dir), dir);
}

function secretFindings(result: CheckResult): CheckResult["findings"] {
  return result.findings.filter((finding) => finding.ruleId === "no-secrets");
}

describe("no-secrets detection", () => {
  it("flags a quoted credential assigned to a secret-like name", () => {
    const result = scan({ "src/config.ts": `export const settings = { apiKey: "${FILLER}" };\n` });
    const [finding] = secretFindings(result);
    expect(finding).toMatchObject({
      file: "src/config.ts",
      line: 1,
      severity: "error",
      kind: "secret-leak",
      confidence: "medium",
      message: "Likely hardcoded secret (generic-token)",
    });
    expect(finding.column).toBeGreaterThan(1);
    expect(result.verdict).toBe("fail");
  });

  it("flags password, secret and token spellings case-insensitively", () => {
    const lines = [
      `export const a = { PASSWORD: "${FILLER}" };`,
      `export const b = { secret = "${FILLER}" };`,
      `export const c = { 'api-key': "${FILLER}" };`,
    ];
    const result = scan({ "src/many.ts": `${lines.join("\n")}\n` });
    expect(secretFindings(result).map((finding) => finding.line)).toEqual([1, 2]);
  });

  it("flags a bearer token", () => {
    const result = scan({ "src/http.ts": `export const header = "Bearer ${"a".repeat(24)}";\n` });
    expect(secretFindings(result).map((finding) => finding.message)).toEqual(["Likely hardcoded secret (bearer-token)"]);
  });

  it("flags a private key header on the line where it appears", () => {
    const result = scan({ "src/pem.ts": `export const filler = 1;\nexport const pem = \`${PRIVATE_KEY_HEADER}\`;\n` });
    const [finding] = secretFindings(result);
    expect(finding.message).toBe("Likely hardcoded secret (private-key)");
    expect(finding.line).toBe(2);
  });

  it("reports every pattern that matches the same line", () => {
    const result = scan({
      "src/both.ts": `export const both = { token: "${FILLER}", header: "Bearer ${"b".repeat(24)}" };\n`,
    });
    expect(secretFindings(result).map((finding) => finding.message).sort()).toEqual([
      "Likely hardcoded secret (bearer-token)",
      "Likely hardcoded secret (generic-token)",
    ]);
  });

  it("never copies the secret value into the result", () => {
    const result = scan({ "src/config.ts": `export const settings = { apiKey: "${FILLER}" };\n` });
    expect(JSON.stringify(result)).not.toContain(FILLER);
    expect(secretFindings(result)[0].evidence).toEqual(["pattern=generic-token", "sourceText=redacted"]);
  });
});

describe("no-secrets non-detection", () => {
  it("is off by default", () => {
    const dir = createProject({ "src/config.ts": `export const settings = { apiKey: "${FILLER}" };\n` }, {});
    expect(secretFindings(runCheck(analyzeProject(dir), dir))).toEqual([]);
  });

  it("stays quiet when explicitly off", () => {
    const result = scan({ "src/config.ts": `export const settings = { apiKey: "${FILLER}" };\n` }, "off");
    expect(secretFindings(result)).toEqual([]);
  });

  it("ignores values shorter than twelve characters", () => {
    const result = scan({ "src/config.ts": 'export const settings = { apiKey: "short" };\n' });
    expect(secretFindings(result)).toEqual([]);
  });

  it("ignores values that are not quoted literals", () => {
    const result = scan({
      "src/config.ts": [
        "export const fromEnv = { apiKey: process.env.API_KEY };",
        "export const fromCall = { token: loadToken() };",
        "",
      ].join("\n"),
    });
    expect(secretFindings(result)).toEqual([]);
  });

  it("ignores values containing whitespace and short bearer tokens", () => {
    const result = scan({
      "src/text.ts": [
        'export const note = { password: "please enter your password here" };',
        'export const header = "Bearer short";',
        "",
      ].join("\n"),
    });
    expect(secretFindings(result)).toEqual([]);
  });

  it("ignores a private key marker that lacks the BEGIN header", () => {
    const result = scan({ "src/pem.ts": 'export const label = "RSA PRIVATE KEY";\n' });
    expect(secretFindings(result)).toEqual([]);
  });

  it("does not read a symlinked file that resolves outside the project root", () => {
    const outside = makeTempDir("ci-outside");
    const target = path.join(outside, "leak.ts");
    fs.writeFileSync(target, `export const settings = { apiKey: "${FILLER}" };\n`);
    const dir = createProject(
      { "src/index.ts": "export const ok = 1;\n" },
      { rules: { "no-secrets": "error", "no-dead-exports": "off" } },
    );
    fs.symlinkSync(target, path.join(dir, "src", "linked.ts"));

    const graph = analyzeProject(dir);
    expect(graph.nodes.some((node) => node.id === "src/linked.ts")).toBe(true);
    expect(secretFindings(runCheck(graph, dir))).toEqual([]);

    fs.rmSync(path.join(dir, "src", "linked.ts"));
    fs.copyFileSync(target, path.join(dir, "src", "linked.ts"));
    expect(secretFindings(runCheck(analyzeProject(dir), dir)).map((finding) => finding.file)).toEqual(["src/linked.ts"]);
  });
});
