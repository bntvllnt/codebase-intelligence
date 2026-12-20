import fs from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  ciJson,
  cleanupGateProjects,
  ensureBuilt,
  makeUnusedDependencyProject,
  UNUSED_DEPENDENCY_RULES,
  runCli,
  writeConfig,
  writeRaw,
} from "./helpers/gate-project.js";

/**
 * The fixture has one unused dependency, `no-unused-deps: warn` and `ci.failOn: "warn"`, so
 * `ci --all` fails with exit 1 and exactly one finding unless a baseline covers it.
 * A baseline that has any invalid entry must be rejected whole, never used as a partial list.
 */
let dir = "";
let fingerprint = "";
let historyFile = "";

beforeAll(async () => {
  ensureBuilt();
  dir = makeUnusedDependencyProject();
  historyFile = join(dir, ".codebase-intelligence", "history.json");
  const { status, ci } = await ciJson(dir, ["--all"]);
  expect(status).toBe(1);
  expect(ci.check.findings).toHaveLength(1);
  fingerprint = ci.check.findings[0]?.fingerprint ?? "";
  expect(fingerprint).not.toBe("");
}, 120_000);

afterAll(() => {
  cleanupGateProjects();
});

interface BaselineCase {
  label: string;
  content: (fp: string) => unknown;
  /** The entry location the error must name, so the author can find the bad entry. */
  where: string;
}

const MALFORMED: readonly BaselineCase[] = [
  { label: "an array that mixes a real fingerprint and a number", content: (fp) => [fp, 123], where: "[1]" },
  { label: "an array of numbers", content: () => [1, 2], where: "[0]" },
  { label: "an array with a blank string", content: (fp) => [fp, ""], where: "[1]" },
  { label: "an array with a whitespace-only string", content: () => ["   "], where: "[0]" },
  { label: "an array with null", content: () => [null], where: "[0]" },
  { label: "an array of finding objects", content: (fp) => [{ fingerprint: fp }], where: "[0]" },
  { label: "fingerprints that mix a real fingerprint and a number", content: (fp) => ({ fingerprints: [fp, 123] }), where: "fingerprints[1]" },
  { label: "fingerprints that are all numbers", content: () => ({ fingerprints: [1, 2] }), where: "fingerprints[0]" },
  { label: "fingerprints with a blank string", content: (fp) => ({ fingerprints: [fp, ""] }), where: "fingerprints[1]" },
  { label: "fingerprints with null", content: (fp) => ({ fingerprints: [fp, null] }), where: "fingerprints[1]" },
  { label: "fingerprints that are not a list", content: (fp) => ({ fingerprints: fp }), where: "fingerprints" },
  { label: "a finding with no fingerprint", content: () => ({ findings: [{}] }), where: "findings[0].fingerprint" },
  { label: "a valid finding followed by one with no fingerprint", content: (fp) => ({ findings: [{ fingerprint: fp }, {}] }), where: "findings[1].fingerprint" },
  { label: "a finding with a numeric fingerprint", content: () => ({ findings: [{ fingerprint: 123 }] }), where: "findings[0].fingerprint" },
  { label: "a finding with a blank fingerprint", content: () => ({ findings: [{ fingerprint: "" }] }), where: "findings[0].fingerprint" },
  { label: "a finding with a whitespace-only fingerprint", content: () => ({ findings: [{ fingerprint: "  " }] }), where: "findings[0].fingerprint" },
  { label: "findings that are strings instead of objects", content: (fp) => ({ findings: [fp] }), where: "findings[0]" },
  { label: "findings with null", content: () => ({ findings: [null] }), where: "findings[0]" },
  { label: "findings that are not a list", content: () => ({ findings: {} }), where: "findings" },
  { label: "a valid fingerprints list next to invalid findings", content: (fp) => ({ fingerprints: [fp], findings: [{}] }), where: "findings[0].fingerprint" },
  { label: "valid findings next to an invalid fingerprints list", content: (fp) => ({ findings: [{ fingerprint: fp }], fingerprints: [123] }), where: "fingerprints[0]" },
  { label: "an object with no fingerprint list", content: (fp) => ({ items: [fp] }), where: "no fingerprint list" },
  { label: "an empty object", content: () => ({}), where: "no fingerprint list" },
  { label: "a bare number", content: () => 5, where: "no fingerprint list" },
  { label: "null", content: () => null, where: "no fingerprint list" },
];

function writeBaseline(name: string, content: unknown): string {
  writeRaw(dir, name, JSON.stringify(content));
  return name;
}

