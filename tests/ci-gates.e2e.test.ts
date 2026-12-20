import { execFile, execFileSync, execSync } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..");
const cli = path.join(repoRoot, "dist", "cli.js");
const pexec = promisify(execFile);

interface RunResult {
  status: number;
  stdout: string;
  stderr: string;
}

const verdictSchema = z.enum(["pass", "warn", "fail"]);
const ciSchema = z.object({
  verdict: z.enum(["pass", "fail"]),
  exitCode: z.number(),
  gates: z.array(z.object({ name: z.string(), verdict: verdictSchema, summary: z.string() })),
  check: z.object({
    verdict: verdictSchema,
    summary: z.object({ error: z.number(), warn: z.number() }),
    findings: z.array(z.object({ fingerprint: z.string() })),
  }),
  health: z.object({ score: z.number(), minScore: z.number(), verdict: z.enum(["pass", "fail"]) }),
  baseline: z.object({ ignoredFindings: z.number() }),
});
type CiJson = z.infer<typeof ciSchema>;

const healthSchema = z.object({ minScore: z.number(), verdict: z.enum(["pass", "fail"]) });

beforeAll(() => {
  if (!fs.existsSync(cli)) execSync("pnpm build", { cwd: repoRoot, stdio: "inherit" });
}, 120_000);

async function run(args: readonly string[]): Promise<RunResult> {
  try {
    const { stdout, stderr } = await pexec("node", [cli, ...args], {
      cwd: repoRoot,
      encoding: "utf-8",
      maxBuffer: 20 * 1024 * 1024,
    });
    return { status: 0, stdout, stderr };
  } catch (e) {
    const failure = z
      .object({ code: z.union([z.number(), z.string()]).optional(), stdout: z.string().optional(), stderr: z.string().optional() })
      .parse(e);
    return {
      status: typeof failure.code === "number" ? failure.code : 1,
      stdout: failure.stdout ?? "",
      stderr: failure.stderr ?? "",
    };
  }
}

function git(dir: string, args: string[]): void {
  execFileSync("git", ["-c", "core.hooksPath=/dev/null", ...args], { cwd: dir, stdio: "ignore" });
}

const FILES: Record<string, string> = {
  "tsconfig.json": JSON.stringify({ compilerOptions: { target: "ES2022", module: "Node16", moduleResolution: "Node16" } }),
  "src/a.ts": 'import { b } from "./b.js";\n// one\nexport function a(flag: boolean): number {\n  // two\n  if (flag) { return b(); }\n  return 1;\n}\n',
  "src/b.ts": "export function b(): number {\n  // three\n  return 2;\n}\n// four\n",
  "src/c.ts": "export const c = 3;\n// five\n",
};

const RULES = {
  "no-circular-deps": "off",
  "no-dead-exports": "off",
  "no-dead-files": "off",
  "no-unused-deps": "off",
  "no-duplication": "off",
  "no-boundary-violations": "off",
  "max-cyclomatic-complexity": "off",
  "no-divergent-paths": "off",
  "no-secrets": "off",
  "no-comments": "warn",
};

const created: string[] = [];

