import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import {
  ciJson,
  cleanupGateProjects,
  cliPath,
  ensureBuilt,
  gateOf,
  healthJson,
  makeGateProject,
  repoRoot,
  runCli,
  writeConfig,
  writeRaw,
} from "./helpers/gate-project.js";

/**
 * Observed on main 8bdfefa with the fixture in helpers/gate-project.ts:
 * static-coverage health score 75.34, five warnings, defaults `health` 70 and `ci` 0.
 * With an Istanbul artifact that measures every file the same project scores 93.47.
 */
const STATIC_SCORE = 75.34;
const COVERED_SCORE = 93.47;
const WARNINGS = 5;
const SHARED_KEY = "config:thresholds.health.minScore";

beforeAll(() => {
  ensureBuilt();
}, 120_000);

afterAll(() => {
  cleanupGateProjects();
});

describe("projects with no gate settings keep the main behaviour byte for byte", () => {
  let dir = "";

  beforeAll(() => {
    dir = makeGateProject();
  });

  it("health keeps its 70 default and reports where it came from", async () => {
    const { status, health } = await healthJson(dir, []);
    expect(status).toBe(0);
    expect(health.score).toBe(STATIC_SCORE);
    expect(health.minScore).toBe(70);
    expect(health.minScoreSource).toBe("default");
    expect(health.verdict).toBe("pass");
    expect(health.summary).toBe("Health 75.34/70 pass; top risk src/a.ts (8.08).");
  });

  it("health text output is unchanged", async () => {
    const full = await runCli(["health", dir, "--force"]);
    expect(full.status).toBe(0);
    expect(full.stdout.split("\n").slice(0, 3)).toEqual(["Health Score: 75.34 (pass)", "────────────────────────", "Min score: 70"]);
    const compact = await runCli(["health", dir, "--score", "--force"]);
    expect(compact.stdout.trim()).toBe("Health Score: 75.34 (pass, min 70)");
  });

  it("ci keeps its 0 default and reports where it came from", async () => {
    const { status, ci } = await ciJson(dir, ["--all"]);
    expect(status).toBe(0);
    expect(ci.verdict).toBe("pass");
    expect(ci.health.score).toBe(STATIC_SCORE);
    expect(ci.health.minScore).toBe(0);
    expect(ci.health.minScoreSource).toBe("default");
    expect(ci.check.summary.warn).toBe(WARNINGS);
    expect(ci.gates.map((gate) => gate.name)).toEqual(["check", "health"]);
    expect(gateOf(ci, "health")).toMatchObject({ verdict: "pass", threshold: 0, thresholdSource: "default" });
    expect(ci.baseline.ignoredFindings).toBe(0);
    expect(ci.baseline.path).toBeUndefined();
  });

  it("ci text and compact output are unchanged", async () => {
    const expected = "CI PASS [check WARN, health PASS]: 0 error(s), 5 warning(s); health 75.34/0.";
    const summary = await runCli(["ci", dir, "--all", "--summary", "--force"]);
    expect(summary.status).toBe(0);
    expect(summary.stdout.trim()).toBe(expected);
    const text = await runCli(["ci", dir, "--all", "--format", "text", "--force"]);
    expect(text.stdout.split("\n")[0]).toBe(expected);
  });

  it("an explicit max-new flag keeps its wording and exit code", async () => {
    const result = await runCli(["ci", dir, "--all", "--summary", "--max-new", "2", "--force"]);
    expect(result.status).toBe(1);
    expect(result.stdout.trim()).toBe("CI FAIL [check WARN, health PASS, max-new FAIL]: 0 error(s), 5 warning(s); health 75.34/0.");
    const { ci } = await ciJson(dir, ["--all", "--max-new", "2"]);
    expect(gateOf(ci, "max-new")).toMatchObject({
      verdict: "fail",
      summary: "5 finding(s), limit 2",
      threshold: 2,
      thresholdSource: "flag",
    });
  });

  it("explicit score flags keep their wording and report the flag as the source", async () => {
    const ci = await runCli(["ci", dir, "--all", "--summary", "--min-score", "99", "--force"]);
    expect(ci.status).toBe(1);
    expect(ci.stdout.trim()).toBe("CI FAIL [check WARN, health FAIL]: 0 error(s), 5 warning(s); health 75.34/99.");
    const health = await healthJson(dir, ["--min-score", "99"]);
    expect(health.status).toBe(1);
    expect(health.health.minScoreSource).toBe("flag");
    expect(health.health.summary).toBe("Health 75.34/99 fail; top risk src/a.ts (8.08).");
  });
});

