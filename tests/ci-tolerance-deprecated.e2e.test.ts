import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { callHealthTool, callHealthTools, cleanupGateProjects, commitConfig, ensureBuilt, makeGateProject, runCli } from "./helpers/gate-project.js";

/**
 * `ci.tolerance` is valid in stable 2.5.0 and in schema.json, so v3 keeps accepting it. It has never
 * been read, so it stays a no-op: the only change is one stderr warning per process.
 * Each command runs once before the comparison, because the index a first run writes is listed
 * under `changes` by later runs and would otherwise make the control and subject outputs differ.
 */
const WARNING = /ci\.tolerance in codebase-intelligence\.json is deprecated and has no effect\./;
const NEVER_ENFORCED = "A percent tolerance has never been enforced";
const ABSOLUTE_COUNT = "ci.maxNew is an absolute count of new findings";

function warningCount(stderr: string): number {
  return stderr.split("is deprecated and has no effect").length - 1;
}

function withoutDir(text: string, dir: string): string {
  return text.split(dir).join("<dir>");
}

interface CommandCase {
  name: string;
  args: (dir: string) => string[];
  /** The exit status for a config whose ci.tolerance fails validation. */
  invalidStatus: number;
}

const COMMANDS: readonly CommandCase[] = [
  { name: "ci", args: (dir) => ["ci", dir, "--all", "--json", "--force"], invalidStatus: 2 },
  { name: "health", args: (dir) => ["health", dir, "--json", "--force"], invalidStatus: 2 },
  { name: "check", args: (dir) => ["check", dir, "--format", "json", "--force"], invalidStatus: 2 },
  { name: "boundaries", args: (dir) => ["boundaries", dir, "--json", "--force"], invalidStatus: 1 },
  { name: "doctor", args: (dir) => ["doctor", dir, "--json"], invalidStatus: 1 },
];

beforeAll(() => {
  ensureBuilt();
}, 120_000);

afterAll(() => {
  cleanupGateProjects();
});

describe.each(COMMANDS)("$name keeps working with a deprecated ci.tolerance", ({ name, args, invalidStatus }) => {
  const dir = makeGateProject();

  beforeAll(async () => {
    await runCli(args(dir));
  }, 120_000);

  it.each([0, 5])("accepts ci.tolerance %s with the same exit code and stdout as without it", async (value) => {
    commitConfig(dir, {});
    const control = await runCli(args(dir));
    commitConfig(dir, { ci: { tolerance: value } });
    const subject = await runCli(args(dir));

    expect(control.status).not.toBe(2);
    expect(subject.status).toBe(control.status);
    expect(withoutDir(subject.stdout, dir)).toBe(withoutDir(control.stdout, dir));
    expect(() => JSON.parse(subject.stdout)).not.toThrow();
    expect(warningCount(control.stderr)).toBe(0);
  }, 120_000);

  it.each([0, 5])("prints the deprecation warning once on stderr for ci.tolerance %s", async (value) => {
    commitConfig(dir, { ci: { tolerance: value } });
    const result = await runCli(args(dir));
    expect(warningCount(result.stderr)).toBe(1);
    expect(result.stderr).toMatch(WARNING);
    expect(result.stderr).toContain(NEVER_ENFORCED);
    expect(result.stderr).toContain(ABSOLUTE_COUNT);
    expect(result.stdout).not.toContain("deprecated");
  }, 120_000);

  it.each([
    { label: "negative", value: -1 },
    { label: "a string", value: "5" },
  ])("rejects a $label ci.tolerance and names the field", async ({ value }) => {
    commitConfig(dir, { ci: { tolerance: value } });
    const result = await runCli(args(dir));
    expect(result.status).toBe(invalidStatus);
    expect(warningCount(result.stderr + result.stdout)).toBe(0);
    if (name === "doctor") {
      expect(result.stdout).toContain("config.schema");
      expect(result.stdout).toContain("ci.tolerance");
    } else {
      expect(result.stderr).toContain("ci.tolerance");
      expect(result.stdout).toBe("");
    }
  }, 120_000);
});

describe("the warning stays once per invocation when one command reads the config twice", () => {
  it.each([
    { name: "ci", args: (dir: string) => ["ci", dir, "--all", "--json", "--force"] },
    { name: "health", args: (dir: string) => ["health", dir, "--json", "--force"] },
  ])("$name prints it exactly once", async ({ args }) => {
    const dir = makeGateProject({ ci: { tolerance: 5 } });
    const result = await runCli(args(dir));
    expect(warningCount(result.stderr)).toBe(1);
  }, 120_000);
});

describe("get_health_score over MCP stdio keeps its framing and logs the warning to stderr", () => {
  const resultSchema = z.object({ score: z.number(), minScore: z.number(), verdict: z.string() });

  it("returns the same result as without ci.tolerance and warns once per server process", async () => {
    const control = await callHealthTool(makeGateProject(), {});
    const dir = makeGateProject({ ci: { tolerance: 5 } });
    const session = await callHealthTools(dir, {}, 2);

    expect(session.clientErrors).toEqual([]);
    expect(session.calls).toHaveLength(2);
    for (const call of session.calls) {
      expect(call.isError).toBe(false);
      expect(resultSchema.parse(JSON.parse(call.text))).toEqual(resultSchema.parse(JSON.parse(control.text)));
    }
    expect(warningCount(session.stderr)).toBe(1);
    expect(session.stderr).toMatch(WARNING);
    expect(session.stderr).toContain(ABSOLUTE_COUNT);
  }, 120_000);

  it.each([
    { label: "negative", value: -1 },
    { label: "a string", value: "5" },
  ])("returns an error result naming ci.tolerance for a $label value", async ({ value }) => {
    const session = await callHealthTools(makeGateProject({ ci: { tolerance: value } }), {}, 1);
    expect(session.clientErrors).toEqual([]);
    expect(session.calls[0]?.isError).toBe(true);
    expect(session.calls[0]?.text).toContain("ci.tolerance");
    expect(warningCount(session.stderr)).toBe(0);
  }, 120_000);
});
