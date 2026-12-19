import { createRequire } from "node:module";
import { afterEach, describe, expect, it, vi } from "vitest";

const { version } = createRequire(import.meta.url)("../../package.json") as { version: string };

const savedArgv = process.argv;
const savedExitCode = process.exitCode;
type WatchedEvent = "SIGINT" | "SIGTERM" | "uncaughtException";
const watchedEvents: readonly WatchedEvent[] = ["SIGINT", "SIGTERM", "uncaughtException"];
const listenersOf = (event: WatchedEvent): readonly unknown[] => process.listeners(event as NodeJS.Signals);
const listenersBefore = new Map(watchedEvents.map((event) => [event, listenersOf(event)]));

afterEach(() => {
  process.argv = savedArgv;
  process.exitCode = savedExitCode;
  for (const event of watchedEvents) {
    for (const listener of process.listeners(event as NodeJS.Signals)) {
      if (!listenersBefore.get(event)?.includes(listener)) process.off(event, listener);
    }
  }
  vi.restoreAllMocks();
});

describe("bin entry (src/cli.ts)", () => {
  it("runs the CLI against the real process: prints the version and leaves exit code 0", async () => {
    const written: string[] = [];
    vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
      written.push(String(chunk));
      return true;
    });
    process.argv = [process.execPath, "codebase-intelligence", "--version"];

    await import("../../src/cli.js");
    await vi.waitFor(() => {
      expect(written.join("")).toBe(`${version}\n`);
    });
    await vi.waitFor(() => {
      expect(process.exitCode).toBe(0);
    });
    expect(listenersOf("SIGINT").length).toBeGreaterThan(listenersBefore.get("SIGINT")?.length ?? 0);
    expect(listenersOf("uncaughtException").length).toBeGreaterThan(listenersBefore.get("uncaughtException")?.length ?? 0);
  });
});