describe("ci applies thresholds.health.minScore and ci.minScore", () => {
  let dir = "";

  beforeAll(() => {
    dir = makeGateProject();
    writeConfig(dir, "shared-99.json", { thresholds: { health: { minScore: 99 } } });
    writeConfig(dir, "ci-99.json", { ci: { minScore: 99 } });
    writeConfig(dir, "ci-50-shared-99.json", { ci: { minScore: 50 }, thresholds: { health: { minScore: 99 } } });
    writeConfig(dir, "ci-99-shared-50.json", { ci: { minScore: 99 }, thresholds: { health: { minScore: 50 } } });
    writeConfig(dir, "ci-0-shared-99.json", { ci: { minScore: 0 }, thresholds: { health: { minScore: 99 } } });
    writeConfig(dir, "ci-fraction.json", { ci: { minScore: 75.5 } });
  });

  it("fails on the shared key alone and names it as the source", async () => {
    const { status, ci } = await ciJson(dir, ["--all", "--config", join(dir, "shared-99.json")]);
    expect(status).toBe(1);
    expect(ci.verdict).toBe("fail");
    expect(ci.health).toMatchObject({ score: STATIC_SCORE, minScore: 99, minScoreSource: SHARED_KEY, verdict: "fail" });
    expect(gateOf(ci, "health")).toMatchObject({ verdict: "fail", threshold: 99, thresholdSource: SHARED_KEY });
    expect(ci.check.verdict).toBe("warn");
  });

  it("fails on ci.minScore alone and names it as the source", async () => {
    const { status, ci } = await ciJson(dir, ["--all", "--config", join(dir, "ci-99.json")]);
    expect(status).toBe(1);
    expect(ci.health).toMatchObject({ score: STATIC_SCORE, minScore: 99, minScoreSource: "config:ci.minScore", verdict: "fail" });
    expect(gateOf(ci, "health")).toMatchObject({ verdict: "fail", threshold: 99, thresholdSource: "config:ci.minScore" });
  });

  it("gives the same result from the config as from the flag", async () => {
    const fromConfig = await ciJson(dir, ["--all", "--config", join(dir, "ci-99.json")]);
    const fromFlag = await ciJson(dir, ["--all", "--min-score", "99"]);
    expect(fromFlag.status).toBe(fromConfig.status);
    expect(fromFlag.ci.verdict).toBe(fromConfig.ci.verdict);
    expect(fromFlag.ci.health.score).toBe(fromConfig.ci.health.score);
    expect(fromFlag.ci.health.minScore).toBe(fromConfig.ci.health.minScore);
    expect(fromFlag.ci.health.minScoreSource).toBe("flag");
  });

  it("lets ci.minScore win over the shared key, in both directions", async () => {
    const relaxed = await ciJson(dir, ["--all", "--config", join(dir, "ci-50-shared-99.json")]);
    expect(relaxed.status).toBe(0);
    expect(relaxed.ci.health).toMatchObject({ minScore: 50, minScoreSource: "config:ci.minScore", verdict: "pass" });

    const strict = await ciJson(dir, ["--all", "--config", join(dir, "ci-99-shared-50.json")]);
    expect(strict.status).toBe(1);
    expect(strict.ci.health).toMatchObject({ minScore: 99, minScoreSource: "config:ci.minScore", verdict: "fail" });
  });

  it("treats an explicit 0 as a value, not as unset", async () => {
    const { status, ci } = await ciJson(dir, ["--all", "--config", join(dir, "ci-0-shared-99.json")]);
    expect(status).toBe(0);
    expect(ci.health).toMatchObject({ minScore: 0, minScoreSource: "config:ci.minScore", verdict: "pass" });
  });

  it("lets the flag win over both config keys, in both directions", async () => {
    const relaxed = await ciJson(dir, ["--all", "--config", join(dir, "ci-50-shared-99.json"), "--min-score", "10"]);
    expect(relaxed.status).toBe(0);
    expect(relaxed.ci.health).toMatchObject({ minScore: 10, minScoreSource: "flag", verdict: "pass" });
    expect(gateOf(relaxed.ci, "health").thresholdSource).toBe("flag");

    const strict = await ciJson(dir, ["--all", "--config", join(dir, "ci-99-shared-50.json"), "--min-score", "100"]);
    expect(strict.status).toBe(1);
    expect(strict.ci.health).toMatchObject({ minScore: 100, minScoreSource: "flag", verdict: "fail" });

    const sharedOnly = await ciJson(dir, ["--all", "--config", join(dir, "shared-99.json"), "--min-score", "10"]);
    expect(sharedOnly.status).toBe(0);
    expect(sharedOnly.ci.health).toMatchObject({ minScore: 10, minScoreSource: "flag" });
  });

  it("accepts a fractional config threshold exactly like the flag does", async () => {
    const { status, ci } = await ciJson(dir, ["--all", "--config", join(dir, "ci-fraction.json")]);
    expect(ci.health).toMatchObject({ minScore: 75.5, minScoreSource: "config:ci.minScore", verdict: "fail" });
    expect(status).toBe(1);
  });

  it("finds the config by normal discovery, not only through --config", async () => {
    const discovered = makeGateProject({ thresholds: { health: { minScore: 99 } } });
    const { status, ci } = await ciJson(discovered, ["--all"]);
    expect(status).toBe(1);
    expect(ci.health).toMatchObject({ minScore: 99, minScoreSource: SHARED_KEY, verdict: "fail" });
  });
});

