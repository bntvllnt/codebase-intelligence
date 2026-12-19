#!/usr/bin/env node
/**
 * Runs the built CLI (dist/cli.js) against real codebases and checks its output invariants.
 *
 *   node tools/verify-cli-real-codebases.mjs [--profile default|heavy] [--targets a,b] [--matrix file.json]
 *                                            [--home dir] [--discover-home]
 *
 * Environment: CBI_REAL_PROFILE, CBI_REAL_TARGETS, CBI_REAL_MATRIX, CBI_REAL_HOME, CBI_REAL_DISCOVER_HOME,
 * CBI_REAL_DISCOVER_DEPTH, CBI_REAL_DISCOVER_LIMIT, CBI_REAL_MIN_FILES, CBI_REAL_MIN_DEPS,
 * CBI_REAL_TIMEOUT_MS, CBI_REAL_MAX_BUFFER. Flags win over environment variables.
 * Exit codes: 0 all steps passed, 1 a step failed, 2 usage error.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { profileError, resolveConfig } from "./verify-cli-real-config.mjs";
import { createCli, createReporter } from "./verify-cli-real-runner.mjs";
import { runSuite } from "./verify-cli-real-suite.mjs";
import { buildTargets } from "./verify-cli-real-targets.mjs";

/**
 * Run the verification and return the process exit code.
 * @param {readonly string[]} argv arguments after the script name
 * @param {Readonly<Record<string, string | undefined>>} env
 * @param {{ cwd: string, homedir: string, stdout: (line: string) => void, stderr: (line: string) => void }} io
 * @returns {number}
 */
export function main(argv, env, io) {
  const expectedVersion = JSON.parse(fs.readFileSync(path.join(io.cwd, "package.json"), "utf-8")).version;
  const config = resolveConfig(argv, env);
  const usageError = profileError(config.profile);
  if (usageError) {
    io.stderr(usageError);
    return 2;
  }

  const targets = buildTargets(config, io.cwd, io.homedir);
  const cli = createCli({ cwd: io.cwd, timeoutMs: config.timeoutMs, maxBufferBytes: config.maxBufferBytes });
  const reporter = createReporter(io.stdout);
  runSuite({ cli, reporter, targets, expectedVersion });
  return reporter.finish();
}

const invokedPath = process.argv[1];
if (invokedPath && import.meta.url === pathToFileURL(invokedPath).href) {
  process.exitCode = main(process.argv.slice(2), process.env, {
    cwd: process.cwd(),
    homedir: os.homedir(),
    stdout: (line) => console.log(line),
    stderr: (line) => console.error(line),
  });
}
