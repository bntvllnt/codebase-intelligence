import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildRepoGraph } from "../../tests/helpers/analyze-project.js";
import { createTempRepo, removeTempRepos, type TempRepo } from "../../tests/helpers/temp-repo.js";
import { runCheck } from "../rules/check.js";
import { ALL_RULES } from "../rules/registry.js";
import type { CheckResult } from "../types/index.js";
import { formatFindingHistoryText, readFindingHistory, recordFindingHistory } from "./index.js";

const COMMENT_ONLY = {
  rules: Object.fromEntries(ALL_RULES.map((rule) => [rule.id, rule.id === "no-comments" ? "warn" : "off"])),
};

function project(): TempRepo {
  return createTempRepo(
    {
      "src/a.ts": "export const a = 1;\n// first\n",
      "src/b.ts": "export const b = 2;\n// second\n",
    },
    { git: false, config: COMMENT_ONLY },
  );
}

function check(repo: TempRepo): CheckResult {
  return runCheck(buildRepoGraph(repo.dir), repo.dir);
}

function historyFile(repo: TempRepo): string {
  return path.join(repo.dir, ".codebase-intelligence", "history.json");
}

afterEach(() => {
  removeTempRepos();
});

describe("readFindingHistory", () => {
  it("reports an empty history for a project that never recorded one", () => {
    const repo = project();

    expect(readFindingHistory(repo.dir)).toEqual({
      path: historyFile(repo),
      entries: [],
      trend: {},
      summary: "No local finding history yet.",
    });
  });

  it("treats malformed or non-array history files as empty", () => {
    const repo = project();
    fs.mkdirSync(path.dirname(historyFile(repo)), { recursive: true });

    fs.writeFileSync(historyFile(repo), "{ not json");
    expect(readFindingHistory(repo.dir).entries).toEqual([]);

    fs.writeFileSync(historyFile(repo), JSON.stringify({ entries: [] }));
    expect(readFindingHistory(repo.dir).entries).toEqual([]);
  });

  it("drops entries that are not objects with a timestamp", () => {
    const repo = project();
    fs.mkdirSync(path.dirname(historyFile(repo)), { recursive: true });
    const valid = { timestamp: "2026-01-01T00:00:00.000Z", verdict: "pass", summary: { error: 0, warn: 0 }, fingerprints: ["a", "b"] };
    fs.writeFileSync(historyFile(repo), JSON.stringify([null, 3, { fingerprints: [] }, valid]));

    const history = readFindingHistory(repo.dir);

    expect(history.entries).toEqual([valid]);
    expect(history.summary).toBe("1 run(s), latest finding count 2.");
  });
});

describe("recordFindingHistory", () => {
  it("appends a run with sorted fingerprints and reports the trend between runs", () => {
    const repo = project();
    const first = check(repo);
    expect(first.findings).toHaveLength(2);

    const afterFirst = recordFindingHistory(repo.dir, first);

    expect(afterFirst.entries).toHaveLength(1);
    expect(afterFirst.entries[0]).toMatchObject({ verdict: first.verdict, summary: first.summary });
    expect(afterFirst.entries[0].fingerprints).toEqual(first.findings.map((finding) => finding.fingerprint).sort());
    expect(new Date(afterFirst.entries[0].timestamp).toISOString()).toBe(afterFirst.entries[0].timestamp);
    expect(afterFirst.trend).toEqual({ previous: undefined, current: 2, delta: undefined });
    expect(afterFirst.summary).toBe("1 run(s), latest finding count 2.");

    repo.write("src/b.ts", "export const b = 2;\n");
    const afterSecond = recordFindingHistory(repo.dir, check(repo));

    expect(afterSecond.entries).toHaveLength(2);
    expect(afterSecond.trend).toEqual({ previous: 2, current: 1, delta: -1 });
    expect(afterSecond.summary).toBe("2 run(s), latest finding count 1.");
    expect(readFindingHistory(repo.dir)).toEqual(afterSecond);
    expect(fs.readFileSync(historyFile(repo), "utf-8").endsWith("]\n")).toBe(true);
  });

  it("starts over from a corrupted history file", () => {
    const repo = project();
    fs.mkdirSync(path.dirname(historyFile(repo)), { recursive: true });
    fs.writeFileSync(historyFile(repo), "garbage");

    const history = recordFindingHistory(repo.dir, check(repo));

    expect(history.entries).toHaveLength(1);
    expect(JSON.parse(fs.readFileSync(historyFile(repo), "utf-8"))).toHaveLength(1);
  });

  it("records a clean run as zero findings", () => {
    const repo = createTempRepo({ "src/a.ts": "export const a = 1;\n" }, { git: false, config: COMMENT_ONLY });

    const history = recordFindingHistory(repo.dir, check(repo));

    expect(history.entries[0].fingerprints).toEqual([]);
    expect(history.trend).toEqual({ previous: undefined, current: 0, delta: undefined });
    expect(history.summary).toBe("1 run(s), latest finding count 0.");
  });
});

describe("formatFindingHistoryText", () => {
  it("prints the summary, history path and the finding delta", () => {
    const repo = project();
    recordFindingHistory(repo.dir, check(repo));
    expect(formatFindingHistoryText(readFindingHistory(repo.dir))).toBe(
      `1 run(s), latest finding count 2.\npath=${historyFile(repo)}\ndelta=n/a`,
    );

    repo.write("src/a.ts", "export const a = 1;\n");
    repo.write("src/b.ts", "export const b = 2;\n");
    recordFindingHistory(repo.dir, check(repo));
    expect(formatFindingHistoryText(readFindingHistory(repo.dir))).toBe(
      `2 run(s), latest finding count 0.\npath=${historyFile(repo)}\ndelta=-2`,
    );
  });
});
