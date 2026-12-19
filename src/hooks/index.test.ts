import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createTempRepo, removeTempRepos } from "../../tests/helpers/temp-repo.js";
import { formatHooksText, installHooks } from "./index.js";

const DEFAULT_COMMAND = "codebase-intelligence ci . --base origin/main --new-only --summary";

function hookPathOf(dir: string): string {
  return path.join(dir, ".git", "hooks", "pre-commit");
}

function commitWithHooks(dir: string): void {
  execFileSync("git", ["-c", "core.hooksPath=.git/hooks", "-c", "commit.gpgsign=false", "commit", "--allow-empty", "-q", "-m", "probe"], {
    cwd: dir,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

afterEach(() => {
  removeTempRepos();
});

describe("installHooks", () => {
  it("plans the install without touching the repository by default", () => {
    const repo = createTempRepo({ "src/a.ts": "export const a = 1;\n" });
    const hookPath = hookPathOf(repo.dir);

    const result = installHooks(repo.dir);

    expect(result).toEqual({
      action: "planned",
      hookPath,
      dryRun: true,
      command: DEFAULT_COMMAND,
      summary: `Would install pre-commit hook at ${hookPath}`,
    });
    expect(fs.existsSync(hookPath)).toBe(false);
  });

  it("writes an executable shell script containing the command when applied", () => {
    const repo = createTempRepo({ "src/a.ts": "export const a = 1;\n" });
    const hookPath = hookPathOf(repo.dir);

    const result = installHooks(repo.dir, { dryRun: false });

    expect(result).toMatchObject({ action: "installed", dryRun: false, hookPath, summary: `Installed pre-commit hook at ${hookPath}` });
    expect(fs.readFileSync(hookPath, "utf-8")).toBe(`#!/bin/sh\n${DEFAULT_COMMAND}\n`);
    expect(fs.statSync(hookPath).mode & 0o100).not.toBe(0);
  });

  it("uses a custom command and overwrites an existing hook idempotently", () => {
    const repo = createTempRepo({ "src/a.ts": "export const a = 1;\n" });
    const hookPath = hookPathOf(repo.dir);
    fs.writeFileSync(hookPath, "#!/bin/sh\necho stale\n");

    const first = installHooks(repo.dir, { dryRun: false, command: "echo custom" });
    const second = installHooks(repo.dir, { dryRun: false, command: "echo custom" });

    expect(first.command).toBe("echo custom");
    expect(second).toEqual(first);
    expect(fs.readFileSync(hookPath, "utf-8")).toBe("#!/bin/sh\necho custom\n");
  });

  it("creates the hooks directory when the project has none yet", () => {
    const repo = createTempRepo({ "src/a.ts": "export const a = 1;\n" }, { git: false });

    installHooks(repo.dir, { dryRun: false });

    expect(fs.existsSync(hookPathOf(repo.dir))).toBe(true);
  });

  it("only plans an uninstall on a dry run and keeps the hook", () => {
    const repo = createTempRepo({ "src/a.ts": "export const a = 1;\n" });
    installHooks(repo.dir, { dryRun: false });

    const result = installHooks(repo.dir, { uninstall: true });

    expect(result).toMatchObject({ action: "planned", dryRun: true, summary: `Would remove ${hookPathOf(repo.dir)}` });
    expect(fs.existsSync(hookPathOf(repo.dir))).toBe(true);
  });

  it("removes the hook on an applied uninstall and tolerates a missing hook", () => {
    const repo = createTempRepo({ "src/a.ts": "export const a = 1;\n" });
    installHooks(repo.dir, { dryRun: false });

    const removed = installHooks(repo.dir, { uninstall: true, dryRun: false });
    expect(removed).toMatchObject({ action: "removed", dryRun: false, summary: `Removed ${hookPathOf(repo.dir)}` });
    expect(fs.existsSync(hookPathOf(repo.dir))).toBe(false);

    expect(installHooks(repo.dir, { uninstall: true, dryRun: false }).action).toBe("removed");
  });

  it("is honoured by git: the installed hook runs on commit and a failing hook blocks it", () => {
    const repo = createTempRepo({ "src/a.ts": "export const a = 1;\n" });

    installHooks(repo.dir, { dryRun: false, command: "echo ran > hook-ran.txt" });
    commitWithHooks(repo.dir);
    expect(fs.readFileSync(path.join(repo.dir, "hook-ran.txt"), "utf-8")).toBe("ran\n");

    installHooks(repo.dir, { dryRun: false, command: "exit 1" });
    const before = repo.git("rev-parse", "HEAD");
    expect(() => {
      commitWithHooks(repo.dir);
    }).toThrow();
    expect(repo.git("rev-parse", "HEAD")).toBe(before);
  });
});

describe("formatHooksText", () => {
  it("prints the summary and the command", () => {
    const repo = createTempRepo({ "src/a.ts": "export const a = 1;\n" }, { git: false });
    const text = formatHooksText(installHooks(repo.dir));

    expect(text).toBe(`Would install pre-commit hook at ${hookPathOf(repo.dir)}\ncommand=${DEFAULT_COMMAND}`);
  });
});
