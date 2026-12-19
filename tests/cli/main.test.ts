import os from "node:os";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Effect, Fiber } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { createProcessEnvironment, runMain, type ProcessHost } from "../../src/cli/main.js";
import { promptSelection } from "../../src/install/prompt.js";
import { startLspServer } from "../../src/lsp/index.js";
import { startMcpServer } from "../../src/mcp/index.js";
import { createFixtureRepo, waitFor, type FixtureRepo } from "./harness.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const manifest = z
  .object({ version: z.string() })
  .parse(JSON.parse(fs.readFileSync(path.resolve(here, "..", "..", "package.json"), "utf-8")));

interface TestProcess {
  readonly host: ProcessHost;
  readonly signals: EventEmitter;
  readonly stdout: () => string;
  readonly stderr: () => string;
  readonly exits: readonly number[];
}

/** A process stand-in built on a real EventEmitter, so signals and listener cleanup behave like Node's. */
function testProcess(args: readonly string[], tty: { stdin: boolean; stdout: boolean } = { stdin: false, stdout: false }): TestProcess {
  const signals = new EventEmitter();
  const out: string[] = [];
  const err: string[] = [];
  const exits: number[] = [];
  const host: ProcessHost = {
    argv: ["node", "codebase-intelligence", ...args],
    stdin: { isTTY: tty.stdin },
    stdout: {
      isTTY: tty.stdout,
      write: (text) => {
        out.push(text);
        return true;
      },
    },
    stderr: {
      write: (text) => {
        err.push(text);
        return true;
      },
    },
    on: (event, listener) => signals.on(event, listener),
    once: (event, listener) => signals.once(event, listener),
    off: (event, listener) => signals.off(event, listener),
    exit: (code) => {
      exits.push(code);
    },
  };
  return { host, signals, stdout: () => out.join(""), stderr: () => err.join(""), exits };
}

let repo: FixtureRepo;

beforeAll(() => {
  repo = createFixtureRepo();
});

afterAll(() => {
  repo.cleanup();
});

describe("runMain", () => {
  it("writes to the host's streams and leaves exit code 0 on the host", async () => {
    const proc = testProcess(["--version"]);
    await runMain(proc.host);
    expect(proc.stdout()).toBe(`${manifest.version}\n`);
    expect(proc.host.exitCode).toBe(0);
    expect(proc.exits).toEqual([]);
  });

  it("leaves a failing command's exit code on the host instead of exiting, so running servers are not cut off", async () => {
    const proc = testProcess(["hotspots", repo.src, "--metric", "bogus"]);
    await runMain(proc.host);
    expect(proc.host.exitCode).toBe(2);
    expect(proc.stderr()).toContain("Error: metric: Invalid enum value");
    expect(proc.exits).toEqual([]);
  });

  it("exits quietly with 0 on SIGINT", async () => {
    const proc = testProcess(["--version"]);
    await runMain(proc.host);
    proc.signals.emit("SIGINT");
    expect(proc.exits).toEqual([0]);
    expect(proc.stderr()).toBe("");
  });

  it("prints Fatal with the stack and exits 1 on an uncaught exception", async () => {
    const proc = testProcess(["--version"]);
    await runMain(proc.host);
    const error = new Error("something broke");
    proc.signals.emit("uncaughtException", error);
    expect(proc.stderr()).toBe(`Fatal: ${error.stack ?? ""}\n`);
    expect(proc.exits).toEqual([1]);
  });

  it("keeps watching until SIGTERM, then stops cleanly with exit code 0", async () => {
    const proc = testProcess(["watch", repo.src, "--debounce", "50"]);
    const finished = runMain(proc.host);
    await waitFor(() => proc.stdout().includes("Watch ready"), "the watch readiness line");
    expect(proc.signals.listenerCount("SIGTERM")).toBe(1);
    proc.signals.emit("SIGTERM");
    await finished;
    expect(proc.host.exitCode).toBe(0);
    expect(proc.signals.listenerCount("SIGTERM")).toBe(0);
    expect(proc.exits).toEqual([]);
  });
});

describe("createProcessEnvironment", () => {
  it("forwards output to the host's stdout and stderr", () => {
    const proc = testProcess([]);
    const { io } = createProcessEnvironment(proc.host);
    io.stdout("to stdout");
    io.stderr("to stderr");
    expect(proc.stdout()).toBe("to stdout");
    expect(proc.stderr()).toBe("to stderr");
  });

  it.each([
    { stdin: true, stdout: true, interactive: true },
    { stdin: true, stdout: false, interactive: false },
    { stdin: false, stdout: true, interactive: false },
    { stdin: false, stdout: false, interactive: false },
  ])("is interactive only when stdin and stdout are both terminals ($stdin/$stdout)", ({ stdin, stdout, interactive }) => {
    const proc = testProcess([], { stdin, stdout });
    expect(createProcessEnvironment(proc.host).isInteractive()).toBe(interactive);
  });

  it("wires the real prompt and the real stdio servers", () => {
    const { prompt, servers } = createProcessEnvironment(testProcess([]).host);
    expect(prompt).toBe(promptSelection);
    expect(servers.lsp).toBe(startLspServer);
    expect(servers.mcp).toBe(startMcpServer);
  });

  it("resolves the home directory from the operating system", () => {
    expect(createProcessEnvironment(testProcess([]).host).homeDir()).toBe(os.homedir());
  });

  it("removes its SIGTERM listener when the wait is interrupted", async () => {
    const proc = testProcess([]);
    const { terminated } = createProcessEnvironment(proc.host);
    const fiber = Effect.runFork(terminated);
    await waitFor(() => proc.signals.listenerCount("SIGTERM") === 1, "the SIGTERM listener");
    await Effect.runPromise(Fiber.interrupt(fiber));
    expect(proc.signals.listenerCount("SIGTERM")).toBe(0);
  });
});