afterAll(() => {
  for (const dir of created.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function makeProject(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cbi-ci-gates-"));
  created.push(dir);
  for (const [rel, content] of Object.entries(FILES)) {
    const full = path.join(dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
  fs.writeFileSync(path.join(dir, "codebase-intelligence.json"), JSON.stringify({ rules: RULES }));
  git(dir, ["init"]);
  git(dir, ["config", "user.email", "test@example.com"]);
  git(dir, ["config", "user.name", "Test User"]);
  git(dir, ["add", "."]);
  git(dir, ["commit", "-m", "base"]);
  return dir;
}

function writeJson(dir: string, name: string, value: unknown): string {
  const file = path.join(dir, name);
  fs.writeFileSync(file, JSON.stringify(value));
  return file;
}

function parseCi(stdout: string): CiJson {
  return ciSchema.parse(JSON.parse(stdout));
}

async function ciJson(dir: string, args: readonly string[]): Promise<{ status: number; ci: CiJson }> {
  const result = await run(["ci", dir, "--all", "--json", "--force", ...args]);
  return { status: result.status, ci: parseCi(result.stdout) };
}

describe("ci numeric flags are validated at the CLI boundary", () => {
  let dir = "";
  let findingCount = 0;

  beforeAll(async () => {
    dir = makeProject();
    findingCount = (await ciJson(dir, [])).ci.check.summary.warn;
  }, 120_000);

  it("has enough findings for the max-new boundary to mean something", () => {
    expect(findingCount).toBeGreaterThanOrEqual(4);
  });

  it.each(["typo", "-1", "1.5", "1e2", "0x10", "", "  ", "Infinity"])("ci rejects --max-new %j with a usage error", async (value) => {
    const result = await run(["ci", dir, "--all", "--max-new", value, "--json", "--force"]);
    expect(result.status).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("--max-new");
  });

  it.each(["typo", "-1", "101", "100.5", "NaN", "Infinity", "1e1", "", "  ", "50%"])("ci rejects --min-score %j with a usage error", async (value) => {
    const result = await run(["ci", dir, "--all", "--min-score", value, "--json", "--force"]);
    expect(result.status).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("--min-score");
  });

  it.each(["typo", "-1", "101", "NaN", "", "  "])("health rejects --min-score %j with a usage error", async (value) => {
    const result = await run(["health", dir, "--min-score", value, "--json", "--force"]);
    expect(result.status).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("--min-score");
  });

  it("never reports PASS while the max-new gate fails", async () => {
    const result = await run(["ci", dir, "--all", "--max-new", "typo", "--json", "--force"]);
    expect(result.status).not.toBe(0);
  });

  it("treats --max-new as an inclusive limit on the findings left after the baseline", async () => {
    const below = await ciJson(dir, ["--max-new", String(findingCount - 1)]);
    expect(below.status).toBe(1);
    expect(below.ci.verdict).toBe("fail");
    expect(below.ci.gates.find((gate) => gate.name === "max-new")?.verdict).toBe("fail");

    const at = await ciJson(dir, ["--max-new", String(findingCount)]);
    expect(at.status).toBe(0);
    expect(at.ci.verdict).toBe("pass");
    expect(at.ci.gates.find((gate) => gate.name === "max-new")?.verdict).toBe("pass");

    const zero = await ciJson(dir, ["--max-new", "0"]);
    expect(zero.status).toBe(1);
    expect(zero.ci.verdict).toBe("fail");
  });

  it("accepts a --max-new above 100, since only --min-score is capped at 100", async () => {
    const result = await ciJson(dir, ["--max-new", "101"]);
    expect(result.status).toBe(0);
    expect(result.ci.gates.find((gate) => gate.name === "max-new")?.verdict).toBe("pass");
  });

  it("states the max-new count and limit without claiming a comparison that may be false", async () => {
    const limit = findingCount - 1;
    const expected = `${String(findingCount)} finding(s), limit ${String(limit)}`;
    const failing = await ciJson(dir, ["--max-new", String(limit)]);
    expect(failing.ci.gates.find((gate) => gate.name === "max-new")?.summary).toBe(expected);
    for (const format of ["markdown", "pr-comment-github", "pr-comment-gitlab"]) {
      const rendered = await run(["ci", dir, "--all", "--force", "--max-new", String(limit), "--format", format]);
      expect(rendered.status).toBe(1);
      expect(rendered.stdout).toContain(`| max-new | fail | ${expected} |`);
      expect(rendered.stdout).not.toContain("<=");
    }
    const passing = await ciJson(dir, ["--max-new", String(findingCount)]);
    expect(passing.ci.gates.find((gate) => gate.name === "max-new")?.summary).toBe(
      `${String(findingCount)} finding(s), limit ${String(findingCount)}`,
    );
  });

  it("accepts fractional and boundary score thresholds on ci", async () => {
    const fractional = await ciJson(dir, ["--min-score", "72.5"]);
    expect(fractional.ci.health.minScore).toBe(72.5);
    expect(fractional.status).toBe(fractional.ci.health.score >= 72.5 ? 0 : 1);

    const zero = await ciJson(dir, ["--min-score", "0"]);
    expect(zero.status).toBe(0);
    expect(zero.ci.health.minScore).toBe(0);

    const hundred = await ciJson(dir, ["--min-score", "100"]);
    expect(hundred.ci.health.minScore).toBe(100);
    expect(hundred.ci.health.score).toBeLessThan(100);
    expect(hundred.status).toBe(1);
    expect(hundred.ci.verdict).toBe("fail");
    expect(hundred.ci.gates.find((gate) => gate.name === "health")?.verdict).toBe("fail");
  });

  it("accepts a fractional score threshold on health", async () => {
    const result = await run(["health", dir, "--min-score", "72.5", "--json", "--force"]);
    const health = healthSchema.parse(JSON.parse(result.stdout));
    expect(health.minScore).toBe(72.5);
    expect(result.status).toBe(health.verdict === "pass" ? 0 : 1);
  });
});

describe("ci keeps the effective config gates when a baseline is given", () => {
  let dir = "";
  let findingCount = 0;
  let fingerprints: string[] = [];
  let failOnWarn = "";
  let failOnNever = "";
  let maxWarningsBelow = "";
  let maxWarningsAtBaselined = "";
  let none = "";
  let one = "";
  let two = "";
  let everything = "";

  beforeAll(async () => {
    dir = makeProject();
    const plain = (await ciJson(dir, [])).ci;
    findingCount = plain.check.summary.warn;
    fingerprints = plain.check.findings.map((finding) => finding.fingerprint);
    failOnWarn = writeJson(dir, "cfg-fail-on-warn.json", { rules: RULES, ci: { failOn: "warn" } });
    failOnNever = writeJson(dir, "cfg-fail-on-never.json", { rules: RULES, ci: { failOn: "never" } });
    maxWarningsBelow = writeJson(dir, "cfg-max-warnings-below.json", { rules: RULES, ci: { maxWarnings: findingCount - 2 } });
    maxWarningsAtBaselined = writeJson(dir, "cfg-max-warnings-at.json", { rules: RULES, ci: { maxWarnings: findingCount - 1 } });
    none = writeJson(dir, "baseline-none.json", { fingerprints: ["012345abcdef"] });
    one = writeJson(dir, "baseline-one.json", { fingerprints: fingerprints.slice(0, 1) });
    two = writeJson(dir, "baseline-two.json", fingerprints.slice(0, 2));
    everything = writeJson(dir, "baseline-everything.json", { findings: fingerprints.map((fingerprint) => ({ fingerprint })) });
  }, 120_000);

  it("starts from enough distinct findings", () => {
    expect(findingCount).toBeGreaterThanOrEqual(4);
    expect(new Set(fingerprints).size).toBe(findingCount);
  });

  it("controls: without a baseline both config gates already fail", async () => {
    const warn = await ciJson(dir, ["--config", failOnWarn]);
    expect(warn.status).toBe(1);
    expect(warn.ci.check.verdict).toBe("fail");
    const cap = await ciJson(dir, ["--config", maxWarningsBelow]);
    expect(cap.status).toBe(1);
    expect(cap.ci.check.verdict).toBe("fail");
  });

  it("failOn=warn still fails with a baseline that matches nothing", async () => {
    const result = await ciJson(dir, ["--config", failOnWarn, "--baseline", none]);
    expect(result.status).toBe(1);
    expect(result.ci.verdict).toBe("fail");
    expect(result.ci.baseline.ignoredFindings).toBe(0);
    expect(result.ci.check.summary.warn).toBe(findingCount);
    expect(result.ci.gates.find((gate) => gate.name === "check")?.verdict).toBe("fail");
  });

  it("failOn=warn still fails with a baseline that suppresses one real finding", async () => {
    const result = await ciJson(dir, ["--config", failOnWarn, "--baseline", one]);
    expect(result.status).toBe(1);
    expect(result.ci.verdict).toBe("fail");
    expect(result.ci.baseline.ignoredFindings).toBe(1);
    expect(result.ci.check.summary.warn).toBe(findingCount - 1);
    expect(result.ci.gates.find((gate) => gate.name === "check")?.verdict).toBe("fail");
  });

  it("maxWarnings still fails with a baseline that matches nothing", async () => {
    const result = await ciJson(dir, ["--config", maxWarningsBelow, "--baseline", none]);
    expect(result.status).toBe(1);
    expect(result.ci.verdict).toBe("fail");
    expect(result.ci.baseline.ignoredFindings).toBe(0);
    expect(result.ci.check.summary.warn).toBe(findingCount);
  });

  it("maxWarnings still fails when the baseline suppresses one finding but too many remain", async () => {
    const result = await ciJson(dir, ["--config", maxWarningsBelow, "--baseline", one]);
    expect(result.status).toBe(1);
    expect(result.ci.verdict).toBe("fail");
    expect(result.ci.baseline.ignoredFindings).toBe(1);
    expect(result.ci.check.summary.warn).toBe(findingCount - 1);
  });

  it("control: a baseline that brings the warnings under maxWarnings passes", async () => {
    const result = await ciJson(dir, ["--config", maxWarningsBelow, "--baseline", two]);
    expect(result.ci.baseline.ignoredFindings).toBe(2);
    expect(result.ci.check.summary.warn).toBe(findingCount - 2);
    expect(result.status).toBe(0);
    expect(result.ci.verdict).toBe("pass");

    const atLimit = await ciJson(dir, ["--config", maxWarningsAtBaselined, "--baseline", one]);
    expect(atLimit.ci.check.summary.warn).toBe(findingCount - 1);
    expect(atLimit.status).toBe(0);
    expect(atLimit.ci.verdict).toBe("pass");
  });

  it("control: failOn=warn passes once the baseline covers every finding", async () => {
    const result = await ciJson(dir, ["--config", failOnWarn, "--baseline", everything]);
    expect(result.ci.baseline.ignoredFindings).toBe(findingCount);
    expect(result.ci.check.summary.warn).toBe(0);
    expect(result.status).toBe(0);
    expect(result.ci.verdict).toBe("pass");
  });

  it("control: the default failOn=error passes with a baseline when only warnings exist", async () => {
    const result = await ciJson(dir, ["--baseline", none]);
    expect(result.status).toBe(0);
    expect(result.ci.check.verdict).toBe("warn");
  });

  it("explicit CLI flags keep overriding the config, with and without a baseline", async () => {
    const relaxed = await ciJson(dir, ["--config", failOnWarn, "--fail-on", "never", "--baseline", none]);
    expect(relaxed.status).toBe(0);
    expect(relaxed.ci.check.verdict).toBe("warn");

    const strict = await ciJson(dir, ["--config", failOnNever, "--fail-on", "warn", "--baseline", none]);
    expect(strict.status).toBe(1);
    expect(strict.ci.check.verdict).toBe("fail");
  });

  it("max-new counts the findings left after the baseline", async () => {
    const result = await ciJson(dir, ["--baseline", one, "--max-new", String(findingCount - 1)]);
    expect(result.status).toBe(0);
    expect(result.ci.gates.find((gate) => gate.name === "max-new")?.verdict).toBe("pass");
  });
});

describe("every ci output format reports the same overall verdict as the exit code", () => {
  const scenarios = [
    { name: "pass with warnings", args: [] as string[], expected: "PASS", exit: 0 },
    { name: "fail from the health gate", args: ["--min-score", "100"], expected: "FAIL", exit: 1 },
    { name: "fail from the check gate", args: ["--fail-on", "warn"], expected: "FAIL", exit: 1 },
  ] as const;
  const formats = ["compact", "text", "markdown", "pr-comment-github", "pr-comment-gitlab", "badge", "sarif", "annotations", "codeclimate"] as const;

  let dir = "";

  beforeAll(() => {
    dir = makeProject();
  });

  function overallVerdict(format: string, stdout: string): string | null {
    switch (format) {
      case "compact":
      case "text":
      case "summary": {
        const lines = stdout.split("\n").filter((line) => /^CI (PASS|FAIL)\b/.test(line));
        expect(lines).toHaveLength(1);
        return /^CI (PASS|FAIL)\b/.exec(lines[0] ?? "")?.[1] ?? null;
      }
      case "markdown":
      case "pr-comment-github":
      case "pr-comment-gitlab": {
        const verdicts = [...stdout.matchAll(/\*\*Verdict:\*\* (\w+)/g)].map((match) => match[1]);
        expect(verdicts).toHaveLength(1);
        return verdicts[0]?.toUpperCase() ?? null;
      }
      case "badge": {
        const badge = z.object({ message: z.string(), color: z.string() }).parse(JSON.parse(stdout));
        expect(badge.color).toBe(badge.message === "pass" ? "brightgreen" : "red");
        return badge.message.toUpperCase();
      }
      case "sarif": {
        const sarif = z.object({ runs: z.array(z.object({ properties: z.object({ verdict: z.string() }) })) }).parse(JSON.parse(stdout));
        return sarif.runs[0]?.properties.verdict.toUpperCase() ?? null;
      }
      case "annotations": {
        const lines = stdout.split("\n").filter((line) => /^::(error|notice) title=Codebase Intelligence CI::CI (PASS|FAIL)/.test(line));
        expect(lines).toHaveLength(1);
        return /CI (PASS|FAIL)/.exec(lines[0] ?? "")?.[1] ?? null;
      }
      default:
        return null;
    }
  }

  for (const scenario of scenarios) {
    describe(scenario.name, () => {
      it("json carries the verdict that the exit code reports", async () => {
        const { status, ci } = await ciJson(dir, scenario.args);
        expect(status).toBe(scenario.exit);
        expect(ci.verdict.toUpperCase()).toBe(scenario.expected);
        expect(ci.exitCode).toBe(scenario.exit);
        if (scenario.name === "fail from the health gate") {
          expect(ci.check.verdict).toBe("warn");
          expect(ci.health.verdict).toBe("fail");
        }
      });

      it.each(formats)("%s agrees with the exit code", async (format) => {
        const result = await run(["ci", dir, "--all", "--format", format, "--force", ...scenario.args]);
        expect(result.status).toBe(scenario.exit);
        if (format === "codeclimate") {
          expect(Array.isArray(JSON.parse(result.stdout))).toBe(true);
          return;
        }
        expect(overallVerdict(format, result.stdout)).toBe(scenario.expected);
      });

      it("--summary agrees with the exit code", async () => {
        const result = await run(["ci", dir, "--all", "--summary", "--force", ...scenario.args]);
        expect(result.status).toBe(scenario.exit);
        expect(overallVerdict("summary", result.stdout)).toBe(scenario.expected);
      });

      it("--comment markdown agrees with the exit code", async () => {
        const result = await run(["ci", dir, "--all", "--comment", "markdown", "--force", ...scenario.args]);
        expect(result.status).toBe(scenario.exit);
        expect(overallVerdict("markdown", result.stdout)).toBe(scenario.expected);
      });
    });
  }

  it("--output writes the same verdict that stdout would carry", async () => {
    const result = await run(["ci", dir, "--all", "--format", "badge", "--output", "badge.json", "--min-score", "100", "--force"]);
    expect(result.status).toBe(1);
    expect(overallVerdict("badge", fs.readFileSync(path.join(dir, "badge.json"), "utf-8"))).toBe("FAIL");
  });
});
