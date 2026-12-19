import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import {
  AnalyzerFailure,
  ConfigFailure,
  GraphLoadFailure,
  OperationFailure,
  UsageError,
  describeDefect,
  describeFailure,
  errorMessage,
} from "../../src/cli/failures.js";
import { action, attempt, attemptPromise, createRuntime, runEffect, type CliRuntime } from "../../src/cli/runtime.js";
import { captureEnvironment } from "./harness.js";

function captureRuntime(): { runtime: CliRuntime; stdout: () => string; stderr: () => string } {
  const captured = captureEnvironment();
  return { runtime: createRuntime(captured.environment), stdout: captured.stdout, stderr: captured.stderr };
}

describe("describeFailure: the exit-code contract", () => {
  it("maps a usage error to 'Error: ...' and exit 2", () => {
    expect(describeFailure(new UsageError({ message: "--gate must be one of: all, new-only" }))).toEqual({
      stderr: "Error: --gate must be one of: all, new-only\n",
      exitCode: 2,
    });
  });

  it("maps an operation failure to exit 1 and lists suggestions under 'Did you mean:'", () => {
    const report = describeFailure(
      new OperationFailure({ message: "File not found in graph: x.ts", suggestions: ["a/x.ts", "b/x.ts"] }),
    );
    expect(report).toEqual({
      stderr: "Error: File not found in graph: x.ts\n\nDid you mean:\n  a/x.ts\n  b/x.ts\n",
      exitCode: 1,
    });
  });

  it("omits the suggestion block when there are none", () => {
    expect(describeFailure(new OperationFailure({ message: "boom", suggestions: [] }))).toEqual({
      stderr: "Error: boom\n",
      exitCode: 1,
    });
  });

  it("maps a graph load failure to exit 1", () => {
    expect(describeFailure(new GraphLoadFailure({ message: "Path does not exist: /nope" }))).toEqual({
      stderr: "Error: Path does not exist: /nope\n",
      exitCode: 1,
    });
  });

  it("maps a config failure to 'Config error: ...' and exit 2", () => {
    expect(describeFailure(new ConfigFailure({ message: "Config file not found: cfg.json" }))).toEqual({
      stderr: "Config error: Config file not found: cfg.json\n",
      exitCode: 2,
    });
  });

  it("maps an analyzer failure to 'Analyzer error: ...' and exit 3", () => {
    expect(describeFailure(new AnalyzerFailure({ message: "disk full" }))).toEqual({
      stderr: "Analyzer error: disk full\n",
      exitCode: 3,
    });
  });
});

describe("errorMessage", () => {
  it("returns the message of an Error", () => {
    expect(errorMessage(new RangeError("out of range"))).toBe("out of range");
  });

  it("stringifies anything that is not an Error", () => {
    expect(errorMessage("plain text")).toBe("plain text");
    expect(errorMessage(42)).toBe("42");
    expect(errorMessage(undefined)).toBe("undefined");
  });
});

describe("describeDefect", () => {
  it("prints the stack of an Error", () => {
    const error = new Error("kaboom");
    expect(describeDefect(error)).toBe(`Fatal: ${error.stack ?? ""}\n`);
  });

  it("falls back to the message when an Error has no stack", () => {
    const error = new Error("no stack here");
    error.stack = undefined;
    expect(describeDefect(error)).toBe("Fatal: no stack here\n");
  });

  it("stringifies a thrown non-Error", () => {
    expect(describeDefect("plain string")).toBe("Fatal: plain string\n");
  });
});

describe("runEffect", () => {
  it("leaves stderr and the exit code alone on success", async () => {
    const { runtime, stderr } = captureRuntime();
    await runEffect(runtime, Effect.void);
    expect(stderr()).toBe("");
    expect(runtime.exitCode).toBe(0);
  });

  it("reports a typed failure and sets its exit code", async () => {
    const { runtime, stderr } = captureRuntime();
    await runEffect(runtime, Effect.fail(new UsageError({ message: "bad flag" })));
    expect(stderr()).toBe("Error: bad flag\n");
    expect(runtime.exitCode).toBe(2);
  });

  it("reports an unexpected exception as Fatal with exit 1", async () => {
    const { runtime, stderr } = captureRuntime();
    await runEffect(
      runtime,
      Effect.sync(() => {
        throw new Error("unexpected");
      }),
    );
    expect(stderr()).toMatch(/^Fatal: Error: unexpected\n/);
    expect(runtime.exitCode).toBe(1);
  });
});

describe("action", () => {
  it("runs the effect the handler returns", async () => {
    const { runtime, stdout } = captureRuntime();
    const run = action(runtime, (name: string) =>
      Effect.sync(() => {
        runtime.io.stdout(`hello ${name}\n`);
      }),
    );
    await run("world");
    expect(stdout()).toBe("hello world\n");
  });

  it("reports a handler that throws before returning an effect", async () => {
    const { runtime, stderr } = captureRuntime();
    const run = action(runtime, (): Effect.Effect<void> => {
      throw new Error("handler blew up");
    });
    await run();
    expect(stderr()).toMatch(/^Fatal: Error: handler blew up/);
    expect(runtime.exitCode).toBe(1);
  });
});

describe("attempt and attemptPromise", () => {
  const classify = (error: unknown): GraphLoadFailure | undefined =>
    error instanceof RangeError ? new GraphLoadFailure({ message: error.message }) : undefined;

  it("returns the value when nothing throws", async () => {
    const { runtime } = captureRuntime();
    await runEffect(runtime, attempt(() => 1, classify));
    expect(runtime.exitCode).toBe(0);
  });

  it("turns a recognized error into a typed failure", async () => {
    const { runtime, stderr } = captureRuntime();
    await runEffect(
      runtime,
      attempt(() => {
        throw new RangeError("out of range");
      }, classify),
    );
    expect(stderr()).toBe("Error: out of range\n");
    expect(runtime.exitCode).toBe(1);
  });

  it("keeps an unrecognized error as a Fatal defect", async () => {
    const { runtime, stderr } = captureRuntime();
    await runEffect(
      runtime,
      attempt(() => {
        throw new TypeError("not classified");
      }, classify),
    );
    expect(stderr()).toMatch(/^Fatal: TypeError: not classified/);
    expect(runtime.exitCode).toBe(1);
  });

  it("classifies rejected promises the same way", async () => {
    const recognized = captureRuntime();
    await runEffect(
      recognized.runtime,
      attemptPromise(() => Promise.reject(new RangeError("async range")), classify),
    );
    expect(recognized.stderr()).toBe("Error: async range\n");

    const unrecognized = captureRuntime();
    await runEffect(
      unrecognized.runtime,
      attemptPromise(() => Promise.reject(new TypeError("async type")), classify),
    );
    expect(unrecognized.stderr()).toMatch(/^Fatal: TypeError: async type/);

    const resolved = captureRuntime();
    await runEffect(resolved.runtime, attemptPromise(() => Promise.resolve(7), classify));
    expect(resolved.runtime.exitCode).toBe(0);
  });
});