describe("health applies thresholds.health.minScore but not ci.minScore", () => {
  it("fails on the shared key and names it as the source", async () => {
    const dir = makeGateProject({ thresholds: { health: { minScore: 99 } } });
    const { status, health } = await healthJson(dir, []);
    expect(status).toBe(1);
    expect(health).toMatchObject({ score: STATIC_SCORE, minScore: 99, minScoreSource: SHARED_KEY, verdict: "fail" });
  });

  it("applies a config value that is lower or higher than the 70 default", async () => {
    const [lower, higher] = await Promise.all([
      healthJson(makeGateProject({ thresholds: { health: { minScore: 10 } } }), []),
      healthJson(makeGateProject({ thresholds: { health: { minScore: 76 } } }), []),
    ]);
    expect(lower.status).toBe(0);
    expect(lower.health).toMatchObject({ minScore: 10, minScoreSource: SHARED_KEY, verdict: "pass" });
    expect(higher.status).toBe(1);
    expect(higher.health).toMatchObject({ minScore: 76, minScoreSource: SHARED_KEY, verdict: "fail" });
  });

  it("ignores ci.minScore, which is the ci command's own key", async () => {
    const dir = makeGateProject({ ci: { minScore: 99 } });
    const { status, health } = await healthJson(dir, []);
    expect(status).toBe(0);
    expect(health).toMatchObject({ minScore: 70, minScoreSource: "default", verdict: "pass" });
  });

  it("lets the flag win over the config, in both directions", async () => {
    const strictConfig = makeGateProject({ thresholds: { health: { minScore: 99 } } });
    const relaxed = await healthJson(strictConfig, ["--min-score", "50"]);
    expect(relaxed.status).toBe(0);
    expect(relaxed.health).toMatchObject({ minScore: 50, minScoreSource: "flag", verdict: "pass" });

    const relaxedConfig = makeGateProject({ thresholds: { health: { minScore: 50 } } });
    const strict = await healthJson(relaxedConfig, ["--min-score", "99"]);
    expect(strict.status).toBe(1);
    expect(strict.health).toMatchObject({ minScore: 99, minScoreSource: "flag", verdict: "fail" });
  });

  it("gives the same result from the config as from the flag", async () => {
    const fromConfig = await healthJson(makeGateProject({ thresholds: { health: { minScore: 99 } } }), []);
    const fromFlag = await healthJson(makeGateProject(), ["--min-score", "99"]);
    expect(fromFlag.status).toBe(fromConfig.status);
    expect(fromFlag.health.score).toBe(fromConfig.health.score);
    expect(fromFlag.health.verdict).toBe(fromConfig.health.verdict);
  });
});

