import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { main } from "../../tools/verify-cli-real-codebases.mjs";
import { builtCliPath } from "../helpers/built-cli.js";
import { removeTempRepos } from "../helpers/temp-repo.js";
import { createToolRoot, packageVersion } from "./verify-cli-real-fixtures.js";

const TARGET_STEPS = [
  "overview",
  "hotspots",
  "file",
  "search",
  "changes",
  "dependents",
  "modules",
  "forces",
  "dead-exports",
  "opportunities",
  "groups",
  "processes",
  "map",
  "drift",
  "health",
  "highways",
  "clusters",
  "duplicates",
  "check",
  "symbol",
  "impact",
  "rename",
];

beforeAll(() => {
  builtCliPath();
});

afterAll(removeTempRepos);

describe("verify-cli-real-codebases against a real project root", () => {
  it(
    "runs every step with the real built CLI, passes them all and exits 0",
    { timeout: 240_000 },
    () => {
      const root = createToolRoot();
      const stdout: string[] = [];
      const stderr: string[] = [];

      const exitCode = main([], {}, {
        cwd: root.dir,
        homedir: root.dir,
        stdout: (line) => stdout.push(line),
        stderr: (line) => stderr.push(line),
      });

      const expectedNames = [
        "version",
        ...TARGET_STEPS.map((step) => `self: ${step}`),
        "init: temp repo",
        "invalid hotspot metric exits 2",
        "invalid changes scope exits 2",
        "invalid check gate exits 2",
      ];
      const failures = stdout.filter((line) => line.startsWith("FAIL"));
      expect(failures).toEqual([]);
      expect(stdout.slice(0, -1).map((line) => line.split("\t")[1])).toEqual(expectedNames);
      expect(stdout[0]).toBe(`PASS\tversion\t${packageVersion()}`);
      expect(stdout.at(-1)).toBe(`SUMMARY pass=${expectedNames.length} fail=0`);
      expect(stderr).toEqual([]);
      expect(exitCode).toBe(0);
    },
  );
});