describe("a baseline with any invalid entry is rejected whole, from the flag and from the config", () => {
  it.each(MALFORMED)("rejects $label from --baseline", async ({ content, where }) => {
    const name = writeBaseline("bad-flag.json", content(fingerprint));
    fs.rmSync(historyFile, { force: true });
    const result = await runCli(["ci", dir, "--all", "--json", "--force", "--history", "--baseline", name]);
    expect(result.status).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("Config error");
    expect(result.stderr).toContain("--baseline");
    expect(result.stderr).toContain(name);
    expect(result.stderr).toContain(where);
    expect(fs.existsSync(historyFile)).toBe(false);
  }, 120_000);

  it.each(MALFORMED)("rejects $label from the config baseline", async ({ content, where }) => {
    const name = writeBaseline("bad-config.json", content(fingerprint));
    const config = writeConfig(dir, "cfg-bad-baseline.json", { rules: UNUSED_DEPENDENCY_RULES, ci: { failOn: "warn" }, baseline: name });
    fs.rmSync(historyFile, { force: true });
    const result = await runCli(["ci", dir, "--all", "--json", "--force", "--history", "--config", config]);
    expect(result.status).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("Config error");
    expect(result.stderr).toContain("baseline (config)");
    expect(result.stderr).toContain(name);
    expect(result.stderr).toContain(where);
    expect(fs.existsSync(historyFile)).toBe(false);
  }, 120_000);

  it("never reports PASS for the mixed baseline that used to hide the finding", async () => {
    const control = writeBaseline("good.json", { fingerprints: [fingerprint] });
    const covered = await ciJson(dir, ["--all", "--baseline", control]);
    expect(covered.status).toBe(0);
    expect(covered.ci.verdict).toBe("pass");
    expect(covered.ci.baseline.ignoredFindings).toBe(1);

    const mixed = writeBaseline("mixed.json", { fingerprints: [fingerprint, 123] });
    const result = await runCli(["ci", dir, "--all", "--json", "--force", "--baseline", mixed]);
    expect(result.status).toBe(2);
    expect(result.stdout).not.toContain('"verdict":"pass"');
    expect(result.stdout).toBe("");
  }, 120_000);
});

describe("valid baselines keep working", () => {
  const checkJsonBaseline = async (): Promise<string> => {
    const result = await runCli(["check", dir, "--format", "json", "--force"]);
    expect(() => JSON.parse(result.stdout)).not.toThrow();
    return writeRaw(dir, "check-output.json", result.stdout);
  };

  const COVERING: ReadonlyArray<{ label: string; content: (fp: string) => unknown }> = [
    { label: "an array of fingerprints", content: (fp) => [fp] },
    { label: "a fingerprints object", content: (fp) => ({ fingerprints: [fp] }) },
    { label: "a findings list with extra fields", content: (fp) => ({ version: 2, generatedAt: "now", findings: [{ fingerprint: fp, ruleId: "no-unused-deps", note: "kept" }] }) },
  ];

  const NOT_COVERING: ReadonlyArray<{ label: string; content: unknown }> = [
    { label: "an empty array", content: [] },
    { label: "an empty fingerprints list", content: { fingerprints: [] } },
    { label: "an empty findings list", content: { findings: [] } },
    { label: "opaque non-blank ids", content: ["not-a-hash", "a b:c/d", " padded "] },
    { label: "opaque ids in a findings list", content: { findings: [{ fingerprint: "opaque-id", extra: 1 }], unrelated: true } },
  ];

  it.each(COVERING)("ignores the finding that $label covers, from the flag and from the config", async ({ content }) => {
    const name = writeBaseline("covering.json", content(fingerprint));
    const fromFlag = await ciJson(dir, ["--all", "--baseline", name]);
    expect(fromFlag.status).toBe(0);
    expect(fromFlag.ci.baseline).toMatchObject({ path: name, source: "flag", ignoredFindings: 1 });

    const config = writeConfig(dir, "cfg-good-baseline.json", { rules: UNUSED_DEPENDENCY_RULES, ci: { failOn: "warn" }, baseline: name });
    const fromConfig = await ciJson(dir, ["--all", "--config", config]);
    expect(fromConfig.status).toBe(0);
    expect(fromConfig.ci.baseline).toMatchObject({ path: name, source: "config:baseline", ignoredFindings: 1 });
  }, 120_000);

  it.each(NOT_COVERING)("accepts $label as a baseline that matches nothing", async ({ content }) => {
    const name = writeBaseline("not-covering.json", content);
    const fromFlag = await ciJson(dir, ["--all", "--baseline", name]);
    expect(fromFlag.status).toBe(1);
    expect(fromFlag.ci.baseline).toMatchObject({ source: "flag", ignoredFindings: 0 });

    const config = writeConfig(dir, "cfg-good-baseline.json", { rules: UNUSED_DEPENDENCY_RULES, ci: { failOn: "warn" }, baseline: name });
    const fromConfig = await ciJson(dir, ["--all", "--config", config]);
    expect(fromConfig.status).toBe(1);
    expect(fromConfig.ci.baseline).toMatchObject({ source: "config:baseline", ignoredFindings: 0 });
  }, 120_000);

  it("uses real check JSON as a baseline", async () => {
    const name = await checkJsonBaseline();
    const { status, ci } = await ciJson(dir, ["--all", "--baseline", name]);
    expect(status).toBe(0);
    expect(ci.baseline).toMatchObject({ path: name, ignoredFindings: 1 });
  }, 120_000);

  it("records history for a valid baseline, so the no-history assertion above can fail", async () => {
    const name = writeBaseline("history-ok.json", { fingerprints: [fingerprint] });
    fs.rmSync(historyFile, { force: true });
    const result = await runCli(["ci", dir, "--all", "--json", "--force", "--history", "--baseline", name]);
    expect(result.status).toBe(0);
    expect(fs.existsSync(historyFile)).toBe(true);
  }, 120_000);
});