describe("thresholds apply to a real Istanbul coverage score exactly as to the static one", () => {
  it("scores differently with a real artifact, and the config threshold judges that score", async () => {
    const config = { thresholds: { health: { minScore: 80 } } };
    const staticDir = makeGateProject(config);
    const coveredDir = makeGateProject(config, { coverage: true });

    const staticRun = await healthJson(staticDir, []);
    expect(staticRun.status).toBe(1);
    expect(staticRun.health).toMatchObject({ score: STATIC_SCORE, minScore: 80, minScoreSource: SHARED_KEY, verdict: "fail" });
    expect(staticRun.health.coverage.source).toBe("static-tests");

    const coveredRun = await healthJson(coveredDir, []);
    expect(coveredRun.status).toBe(0);
    expect(coveredRun.health).toMatchObject({ score: COVERED_SCORE, minScore: 80, minScoreSource: SHARED_KEY, verdict: "pass" });
    expect(coveredRun.health.coverage.source).toBe("istanbul");
  });

  it("fails the real-coverage score when the threshold is above it, for health and ci", async () => {
    const dir = makeGateProject({ thresholds: { health: { minScore: 95 } } }, { coverage: true });
    const health = await healthJson(dir, []);
    expect(health.status).toBe(1);
    expect(health.health).toMatchObject({ score: COVERED_SCORE, minScore: 95, minScoreSource: SHARED_KEY, verdict: "fail" });

    const ci = await ciJson(dir, ["--all"]);
    expect(ci.status).toBe(1);
    expect(ci.ci.health).toMatchObject({ score: COVERED_SCORE, minScore: 95, minScoreSource: SHARED_KEY, verdict: "fail" });
    expect(ci.ci.health.coverage.source).toBe("istanbul");

    const ciKey = makeGateProject({ ci: { minScore: 95 } }, { coverage: true });
    const keyed = await ciJson(ciKey, ["--all"]);
    expect(keyed.status).toBe(1);
    expect(keyed.ci.health).toMatchObject({ score: COVERED_SCORE, minScore: 95, minScoreSource: "config:ci.minScore" });
  });

  it("matches the flag value on the same real-coverage score", async () => {
    const dir = makeGateProject({}, { coverage: true });
    const fromFlag = await ciJson(dir, ["--all", "--min-score", "95"]);
    expect(fromFlag.status).toBe(1);
    expect(fromFlag.ci.health).toMatchObject({ score: COVERED_SCORE, minScore: 95, minScoreSource: "flag", verdict: "fail" });

    const passing = await ciJson(dir, ["--all", "--min-score", "90"]);
    expect(passing.status).toBe(0);
    expect(passing.ci.health).toMatchObject({ score: COVERED_SCORE, minScore: 90, verdict: "pass" });
  });
});

describe("ci.maxNew", () => {
  let dir = "";

  beforeAll(() => {
    dir = makeGateProject();
    writeConfig(dir, "max-4.json", { ci: { maxNew: 4 } });
    writeConfig(dir, "max-5.json", { ci: { maxNew: 5 } });
    writeConfig(dir, "max-0.json", { ci: { maxNew: 0 } });
  });

  it("fails when findings exceed the configured limit and names the source", async () => {
    const { status, ci } = await ciJson(dir, ["--all", "--config", join(dir, "max-4.json")]);
    expect(status).toBe(1);
    expect(ci.verdict).toBe("fail");
    expect(gateOf(ci, "max-new")).toMatchObject({
      verdict: "fail",
      summary: "5 finding(s), limit 4 (config:ci.maxNew)",
      threshold: 4,
      thresholdSource: "config:ci.maxNew",
    });
  });

  it("passes at the limit, and treats 0 as a real limit", async () => {
    const atLimit = await ciJson(dir, ["--all", "--config", join(dir, "max-5.json")]);
    expect(atLimit.status).toBe(0);
    expect(gateOf(atLimit.ci, "max-new")).toMatchObject({ verdict: "pass", threshold: 5, thresholdSource: "config:ci.maxNew" });

    const zero = await ciJson(dir, ["--all", "--config", join(dir, "max-0.json")]);
    expect(zero.status).toBe(1);
    expect(gateOf(zero.ci, "max-new")).toMatchObject({ verdict: "fail", threshold: 0, thresholdSource: "config:ci.maxNew" });
  });

  it("gives the same result from the config as from the flag", async () => {
    const fromFlag = await ciJson(dir, ["--all", "--max-new", "4"]);
    expect(fromFlag.status).toBe(1);
    expect(gateOf(fromFlag.ci, "max-new")).toMatchObject({ verdict: "fail", threshold: 4, thresholdSource: "flag" });
  });

  it("lets the flag win over the config, in both directions", async () => {
    const relaxed = await ciJson(dir, ["--all", "--config", join(dir, "max-0.json"), "--max-new", "5"]);
    expect(relaxed.status).toBe(0);
    expect(gateOf(relaxed.ci, "max-new")).toMatchObject({ verdict: "pass", threshold: 5, thresholdSource: "flag", summary: "5 finding(s), limit 5" });

    const strict = await ciJson(dir, ["--all", "--config", join(dir, "max-5.json"), "--max-new", "4"]);
    expect(strict.status).toBe(1);
    expect(gateOf(strict.ci, "max-new")).toMatchObject({ verdict: "fail", threshold: 4, thresholdSource: "flag" });
  });

  it("adds no max-new gate when neither a flag nor the config sets one", async () => {
    const { ci } = await ciJson(dir, ["--all"]);
    expect(ci.gates.map((gate) => gate.name)).toEqual(["check", "health"]);
  });
});

