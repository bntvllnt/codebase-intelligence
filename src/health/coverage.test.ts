import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createTempRepo, removeTempRepos } from "../../tests/helpers/temp-repo.js";
import { loadCoverage } from "./coverage.js";

function istanbulEntry(counts: number[]): { s: Record<string, number> } {
  return { s: Object.fromEntries(counts.map((count, index) => [String(index), count])) };
}

function project(): string {
  return createTempRepo({ "src/a.ts": "export const a = 1;\n" }, { git: false }).dir;
}

function writeCoverage(dir: string, name: string, content: unknown): void {
  const file = path.join(dir, "coverage", name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof content === "string" ? content : JSON.stringify(content));
}

afterEach(() => {
  removeTempRepos();
});

describe("loadCoverage", () => {
  it("falls back to static test matching without a root directory", () => {
    expect(loadCoverage()).toEqual({ source: "static-tests", files: new Map() });
  });

  it("falls back silently when the project has no coverage report", () => {
    const lookup = loadCoverage(project());

    expect(lookup).toEqual({ source: "static-tests", files: new Map() });
    expect(lookup.warning).toBeUndefined();
  });

  it("derives per-file statement coverage from coverage-final.json with relative and absolute keys", () => {
    const dir = project();
    writeCoverage(dir, "coverage-final.json", {
      "src/a.ts": istanbulEntry([1, 0, 3, 0]),
      [path.join(dir, "src", "b.ts")]: istanbulEntry([2, 2]),
      "./src/c.ts": istanbulEntry([0, 0, 0]),
      "src/mixed.ts": { s: { "0": 1, "1": "not-a-number", "2": 0 } },
    });

    const lookup = loadCoverage(dir);

    expect(lookup.source).toBe("istanbul");
    expect(lookup.warning).toBeUndefined();
    expect(Object.fromEntries(lookup.files)).toEqual({
      "src/a.ts": 0.5,
      "src/b.ts": 1,
      "src/c.ts": 0,
      "src/mixed.ts": 0.5,
    });
  });

  it("resolves a relative root directory", () => {
    const dir = project();
    writeCoverage(dir, "coverage-final.json", { "src/a.ts": istanbulEntry([1]) });

    const lookup = loadCoverage(path.relative(process.cwd(), dir));

    expect(lookup.source).toBe("istanbul");
    expect(lookup.files.get("src/a.ts")).toBe(1);
  });

  it("uses coverage.json when coverage-final.json is absent and prefers coverage-final.json when both exist", () => {
    const dir = project();
    writeCoverage(dir, "coverage.json", { "src/a.ts": istanbulEntry([0, 0]) });
    expect(loadCoverage(dir).files.get("src/a.ts")).toBe(0);

    writeCoverage(dir, "coverage-final.json", { "src/a.ts": istanbulEntry([1, 1]) });
    expect(loadCoverage(dir).files.get("src/a.ts")).toBe(1);
  });

  it("ignores entries without statement counts and warns when none remain", () => {
    const dir = project();
    writeCoverage(dir, "coverage-final.json", {
      "src/a.ts": { s: {} },
      "src/b.ts": { statementMap: {} },
      "src/c.ts": null,
      "src/d.ts": "text",
    });

    const lookup = loadCoverage(dir);

    expect(lookup.source).toBe("static-tests");
    expect(lookup.files.size).toBe(0);
    expect(lookup.warning).toBe("coverage/coverage-final.json has no Istanbul statement counts");
  });

  it("keeps valid entries when some entries are unusable", () => {
    const dir = project();
    writeCoverage(dir, "coverage-final.json", { "src/a.ts": istanbulEntry([1, 1]), "src/b.ts": { s: {} } });

    const lookup = loadCoverage(dir);

    expect(lookup.source).toBe("istanbul");
    expect([...lookup.files.keys()]).toEqual(["src/a.ts"]);
  });

  it("warns and falls back for malformed JSON", () => {
    const dir = project();
    writeCoverage(dir, "coverage-final.json", "{ truncated");

    const lookup = loadCoverage(dir);

    expect(lookup.source).toBe("static-tests");
    expect(lookup.files.size).toBe(0);
    expect(lookup.warning).toMatch(/^coverage\/coverage-final\.json could not be read: /);
  });

  it("warns and falls back when the report is not a JSON object", () => {
    const dir = project();

    writeCoverage(dir, "coverage-final.json", [1, 2, 3]);
    expect(loadCoverage(dir).warning).toBe("coverage/coverage-final.json is not a JSON object");

    writeCoverage(dir, "coverage-final.json", "null");
    expect(loadCoverage(dir)).toMatchObject({ source: "static-tests", warning: "coverage/coverage-final.json is not a JSON object" });
  });
});
