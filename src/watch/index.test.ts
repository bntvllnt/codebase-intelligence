import fs from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import { analyzeProject } from "../../tests/helpers/analyze-project.js";
import { createTempRepo, removeTempRepos } from "../../tests/helpers/temp-repo.js";
import { computeWatchSnapshot, formatWatchSnapshotText, startWatch } from "./index.js";

const stoppers: Array<() => void> = [];

function watch(...args: Parameters<typeof startWatch>): void {
  stoppers.push(startWatch(...args));
}

afterEach(() => {
  for (const stop of stoppers.splice(0)) stop();
  removeTempRepos();
});

describe("computeWatchSnapshot", () => {
  const files = {
    "src/a.ts": "import { b } from './b.js';\nexport const a = b;\n",
    "src/b.ts": "export const b = 1;\n",
  };

  it("reports the real graph size with the default debounce", () => {
    const repo = createTempRepo(files, { git: false });

    const snapshot = computeWatchSnapshot(analyzeProject(repo.dir));

    expect(snapshot).toEqual({
      status: "ready",
      files: 2,
      dependencies: 1,
      debounceMs: 250,
      cacheUpdated: true,
      summary: "Watch ready for 2 files with 250ms debounce.",
    });
  });

  it("honours a custom debounce and renders the summary as text", () => {
    const repo = createTempRepo(files, { git: false });

    const snapshot = computeWatchSnapshot(analyzeProject(repo.dir), { once: true, debounceMs: 40 });

    expect(snapshot.debounceMs).toBe(40);
    expect(formatWatchSnapshotText(snapshot)).toBe("Watch ready for 2 files with 40ms debounce.");
  });
});

describe("startWatch", () => {
  it("debounces bursts of writes into one callback and only reports TypeScript files", async () => {
    const repo = createTempRepo({ "src/a.ts": "export const a = 1;\n" }, { git: false });
    const srcDir = path.join(repo.dir, "src");
    const changed: string[] = [];
    watch(srcDir, (file) => changed.push(file), { debounceMs: 150 });

    fs.writeFileSync(path.join(srcDir, "notes.md"), "ignored\n");
    fs.writeFileSync(path.join(srcDir, "a.ts"), "export const a = 2;\n");
    fs.writeFileSync(path.join(srcDir, "a.ts"), "export const a = 3;\n");

    await vi.waitFor(() => {
      expect(changed).toEqual(["a.ts"]);
    }, { timeout: 5000 });
    await delay(400);
    expect(changed).toEqual(["a.ts"]);
  });

  it("reports tsx files too", async () => {
    const repo = createTempRepo({ "src/a.ts": "export const a = 1;\n" }, { git: false });
    const srcDir = path.join(repo.dir, "src");
    const changed: string[] = [];
    watch(srcDir, (file) => changed.push(file), { debounceMs: 30 });

    fs.writeFileSync(path.join(srcDir, "view.tsx"), "export const View = () => null;\n");

    await vi.waitFor(() => {
      expect(changed).toContain("view.tsx");
    }, { timeout: 5000 });
  });

  it("cancels a pending callback when stopped", async () => {
    const repo = createTempRepo({ "src/a.ts": "export const a = 1;\n" }, { git: false });
    const srcDir = path.join(repo.dir, "src");
    const changed: string[] = [];
    const stop = startWatch(srcDir, (file) => changed.push(file), { debounceMs: 200 });

    fs.writeFileSync(path.join(srcDir, "a.ts"), "export const a = 2;\n");
    await delay(60);
    stop();
    await delay(500);

    expect(changed).toEqual([]);
    expect(() => {
      stop();
    }).not.toThrow();
  });

  it("fails fast for a directory that does not exist", () => {
    const repo = createTempRepo({ "src/a.ts": "export const a = 1;\n" }, { git: false });

    expect(() => startWatch(path.join(repo.dir, "missing"), () => undefined)).toThrow(/ENOENT/);
  });
});