describe("baseline from the config and from the flag", () => {
  let dir = "";
  let fingerprints: string[] = [];

  beforeAll(async () => {
    dir = makeGateProject();
    fingerprints = (await ciJson(dir, ["--all"])).ci.check.findings.map((finding) => finding.fingerprint);
    writeRaw(dir, "baseline-all.json", JSON.stringify({ fingerprints }));
    writeRaw(dir, "baseline-none.json", JSON.stringify({ fingerprints: ["012345abcdef"] }));
    writeRaw(dir, "baseline-empty.json", "[]");
    writeRaw(dir, "baseline-not-json.json", "{ nope");
    writeRaw(dir, "baseline-wrong-shape.json", JSON.stringify({ items: fingerprints }));
    writeConfig(dir, "cfg-all.json", { ci: { failOn: "warn" }, baseline: "baseline-all.json" });
    writeConfig(dir, "cfg-none.json", { ci: { failOn: "warn" }, baseline: "baseline-none.json" });
    writeConfig(dir, "cfg-missing.json", { ci: { failOn: "warn" }, baseline: "no-such-baseline.json" });
    writeConfig(dir, "cfg-not-json.json", { ci: { failOn: "warn" }, baseline: "baseline-not-json.json" });
    writeConfig(dir, "cfg-no-baseline.json", { ci: { failOn: "warn" } });
  }, 120_000);

  it("starts from five distinct findings", () => {
    expect(fingerprints).toHaveLength(WARNINGS);
    expect(new Set(fingerprints).size).toBe(WARNINGS);
  });

  it("control: without a baseline failOn=warn fails on all five findings", async () => {
    const { status, ci } = await ciJson(dir, ["--all", "--config", join(dir, "cfg-no-baseline.json")]);
    expect(status).toBe(1);
    expect(ci.check.summary.warn).toBe(WARNINGS);
    expect(ci.baseline.ignoredFindings).toBe(0);
    expect(ci.baseline.path).toBeUndefined();
    expect(ci.baseline.source).toBeUndefined();
  });

  it("honours a config baseline that covers every finding", async () => {
    const { status, ci } = await ciJson(dir, ["--all", "--config", join(dir, "cfg-all.json")]);
    expect(status).toBe(0);
    expect(ci.verdict).toBe("pass");
    expect(ci.baseline).toMatchObject({ path: "baseline-all.json", source: "config:baseline", ignoredFindings: WARNINGS });
    expect(ci.check.summary.warn).toBe(0);
  });

  it("gives the same result from the config as from the flag", async () => {
    const fromFlag = await ciJson(dir, ["--all", "--config", join(dir, "cfg-no-baseline.json"), "--baseline", "baseline-all.json"]);
    expect(fromFlag.status).toBe(0);
    expect(fromFlag.ci.baseline).toMatchObject({ path: "baseline-all.json", source: "flag", ignoredFindings: WARNINGS });
  });

  it("lets the flag win over the config, in both directions", async () => {
    const relaxed = await ciJson(dir, ["--all", "--config", join(dir, "cfg-none.json"), "--baseline", "baseline-all.json"]);
    expect(relaxed.status).toBe(0);
    expect(relaxed.ci.baseline).toMatchObject({ path: "baseline-all.json", source: "flag", ignoredFindings: WARNINGS });

    const strict = await ciJson(dir, ["--all", "--config", join(dir, "cfg-all.json"), "--baseline", "baseline-none.json"]);
    expect(strict.status).toBe(1);
    expect(strict.ci.baseline).toMatchObject({ path: "baseline-none.json", source: "flag", ignoredFindings: 0 });
  });

  it("does not read a config baseline that the flag replaces, even when that file is missing", async () => {
    const { status, ci } = await ciJson(dir, ["--all", "--config", join(dir, "cfg-missing.json"), "--baseline", "baseline-all.json"]);
    expect(status).toBe(0);
    expect(ci.baseline).toMatchObject({ source: "flag", ignoredFindings: WARNINGS });
  });

  it("accepts an empty baseline list as a real baseline that matches nothing", async () => {
    const { status, ci } = await ciJson(dir, ["--all", "--config", join(dir, "cfg-no-baseline.json"), "--baseline", "baseline-empty.json"]);
    expect(status).toBe(1);
    expect(ci.baseline).toMatchObject({ source: "flag", ignoredFindings: 0 });
  });

  it("rejects a --baseline file that does not exist instead of using an empty baseline", async () => {
    const result = await runCli(["ci", dir, "--all", "--json", "--force", "--baseline", "no-such-baseline.json"]);
    expect(result.status).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("--baseline");
    expect(result.stderr).toContain("no-such-baseline.json");
  });

  it("rejects a config baseline that does not exist, naming the config key", async () => {
    const result = await runCli(["ci", dir, "--all", "--json", "--force", "--config", join(dir, "cfg-missing.json")]);
    expect(result.status).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("baseline");
    expect(result.stderr).toContain("no-such-baseline.json");
  });

  const unusableBaselines: ReadonlyArray<{ label: string; args: (root: string) => string[]; fragment: string }> = [
    { label: "is not JSON", args: () => ["--baseline", "baseline-not-json.json"], fragment: "baseline-not-json.json" },
    { label: "has no fingerprint list", args: () => ["--baseline", "baseline-wrong-shape.json"], fragment: "baseline-wrong-shape.json" },
    { label: "is a directory", args: () => ["--baseline", "src"], fragment: "src" },
    { label: "comes from a config and is not JSON", args: (root) => ["--config", join(root, "cfg-not-json.json")], fragment: "baseline-not-json.json" },
  ];

  it.each(unusableBaselines)("rejects a baseline that $label", async ({ args, fragment }) => {
    const result = await runCli(["ci", dir, "--all", "--json", "--force", ...args(dir)]);
    expect(result.status).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain(fragment);
  });
});

