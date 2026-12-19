import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { main } from "../../tools/verify-cli-real-codebases.mjs";
import type { Io } from "../../tools/verify-cli-real-codebases.mjs";
import { builtCliPath } from "../helpers/built-cli.js";
import { createTempRepo, removeTempRepos } from "../helpers/temp-repo.js";
import {
  createToolRoot,
  makeTempDir,
  removeTempDirs,
  repoRoot,
  tinyProjectFiles,
  writeFiles,
} from "./verify-cli-real-fixtures.js";

const entryPath = path.join(repoRoot, "tools", "verify-cli-real-codebases.mjs");

interface Capture {
  io: Io;
  stdout: string[];
  stderr: string[];
}

function capture(cwd: string, homedir = cwd): Capture {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return {
    stdout,
    stderr,
    io: {
      cwd,
      homedir,
      stdout: (line) => stdout.push(line),
      stderr: (line) => stderr.push(line),
    },
  };
}

beforeAll(() => {
  builtCliPath();
});

afterEach(() => {
  vi.restoreAllMocks();
  removeTempDirs();
});

afterAll(removeTempRepos);

describe("main", () => {
  it.each([
    [["--profile", "nope"], {}],
    [[], { CBI_REAL_PROFILE: "nope" }],
  ])("exits 2 with the usage message for an unknown profile (%j, %j)", (argv, env) => {
    const { io, stdout, stderr } = capture(repoRoot);
    expect(main(argv, env, io)).toBe(2);
    expect(stderr).toEqual(["Unknown CBI_REAL_PROFILE=nope; expected default or heavy"]);
    expect(stdout).toEqual([]);
  });

  it("reads the expected version before validating anything else", () => {
    const { io, stdout, stderr } = capture(makeTempDir());
    expect(() => main(["--profile", "nope"], {}, io)).toThrow(/ENOENT.*package\.json/);
    expect(stdout).toEqual([]);
    expect(stderr).toEqual([]);
  });

  it("reports every step as failed and exits 1 when the CLI cannot finish in time", () => {
    const root = createToolRoot();
    const other = createTempRepo({ "src/a.ts": "export const a = 1;\n" });
    const matrixDir = makeTempDir();
    writeFiles(matrixDir, {
      "matrix.json": JSON.stringify([{ name: "matrix", path: other.dir, file: "src/a.ts", symbol: "a" }]),
    });
    const matrix = path.join(matrixDir, "matrix.json");
    const { io, stdout, stderr } = capture(root.dir);

    const exitCode = main(["--matrix", matrix], { CBI_REAL_TIMEOUT_MS: "1" }, io);

    const stepsPerTarget = 22;
    const total = 1 + 2 * stepsPerTarget + 1 + 3;
    expect(exitCode).toBe(1);
    expect(stdout).toHaveLength(total + 1);
    expect(stdout.slice(0, total).every((line) => line.startsWith("FAIL\t") && line.endsWith("spawnSync node ETIMEDOUT"))).toBe(true);
    expect(stdout.map((line) => line.split("\t")[1])).toContain("matrix: rename");
    expect(stdout.at(-1)).toBe(`SUMMARY pass=0 fail=${total}`);
    expect(stderr).toEqual([]);
  });

  it("stops with an error when a target's file and symbol cannot be discovered", () => {
    const root = createToolRoot();
    const external = createTempRepo(tinyProjectFiles);
    const { io, stdout } = capture(root.dir);
    expect(() => main(["--target", external.dir], { CBI_REAL_TIMEOUT_MS: "1" }, io)).toThrow(/ETIMEDOUT/);
    expect(stdout.at(-1)).toMatch(/^FAIL\tself: rename\t/);
  });
});

describe("script entry", () => {
  async function importAs(argv1: string | undefined, args: string[]): Promise<void> {
    vi.resetModules();
    const originalArgv = process.argv;
    process.argv = argv1 === undefined ? [process.execPath] : [process.execPath, argv1, ...args];
    try {
      await import("../../tools/verify-cli-real-codebases.mjs");
    } finally {
      process.argv = originalArgv;
    }
  }

  async function withExitCode(run: () => Promise<void>): Promise<typeof process.exitCode> {
    const saved = process.exitCode;
    try {
      process.exitCode = undefined;
      await run();
      return process.exitCode;
    } finally {
      process.exitCode = saved;
    }
  }

  it("runs main with the process arguments and environment when executed as the script", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const exitCode = await withExitCode(() => importAs(entryPath, ["--profile", "nope"]));
    expect(exitCode).toBe(2);
    expect(error).toHaveBeenCalledWith("Unknown CBI_REAL_PROFILE=nope; expected default or heavy");
  });

  it("does nothing when imported from another module", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const exitCode = await withExitCode(() => importAs(path.join(repoRoot, "other-script.mjs"), ["--profile", "nope"]));
    expect(exitCode).toBeUndefined();
    expect(error).not.toHaveBeenCalled();
  });

  it("does nothing when there is no script path, as in node -e", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const exitCode = await withExitCode(() => importAs(undefined, []));
    expect(exitCode).toBeUndefined();
    expect(error).not.toHaveBeenCalled();
  });
});
