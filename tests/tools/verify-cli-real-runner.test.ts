import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { createCli, createReporter } from "../../tools/verify-cli-real-runner.mjs";
import { builtCliPath } from "../helpers/built-cli.js";
import { createTempRepo, removeTempRepos } from "../helpers/temp-repo.js";
import { packageVersion, repoRoot } from "./verify-cli-real-fixtures.js";

const limits = { timeoutMs: 60000, maxBufferBytes: 64 * 1024 * 1024 };

beforeAll(() => {
  builtCliPath();
});

afterEach(removeTempRepos);

describe("createReporter", () => {
  function collect(): { lines: string[]; write: (line: string) => void } {
    const lines: string[] = [];
    return {
      lines,
      write: (line) => {
        lines.push(line);
      },
    };
  }

  it("writes a tab-separated PASS line with the detail", () => {
    const { lines, write } = collect();
    createReporter(write).record("step", () => "details");
    expect(lines).toEqual(["PASS\tstep\tdetails"]);
  });

  it("writes an empty detail when the step returns nothing", () => {
    const { lines, write } = collect();
    createReporter(write).record("step", () => undefined);
    expect(lines).toEqual(["PASS\tstep\t"]);
  });

  it("writes a FAIL line with the error message, or the thrown value when it is not an Error", () => {
    const { lines, write } = collect();
    const reporter = createReporter(write);
    reporter.record("boom", () => {
      throw new Error("kaput");
    });
    reporter.record("odd", () => {
      const notAnError: unknown = "plain string";
      throw notAnError;
    });
    expect(lines).toEqual(["FAIL\tboom\tkaput", "FAIL\todd\tplain string"]);
  });

  it("finishes with exit code 0 when every step passed", () => {
    const { lines, write } = collect();
    const reporter = createReporter(write);
    reporter.record("a", () => "ok");
    reporter.record("b", () => "ok");
    expect(reporter.finish()).toBe(0);
    expect(lines.at(-1)).toBe("SUMMARY pass=2 fail=0");
  });

  it("finishes with exit code 1 when any step failed", () => {
    const { lines, write } = collect();
    const reporter = createReporter(write);
    reporter.record("a", () => "ok");
    reporter.record("b", () => {
      throw new Error("nope");
    });
    expect(reporter.finish()).toBe(1);
    expect(lines.at(-1)).toBe("SUMMARY pass=1 fail=1");
  });

  it("reports an empty run as passing", () => {
    const { lines, write } = collect();
    expect(createReporter(write).finish()).toBe(0);
    expect(lines).toEqual(["SUMMARY pass=0 fail=0"]);
  });
});

describe("createCli", () => {
  const cli = createCli({ cwd: repoRoot, ...limits });

  it("runs the built CLI and returns its output", () => {
    expect(cli.run(["--version"]).stdout.trim()).toBe(packageVersion());
  });

  it("accepts the exit codes the caller lists", () => {
    const result = cli.run(["hotspots", ".", "--metric", "nope", "--json"], [2]);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("metric: Invalid enum value");
  });

  it("throws with the exit code, arguments and output for an unexpected exit code", () => {
    expect(() => cli.run(["hotspots", ".", "--metric", "nope", "--json"])).toThrow(
      /^exit 2: hotspots \. --metric nope --json\n[\s\S]*metric: Invalid enum value/,
    );
  });

  it("throws the spawn error when the timeout is exceeded", () => {
    const impatient = createCli({ cwd: repoRoot, timeoutMs: 1, maxBufferBytes: limits.maxBufferBytes });
    expect(() => impatient.run(["--version"])).toThrow(/ETIMEDOUT/);
  });

  it("throws the spawn error when output exceeds the buffer", () => {
    const tiny = createCli({ cwd: repoRoot, timeoutMs: limits.timeoutMs, maxBufferBytes: 1 });
    expect(() => tiny.run(["--version"])).toThrow(/ENOBUFS/);
  });

  it("parses --json output of a real project", () => {
    const repo = createTempRepo({ "src/a.ts": "export const a = 1;\n" });
    expect(cli.json(["overview", repo.dir])).toMatchObject({ totalFiles: 1 });
  });

  it("rejects output that points into generated directories", () => {
    const repo = createTempRepo({ "src/a.ts": "export const a = 1;\n", "dist/gen.ts": "export const gen = 1;\n" });
    repo.write("dist/gen.ts", "export const gen = 2;\n");
    expect(() => cli.json(["changes", repo.dir])).toThrow(
      `banned generated/worktree path in changes ${repo.dir}: dist/gen.ts`,
    );
  });
});