describe("ci.gate and ci.base reach the ci command", () => {
  let dir = "";

  beforeAll(() => {
    dir = makeGateProject({}, { changeCommit: true });
    writeConfig(dir, "gate-all.json", { ci: { gate: "all" } });
    writeConfig(dir, "gate-new-only.json", { ci: { gate: "new-only" } });
    writeConfig(dir, "gate-new-only-base.json", { ci: { gate: "new-only", base: "HEAD~1" } });
    writeConfig(dir, "gate-new-only-bad-base.json", { ci: { gate: "new-only", base: "no-such-ref" } });
  });

  it("control: new-only against HEAD~1 sees only the finding in the changed file", async () => {
    const { ci } = await ciJson(dir, ["--base", "HEAD~1"]);
    expect(ci.newOnly).toBe(true);
    expect(ci.check.summary.warn).toBe(1);
  });

  it("honours ci.gate=all, which the ci command used to override", async () => {
    const { ci } = await ciJson(dir, ["--base", "HEAD~1", "--config", join(dir, "gate-all.json")]);
    expect(ci.newOnly).toBe(false);
    expect(ci.check.summary.warn).toBe(WARNINGS + 1);
  });

  it("lets --new-only and --all win over the config", async () => {
    const forcedNew = await ciJson(dir, ["--base", "HEAD~1", "--config", join(dir, "gate-all.json"), "--new-only"]);
    expect(forcedNew.ci.newOnly).toBe(true);
    expect(forcedNew.ci.check.summary.warn).toBe(1);

    const forcedAll = await ciJson(dir, ["--base", "HEAD~1", "--config", join(dir, "gate-new-only.json"), "--all"]);
    expect(forcedAll.ci.newOnly).toBe(false);
    expect(forcedAll.ci.check.summary.warn).toBe(WARNINGS + 1);
  });

  it("honours ci.base, which the ci command used to override with origin/main", async () => {
    const { ci } = await ciJson(dir, ["--config", join(dir, "gate-new-only-base.json")]);
    expect(ci.base).toBe("HEAD~1");
    expect(ci.newOnly).toBe(true);
    expect(ci.check.summary.warn).toBe(1);
  });

  it("lets --base win over ci.base", async () => {
    const { ci } = await ciJson(dir, ["--config", join(dir, "gate-new-only-bad-base.json"), "--base", "HEAD~1"]);
    expect(ci.base).toBe("HEAD~1");
    expect(ci.check.summary.warn).toBe(1);
  });

  it("falls back to new-only against origin/main when nothing sets them", async () => {
    const { ci } = await ciJson(dir, []);
    expect(ci.newOnly).toBe(true);
    expect(ci.base).toBe("origin/main");
  });

  it("rejects --all together with --new-only instead of silently picking one", async () => {
    const result = await runCli(["ci", dir, "--all", "--new-only", "--json", "--force"]);
    expect(result.status).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("--all");
    expect(result.stderr).toContain("--new-only");
  });
});

