import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createCli } from "../../tools/verify-cli-real-runner.mjs";
import {
  discoverFileAndSymbol,
  initStep,
  rejectedInvocationSteps,
  targetSteps,
  versionStep,
} from "../../tools/verify-cli-real-suite.mjs";
import type { Step } from "../../tools/verify-cli-real-suite.mjs";
import type { Target } from "../../tools/verify-cli-real-targets.mjs";
import { builtCliPath } from "../helpers/built-cli.js";
import type { TempRepo } from "../helpers/temp-repo.js";
import { createTempRepo, removeTempRepos } from "../helpers/temp-repo.js";
import { configuredTarget, packageVersion, repoRoot, tinyProjectFiles, tsFiles } from "./verify-cli-real-fixtures.js";

const cli = createCli({ cwd: repoRoot, timeoutMs: 120000, maxBufferBytes: 64 * 1024 * 1024 });

let tiny: TempRepo;

beforeAll(() => {
  builtCliPath();
  tiny = createTempRepo(tinyProjectFiles);
});

afterAll(removeTempRepos);

function step(target: Target, label: string): Step {
  const found = targetSteps(target).find((candidate) => candidate.name === `${target.name}: ${label}`);
  if (!found) throw new Error(`no step ${label}`);
  return found;
}

describe("targetSteps", () => {
  it("lists the per-target steps in run order, prefixed with the target name", () => {
    expect(targetSteps(configuredTarget("/p", { name: "demo" })).map((entry) => entry.name)).toEqual([
      "demo: overview",
      "demo: hotspots",
      "demo: file",
      "demo: search",
      "demo: changes",
      "demo: dependents",
      "demo: modules",
      "demo: forces",
      "demo: dead-exports",
      "demo: opportunities",
      "demo: groups",
      "demo: processes",
      "demo: map",
      "demo: drift",
      "demo: health",
      "demo: highways",
      "demo: clusters",
      "demo: duplicates",
      "demo: check",
      "demo: symbol",
      "demo: impact",
      "demo: rename",
    ]);
  });
});

describe("closing steps", () => {
  it("runs init in a scratch directory and the three rejected invocations after the targets", () => {
    expect([initStep, ...rejectedInvocationSteps].map((entry) => entry.name)).toEqual([
      "init: temp repo",
      "invalid hotspot metric exits 2",
      "invalid changes scope exits 2",
      "invalid check gate exits 2",
    ]);
  });

  it("init writes the agent files and reports them", () => {
    expect(initStep.run(cli)).toBe("AGENTS.md + CLAUDE.md");
  });
});

describe("versionStep", () => {
  it("returns the CLI version when it matches package.json", () => {
    expect(versionStep(packageVersion()).run(cli)).toBe(packageVersion());
  });

  it("fails when the CLI reports a different version", () => {
    expect(() => versionStep("0.0.0").run(cli)).toThrow(`expected version 0.0.0, got ${packageVersion()}`);
  });
});

describe("discoverFileAndSymbol", () => {
  const unreachable = createCli({ cwd: path.join(repoRoot, "absent-cwd"), timeoutMs: 1000, maxBufferBytes: 1000 });

  it("returns a target that already has a file and symbol without running the CLI", () => {
    const configured = configuredTarget(tiny.dir);
    expect(discoverFileAndSymbol(configured, unreachable)).toBe(configured);
  });

  it.each([{ file: "" }, { symbol: "" }])("discovers when %j is missing", (missing) => {
    const result = discoverFileAndSymbol(configuredTarget(tiny.dir, missing), cli);
    expect(["src/install/index.ts", "src/util.ts"]).toContain(result.file);
    expect(result.symbol).toBe(result.file === "src/util.ts" ? "helper" : "upsertManagedBlock");
    expect(result.path).toBe(tiny.dir);
  });

  it("fails when no hotspot exports a named symbol", () => {
    const noExports = createTempRepo({ "src/a.ts": "const hidden = 1;\nconsole.log(hidden);\n" });
    expect(() => discoverFileAndSymbol(configuredTarget(noExports.dir, { name: "bare", file: "", symbol: "" }), cli)).toThrow(
      "Could not discover exported symbol for bare",
    );
  });
});

describe("overview step invariants on real projects", () => {
  it("fails when far more files are parsed than git tracks", () => {
    const polluted = createTempRepo({ "src/a.ts": "export const a = 1;\n" });
    for (let i = 0; i < 30; i += 1) polluted.write(`src/generated${i}.ts`, `export const g${i} = ${i};\n`);
    expect(() => step(configuredTarget(polluted.dir), "overview").run(cli)).toThrow(
      "parsed 31 files but git tracks 1; likely generated/worktree pollution",
    );
  });

  it("fails when a large repository has almost no dependencies", () => {
    const flat = createTempRepo(tsFiles(300));
    expect(() => step(configuredTarget(flat.dir), "overview").run(cli)).toThrow(
      "only 0 dependencies for 300 files; likely unresolved workspace imports",
    );
  });

  it("fails when the project is smaller than the target's own minimums", () => {
    expect(() => step(configuredTarget(tiny.dir, { minFiles: 5 }), "overview").run(cli)).toThrow(
      `expected at least 5 files for t, got 2`,
    );
    expect(() => step(configuredTarget(tiny.dir, { minDependencies: 2 }), "overview").run(cli)).toThrow(
      "expected at least 2 dependencies for t, got 1",
    );
  });

  it("passes for a small, tracked project and reports its size", () => {
    expect(step(configuredTarget(tiny.dir), "overview").run(cli)).toBe("2 files");
  });
});

describe("other step invariants on real projects", () => {
  it("changes fails when a changed file lives in a generated directory", () => {
    const repo = createTempRepo({ "src/a.ts": "export const a = 1;\n", "dist/gen.ts": "export const gen = 1;\n" });
    repo.write("dist/gen.ts", "export const gen = 2;\n");
    expect(() => step(configuredTarget(repo.dir), "changes").run(cli)).toThrow(
      `banned generated/worktree path in changes ${repo.dir}: dist/gen.ts`,
    );
  });

  it("file fails when the configured symbol is not exported by the file", () => {
    expect(() => step(configuredTarget(tiny.dir, { symbol: "doesNotExist" }), "file").run(cli)).toThrow(
      "missing expected export",
    );
  });
});
