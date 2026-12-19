/**
 * Running the built CLI as a child process and reporting PASS/FAIL lines.
 */
import path from "node:path";
import { spawnSync } from "node:child_process";
import { assertNoBannedPaths } from "./verify-cli-real-checks.mjs";

/**
 * Create a runner for `<cwd>/dist/cli.js`. `run` returns the spawn result and throws on a spawn error
 * or an exit code outside `okCodes`; `json` also parses stdout and rejects banned generated paths.
 * @param {{ cwd: string, timeoutMs: number, maxBufferBytes: number }} options
 */
export function createCli({ cwd, timeoutMs, maxBufferBytes }) {
  const cliPath = path.join(cwd, "dist", "cli.js");

  function run(args, okCodes = [0]) {
    const result = spawnSync("node", [cliPath, ...args], {
      encoding: "utf-8",
      cwd,
      timeout: timeoutMs,
      maxBuffer: maxBufferBytes,
    });
    if (result.error) throw result.error;
    if (!okCodes.includes(result.status)) {
      throw new Error(
        `exit ${result.status}: ${args.join(" ")}\n${result.stderr.slice(0, 800)}\n${result.stdout.slice(0, 800)}`,
      );
    }
    return result;
  }

  function json(args, okCodes = [0]) {
    const result = JSON.parse(run([...args, "--json"], okCodes).stdout);
    assertNoBannedPaths(result, args.join(" "));
    return result;
  }

  return { run, json };
}

/**
 * Create a reporter that writes one `PASS|FAIL<TAB>name<TAB>detail` line per recorded step.
 * `finish` prints the summary line and returns the process exit code (1 when any step failed).
 * @param {(line: string) => void} stdout
 */
export function createReporter(stdout) {
  let pass = 0;
  let fail = 0;

  return {
    record(name, fn) {
      try {
        const detail = fn();
        pass += 1;
        stdout(`PASS\t${name}\t${detail ?? ""}`);
      } catch (error) {
        fail += 1;
        stdout(`FAIL\t${name}\t${error instanceof Error ? error.message : String(error)}`);
      }
    },
    finish() {
      stdout(`SUMMARY pass=${pass} fail=${fail}`);
      return fail > 0 ? 1 : 0;
    },
  };
}
