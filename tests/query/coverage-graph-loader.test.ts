import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { GraphLoadError, loadCodebaseGraph, type GraphLoadProgress } from "../../src/graph-loader/index.js";
import { createTempRepo, removeTempRepos } from "../helpers/temp-repo.js";

afterEach(removeTempRepos);

const LEGACY_DIR = ".code-visualizer";
const CANONICAL_DIR = ".codebase-intelligence";

function migrationMessages(events: GraphLoadProgress[]): string[] {
  return events.flatMap((event) => (event.step === "migration" ? [event.message] : []));
}

function loadWithProgress(dir: string): GraphLoadProgress[] {
  const events: GraphLoadProgress[] = [];
  loadCodebaseGraph({ targetPath: dir, cliVersion: "test", persist: false, onProgress: (event) => events.push(event) });
  return events;
}

describe("loadCodebaseGraph guard rails", () => {
  it("rejects a target path that does not exist", () => {
    const repo = createTempRepo({ "src/a.ts": "export const a = 1;\n" }, { git: false });
    const missing = path.join(repo.dir, "does-not-exist");

    expect(() => loadCodebaseGraph({ targetPath: missing, cliVersion: "test" })).toThrow(GraphLoadError);
    expect(() => loadCodebaseGraph({ targetPath: missing, cliVersion: "test" })).toThrow(`Path does not exist: ${missing}`);
  });

  it("rejects a project whose only TypeScript file the parser cannot place", () => {
    const repo = createTempRepo({ "x\\y.ts": "export const a = 1;\n" }, { git: false });
    expect(fs.readdirSync(repo.dir)).toEqual(["x\\y.ts"]);
    const events: GraphLoadProgress[] = [];

    expect(() =>
      loadCodebaseGraph({ targetPath: repo.dir, cliVersion: "test", onProgress: (event) => events.push(event) }),
    ).toThrow(`No TypeScript files found at ${repo.dir}`);

    expect(events.map((event) => event.step)).toEqual(["parse-start", "parse-complete"]);
    expect(events[1]).toMatchObject({ step: "parse-complete", fileCount: 0 });
  });

  it("surfaces the parser's own error when the target is not a directory", () => {
    const repo = createTempRepo({ "src/a.ts": "export const a = 1;\n" }, { git: false });

    expect(() => loadCodebaseGraph({ targetPath: path.join(repo.dir, "src/a.ts"), cliVersion: "test" })).toThrow(
      GraphLoadError,
    );
  });
});

describe("loadCodebaseGraph legacy index directory", () => {
  it("moves a legacy-only index to the canonical directory and says so", () => {
    const repo = createTempRepo({ "src/a.ts": "export const a = 1;\n" }, { git: false });
    fs.mkdirSync(path.join(repo.dir, LEGACY_DIR));
    fs.writeFileSync(path.join(repo.dir, LEGACY_DIR, "marker.txt"), "kept");

    const events = loadWithProgress(repo.dir);

    expect(migrationMessages(events)).toEqual([
      `Migrated legacy index ${path.join(repo.dir, LEGACY_DIR)} to ${path.join(repo.dir, CANONICAL_DIR)}`,
    ]);
    expect(fs.existsSync(path.join(repo.dir, LEGACY_DIR))).toBe(false);
    expect(fs.readFileSync(path.join(repo.dir, CANONICAL_DIR, "marker.txt"), "utf-8")).toBe("kept");
  });

  it("leaves a legacy index alone when the canonical directory already exists", () => {
    const repo = createTempRepo({ "src/a.ts": "export const a = 1;\n" }, { git: false });
    fs.mkdirSync(path.join(repo.dir, LEGACY_DIR));
    fs.mkdirSync(path.join(repo.dir, CANONICAL_DIR));

    const events = loadWithProgress(repo.dir);

    expect(migrationMessages(events)).toEqual([
      `Using ${path.join(repo.dir, CANONICAL_DIR)}; legacy index remains at ${path.join(repo.dir, LEGACY_DIR)}`,
    ]);
    expect(fs.existsSync(path.join(repo.dir, LEGACY_DIR))).toBe(true);
  });

  it("reports no migration when there is no legacy directory", () => {
    const repo = createTempRepo({ "src/a.ts": "export const a = 1;\n" }, { git: false });

    expect(migrationMessages(loadWithProgress(repo.dir))).toEqual([]);
  });
});