describe("ci --comment", () => {
  let dir = "";

  beforeAll(() => {
    dir = makeGateProject();
  });

  it.each(["typo", "Markdown", ""])("rejects --comment %j with a usage error", async (value) => {
    const result = await runCli(["ci", dir, "--all", "--comment", value, "--force"]);
    expect(result.status).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("--comment");
    expect(result.stderr).toContain("markdown");
  });

  it("still renders the PR comment for --comment markdown", async () => {
    const result = await runCli(["ci", dir, "--all", "--comment", "markdown", "--force"]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("## Codebase Intelligence CI");
    expect(result.stdout).toContain("<!-- codebase-intelligence:ci-pr-comment-github -->");
  });
});

describe("invalid gate values in the config are config errors that name the field", () => {
  const cases: ReadonlyArray<{ label: string; config: Record<string, unknown>; path: string; message?: string }> = [
    { label: "thresholds.health.minScore above 100", config: { thresholds: { health: { minScore: 101 } } }, path: "thresholds.health.minScore" },
    { label: "thresholds.health.minScore below 0", config: { thresholds: { health: { minScore: -1 } } }, path: "thresholds.health.minScore" },
    { label: "thresholds.health.minScore as a string", config: { thresholds: { health: { minScore: "80" } } }, path: "thresholds.health.minScore" },
    { label: "ci.minScore above 100", config: { ci: { minScore: 100.5 } }, path: "ci.minScore" },
    { label: "ci.minScore below 0", config: { ci: { minScore: -0.5 } }, path: "ci.minScore" },
    { label: "ci.maxNew below 0", config: { ci: { maxNew: -1 } }, path: "ci.maxNew" },
    { label: "ci.maxNew fractional", config: { ci: { maxNew: 1.5 } }, path: "ci.maxNew" },
    { label: "ci.maxNew as a string", config: { ci: { maxNew: "3" } }, path: "ci.maxNew" },
    { label: "ci.maxNew beyond the safe integers", config: { ci: { maxNew: 1e300 } }, path: "ci.maxNew" },
    { label: "baseline as a number", config: { baseline: 5 }, path: "baseline" },
    { label: "an empty baseline path", config: { baseline: "" }, path: "baseline" },
    { label: "ci.tolerance of 0", config: { ci: { tolerance: 0 } }, path: "ci.tolerance", message: "not supported" },
    { label: "ci.tolerance of 5", config: { ci: { tolerance: 5 } }, path: "ci.tolerance", message: "ci.maxNew" },
  ];

  it.each(cases)("ci rejects $label with exit 2 and the field path", async ({ config, path: field, message }) => {
    const dir = makeGateProject(config);
    const result = await runCli(["ci", dir, "--all", "--json", "--force"]);
    expect(result.status).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("Config error");
    expect(result.stderr).toContain(field);
    if (message) expect(result.stderr).toContain(message);
  });

  it.each(cases)("health rejects $label with exit 2 and the field path", async ({ config, path: field, message }) => {
    const dir = makeGateProject(config);
    const result = await runCli(["health", dir, "--json", "--force"]);
    expect(result.status).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("Config error");
    expect(result.stderr).toContain(field);
    if (message) expect(result.stderr).toContain(message);
  });

  it("check rejects ci.tolerance too, because every command loads the same config", async () => {
    const dir = makeGateProject({ ci: { tolerance: 5 } });
    const result = await runCli(["check", dir, "--force"]);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("ci.tolerance");
  });

  it("accepts the documented boundary values", async () => {
    const dir = makeGateProject({ thresholds: { health: { minScore: 100 } }, ci: { minScore: 0, maxNew: 0 } });
    const { status, ci } = await ciJson(dir, ["--all"]);
    expect(ci.health).toMatchObject({ minScore: 0, minScoreSource: "config:ci.minScore" });
    expect(gateOf(ci, "max-new")).toMatchObject({ threshold: 0, thresholdSource: "config:ci.maxNew" });
    expect(status).toBe(1);
  });
});

describe("every output format shows the threshold that a config applied", () => {
  let dir = "";

  beforeAll(() => {
    dir = makeGateProject({ thresholds: { health: { minScore: 99 } }, ci: { maxNew: 4 } });
  });

  it("compact and text lead with the verdict, the threshold and its source", async () => {
    const expected =
      "CI FAIL [check WARN, health FAIL, max-new FAIL]: 0 error(s), 5 warning(s); health 75.34/99 (config:thresholds.health.minScore).";
    const [summary, compact, text] = await Promise.all([
      runCli(["ci", dir, "--all", "--summary", "--force"]),
      runCli(["ci", dir, "--all", "--force"]),
      runCli(["ci", dir, "--all", "--format", "text", "--force"]),
    ]);
    for (const result of [summary, compact, text]) {
      expect(result.status).toBe(1);
      expect(result.stdout.split("\n")[0]).toBe(expected);
    }
  });

  it("markdown and PR comments carry the threshold and source in the gate table", async () => {
    for (const format of ["markdown", "pr-comment-github", "pr-comment-gitlab"]) {
      const result = await runCli(["ci", dir, "--all", "--format", format, "--force"]);
      expect(result.status).toBe(1);
      expect(result.stdout).toContain("**Verdict:** FAIL");
      expect(result.stdout).toContain("| health | fail | Health 75.34/99 (config:thresholds.health.minScore) fail; top risk src/a.ts (8.08). |");
      expect(result.stdout).toContain("| max-new | fail | 5 finding(s), limit 4 (config:ci.maxNew) |");
    }
  });

  it("annotations name the threshold and source on the failing gates", async () => {
    const result = await runCli(["ci", dir, "--all", "--format", "annotations", "--force"]);
    expect(result.status).toBe(1);
    expect(result.stdout).toContain(
      "CI FAIL (check warn; health fail [config:thresholds.health.minScore=99]; max-new fail [config:ci.maxNew=4])",
    );
  });

  it("json lists each gate's threshold and source", async () => {
    const { status, ci } = await ciJson(dir, ["--all"]);
    expect(status).toBe(1);
    expect(gateOf(ci, "check").threshold).toBeUndefined();
    expect(gateOf(ci, "health")).toMatchObject({ threshold: 99, thresholdSource: SHARED_KEY });
    expect(gateOf(ci, "max-new")).toMatchObject({ threshold: 4, thresholdSource: "config:ci.maxNew" });
  });

  it("health text names the config key that set the threshold", async () => {
    const full = await runCli(["health", dir, "--force"]);
    expect(full.status).toBe(1);
    expect(full.stdout).toContain("Health Score: 75.34 (fail)");
    expect(full.stdout).toContain("Min score: 99 (config:thresholds.health.minScore)");
    const compact = await runCli(["health", dir, "--score", "--force"]);
    expect(compact.stdout.trim()).toBe("Health Score: 75.34 (fail, min 99, config:thresholds.health.minScore)");
  });

  it("every format agrees with the exit code when only the config sets the threshold", async () => {
    const formats = ["compact", "text", "markdown", "pr-comment-github", "pr-comment-gitlab", "badge", "sarif", "annotations", "codeclimate", "json"];
    const results = await Promise.all(formats.map((format) => runCli(["ci", dir, "--all", "--format", format, "--force"])));
    for (const result of results) expect(result.status).toBe(1);
  });
});

describe("get_health_score uses the same effective threshold and reports its source", () => {
  const toolSchema = z.object({
    score: z.number(),
    minScore: z.number(),
    minScoreSource: z.string().optional(),
    verdict: z.string(),
  });
  const errorSchema = z.object({ error: z.string() });

  async function callHealthTool(dir: string, args: Record<string, unknown>): Promise<{ isError: boolean; text: string }> {
    const transport = new StdioClientTransport({ command: "node", args: [cliPath, dir, "--force"], cwd: repoRoot, stderr: "pipe" });
    const client = new Client({ name: "config-gates-e2e", version: "0.1.0" });
    await client.connect(transport);
    try {
      const result = await client.callTool({ name: "get_health_score", arguments: args });
      const content = z.array(z.object({ text: z.string() })).parse(result.content);
      return { isError: result.isError === true, text: content[0]?.text ?? "" };
    } finally {
      await client.close();
      await transport.close();
    }
  }

  it("keeps the 70 default when nothing sets a threshold", async () => {
    const dir = makeGateProject();
    const call = await callHealthTool(dir, {});
    expect(call.isError).toBe(false);
    expect(toolSchema.parse(JSON.parse(call.text))).toMatchObject({ score: STATIC_SCORE, minScore: 70, minScoreSource: "default", verdict: "pass" });
  }, 120_000);

  it("applies thresholds.health.minScore and reports it", async () => {
    const dir = makeGateProject({ thresholds: { health: { minScore: 99 } } });
    const call = await callHealthTool(dir, {});
    expect(call.isError).toBe(false);
    expect(toolSchema.parse(JSON.parse(call.text))).toMatchObject({ score: STATIC_SCORE, minScore: 99, minScoreSource: SHARED_KEY, verdict: "fail" });
  }, 120_000);

  it("lets an explicit minScore argument win over the config", async () => {
    const dir = makeGateProject({ thresholds: { health: { minScore: 99 } } });
    const call = await callHealthTool(dir, { minScore: 50 });
    expect(toolSchema.parse(JSON.parse(call.text))).toMatchObject({ minScore: 50, minScoreSource: "flag", verdict: "pass" });
  }, 120_000);

  it("returns an error naming the field when the config value is invalid", async () => {
    const dir = makeGateProject({ thresholds: { health: { minScore: 101 } } });
    const call = await callHealthTool(dir, {});
    expect(call.isError).toBe(true);
    expect(errorSchema.parse(JSON.parse(call.text)).error).toContain("thresholds.health.minScore");
  }, 120_000);
});
