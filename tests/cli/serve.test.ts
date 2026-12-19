import fs from "node:fs";
import path from "node:path";
import { Effect } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { computeLspSnapshot } from "../../src/lsp/index.js";
import { registerLsp, registerWatch } from "../../src/cli/commands/serve.js";
import { cliRunner, createFixtureRepo, parseJsonObject, type FixtureRepo } from "./harness.js";

const runCommand = cliRunner([registerLsp, registerWatch]);

let repo: FixtureRepo;

beforeAll(() => {
  repo = createFixtureRepo();
});

afterAll(() => {
  repo.cleanup();
});

/** Ends a watch session once the watcher has reported a change to a file this test creates. */
function endAfterFileChange(fileName: string): (stdout: () => string) => Effect.Effect<void> {
  return (stdout) =>
    Effect.promise(async () => {
      fs.writeFileSync(path.join(repo.src, fileName), "export const touched = 1;\n");
      const deadline = Date.now() + 10_000;
      while (!stdout().includes('"event":"change"') && Date.now() < deadline) {
        await new Promise<void>((resolve) => {
          setTimeout(resolve, 25);
        });
      }
    });
}

describe("lsp", () => {
  it("--diagnostics prints the snapshot and exits", async () => {
    const run = await runCommand(["lsp", repo.src, "--diagnostics"]);
    expect(run.exitCode).toBe(0);
    expect(run.stdout).toMatch(/^LSP diagnostics snapshot\n\d+ diagnostic\(s\), \d+ hover fact\(s\)\./);
    expect(run.stdout).toContain("codebase-intelligence/dead-export");
  });

  it("--json prints the snapshot as JSON with cache facts", async () => {
    const run = await runCommand(["lsp", repo.src, "--json"]);
    expect(run.exitCode).toBe(0);
    expect(parseJsonObject(run.stdout)).toHaveProperty("diagnostics");
    expect(parseJsonObject(run.stdout)).toHaveProperty("cache");
  });

  it("reports a missing path with exit 1", async () => {
    const run = await runCommand(["lsp", "/nonexistent/path", "--diagnostics"]);
    expect(run.exitCode).toBe(1);
    expect(run.stderr).toBe("Error: Path does not exist: /nonexistent/path\n");
  });
});

describe("watch", () => {
  it("--once prints the readiness line and exits", async () => {
    const run = await runCommand(["watch", repo.src, "--once", "--debounce", "100"]);
    expect(run.exitCode).toBe(0);
    expect(run.stdout).toMatch(/^Watch ready for \d+ files with 100ms debounce\.\n$/);
  });

  it("--json prints the snapshot with the default debounce", async () => {
    const run = await runCommand(["watch", repo.src, "--json"]);
    expect(run.exitCode).toBe(0);
    expect(parseJsonObject(run.stdout)).toMatchObject({ status: "ready", debounceMs: 250 });
  });

  it("keeps watching until terminated, then stops cleanly", async () => {
    let liveStdout = (): string => "";
    const run = await runCommand(["watch", repo.src, "--debounce", "50"], {
      terminated: (stdout) => {
        liveStdout = stdout;
        return Effect.void;
      },
    });
    expect(run.exitCode).toBe(0);
    expect(run.stdout).toMatch(/^Watch ready for \d+ files with 50ms debounce\.\n$/);

    fs.writeFileSync(path.join(repo.src, "after-stop.ts"), "export const late = 1;\n");
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 500);
    });
    expect(liveStdout()).toBe(run.stdout);
  });

  it("reports changed TypeScript files as JSON lines while it runs", async () => {
    const run = await runCommand(["watch", repo.src, "--debounce", "50"], {
      terminated: endAfterFileChange("touched.ts"),
    });
    expect(run.exitCode).toBe(0);
    expect(run.stdout).toContain('{"event":"change","file":"touched.ts"}\n');
  });

  it("reports a missing path with exit 1", async () => {
    const run = await runCommand(["watch", "/nonexistent/path", "--once"]);
    expect(run.exitCode).toBe(1);
    expect(run.stderr).toBe("Error: Path does not exist: /nonexistent/path\n");
  });
});

describe("lsp server", () => {
  it("starts the stdio server with the loaded graph when no snapshot is requested", async () => {
    const run = await runCommand(["lsp", repo.src]);
    expect(run.exitCode).toBe(0);
    expect(run.stdout).toBe("");
    expect(run.served.lsp).toHaveLength(1);
    const snapshot = computeLspSnapshot(run.served.lsp[0]);
    const printed = parseJsonObject((await runCommand(["lsp", repo.src, "--json"])).stdout);
    expect(snapshot.diagnostics.length).toBeGreaterThan(0);
    expect(printed["diagnostics"]).toHaveLength(snapshot.diagnostics.length);
  });

  it("does not start the server when a snapshot is requested", async () => {
    const diagnostics = await runCommand(["lsp", repo.src, "--diagnostics"]);
    const json = await runCommand(["lsp", repo.src, "--json"]);
    expect(diagnostics.served.lsp).toHaveLength(0);
    expect(json.served.lsp).toHaveLength(0);
  });
});
