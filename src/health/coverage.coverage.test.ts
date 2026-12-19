import fs from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTempRepo, removeTempRepos } from "../../tests/helpers/temp-repo.js";
import { loadCoverage } from "./coverage.js";

afterEach(() => {
  vi.restoreAllMocks();
  removeTempRepos();
});

describe("loadCoverage when the report cannot be read", () => {
  it("names a failure that is not an Error by its text", () => {
    const repo = createTempRepo({ "coverage/coverage-final.json": "{}" }, { git: false });
    const reason: unknown = "disk vanished";
    vi.spyOn(fs, "readFileSync").mockImplementationOnce(() => {
      throw reason;
    });

    const lookup = loadCoverage(repo.dir);

    expect(lookup.source).toBe("static-tests");
    expect(lookup.files.size).toBe(0);
    expect(lookup.warning).toBe("coverage/coverage-final.json could not be read: disk vanished");
  });

  it("reports the message of an Error such as invalid JSON", () => {
    const repo = createTempRepo({ "coverage/coverage-final.json": "{ not json" }, { git: false });

    const lookup = loadCoverage(repo.dir);

    expect(lookup.source).toBe("static-tests");
    expect(lookup.warning).toMatch(/^coverage\/coverage-final\.json could not be read: /);
  });
});
