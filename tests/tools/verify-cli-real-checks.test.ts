import { describe, expect, it } from "vitest";
import {
  arrayAt,
  assertDependencyDensity,
  assertNoBannedPaths,
  assertParsedToTrackedRatio,
  assertTargetThresholds,
  checkChanges,
  checkCheckResult,
  checkCommandPayload,
  checkDependents,
  checkDuplicates,
  checkErrorMessage,
  checkFile,
  checkHotspots,
  checkImpact,
  checkInit,
  checkOverview,
  checkRename,
  checkSearch,
  checkSymbol,
  findBannedPath,
  firstExportName,
  GENERATED_DIRS,
  hotspotFiles,
  LARGE_REPO_FILE_THRESHOLD,
  overviewFileCount,
} from "../../tools/verify-cli-real-checks.mjs";
import type { Target } from "../../tools/verify-cli-real-targets.mjs";

const target: Target = { name: "t", path: "/p", file: "src/a.ts", symbol: "alpha" };

describe("constants", () => {
  it("lists the generated directories the parser also ignores", () => {
    expect([...GENERATED_DIRS].sort()).toEqual(
      [".cache", ".code-visualizer", ".next", ".turbo", ".worktrees", "coverage", "dist"].sort(),
    );
    expect(LARGE_REPO_FILE_THRESHOLD).toBe(300);
  });
});

describe("payload readers", () => {
  it("arrayAt returns an array value as is, the first array under a key, or []", () => {
    expect(arrayAt([1], ["x"])).toEqual([1]);
    expect(arrayAt({ a: "no", b: [2], c: [3] }, ["a", "b", "c"])).toEqual([2]);
    expect(arrayAt({ a: "no" }, ["a", "z"])).toEqual([]);
    expect(arrayAt(undefined, ["a"])).toEqual([]);
    expect(arrayAt(null, ["a"])).toEqual([]);
  });

  it("hotspotFiles reads file, path, id or relativePath in that priority and skips non-strings", () => {
    const payload = {
      hotspots: [
        { file: "f.ts", path: "ignored.ts" },
        { path: "p.ts", id: "ignored.ts" },
        { id: "i.ts" },
        { relativePath: "r.ts" },
        { path: 7 },
        {},
        null,
      ],
    };
    expect(hotspotFiles(payload)).toEqual(["f.ts", "p.ts", "i.ts", "r.ts"]);
    expect(hotspotFiles([{ path: "bare.ts" }])).toEqual(["bare.ts"]);
    expect(hotspotFiles({ files: [{ path: "a.ts" }] })).toEqual(["a.ts"]);
    expect(hotspotFiles({ results: [{ path: "b.ts" }] })).toEqual(["b.ts"]);
    expect(hotspotFiles({})).toEqual([]);
  });

  it("firstExportName returns the first string name, or undefined", () => {
    expect(firstExportName({ exports: [{ name: 1 }, null, { name: "second" }, { name: "third" }] })).toBe("second");
    expect(firstExportName({ exports: [{ name: 1 }] })).toBeUndefined();
    expect(firstExportName({ exports: [] })).toBeUndefined();
    expect(firstExportName({})).toBeUndefined();
  });

  it("overviewFileCount prefers files, then fileCount, then totalFiles", () => {
    expect(overviewFileCount({ files: 1, fileCount: 2, totalFiles: 3 })).toBe(1);
    expect(overviewFileCount({ fileCount: 2, totalFiles: 3 })).toBe(2);
    expect(overviewFileCount({ totalFiles: 3 })).toBe(3);
    expect(overviewFileCount({ files: 0 })).toBe(0);
  });

  it.each([{}, { files: "12" }, { totalFiles: null }])("overviewFileCount rejects %j", (overview) => {
    expect(() => overviewFileCount(overview)).toThrow("missing file count");
  });
});

describe("parsed-to-tracked ratio", () => {
  it("is skipped when git tracks nothing", () => {
    expect(() => {
      assertParsedToTrackedRatio(0, 10_000);
    }).not.toThrow();
  });

  it("allows tracked * 1.25 + 20 parsed files, rounded up", () => {
    expect(() => {
      assertParsedToTrackedRatio(10, 33);
    }).not.toThrow();
    expect(() => {
      assertParsedToTrackedRatio(10, 34);
    }).toThrow("parsed 34 files but git tracks 10; likely generated/worktree pollution");
  });
});

describe("dependency density", () => {
  it("is skipped below the large-repo threshold or without a dependency count", () => {
    expect(() => {
      assertDependencyDensity({ files: 299, totalDependencies: 0 });
    }).not.toThrow();
    expect(() => {
      assertDependencyDensity({ files: 5000 });
    }).not.toThrow();
    expect(() => {
      assertDependencyDensity({ files: 5000, totalDependencies: "many" });
    }).not.toThrow();
  });

  it("requires 5% of the file count in dependencies for large repos", () => {
    expect(() => {
      assertDependencyDensity({ files: 300, totalDependencies: 15 });
    }).not.toThrow();
    expect(() => {
      assertDependencyDensity({ files: 300, totalDependencies: 14 });
    }).toThrow("only 14 dependencies for 300 files; likely unresolved workspace imports");
  });

  it("propagates a missing file count", () => {
    expect(() => {
      assertDependencyDensity({});
    }).toThrow("missing file count");
  });
});

describe("target thresholds", () => {
  it("passes when no thresholds are configured or all are met", () => {
    expect(() => {
      assertTargetThresholds(target, { files: 1, totalDependencies: 0 });
    }).not.toThrow();
    expect(() => {
      assertTargetThresholds({ ...target, minFiles: 2, minDependencies: 3 }, { files: 2, totalDependencies: 3 });
    }).not.toThrow();
  });

  it("fails below minFiles", () => {
    expect(() => {
      assertTargetThresholds({ ...target, minFiles: 5 }, { files: 4 });
    }).toThrow("expected at least 5 files for t, got 4");
  });

  it("fails below minDependencies, but only when the overview reports dependencies", () => {
    expect(() => {
      assertTargetThresholds({ ...target, minDependencies: 5 }, { files: 9, totalDependencies: 4 });
    }).toThrow("expected at least 5 dependencies for t, got 4");
    expect(() => {
      assertTargetThresholds({ ...target, minDependencies: 5 }, { files: 9 });
    }).not.toThrow();
  });
});

describe("banned paths", () => {
  it.each([
    ["src/dist/x.ts"],
    [".next"],
    ["a/coverage/b"],
    ["a/.turbo/b"],
    ["a/.cache/b"],
    ["a/.worktrees/b"],
    ["a/.code-visualizer/b"],
    ["src\\dist\\x.ts"],
    ["a/.claude/worktrees/b"],
  ])("flags %s", (value) => {
    expect(findBannedPath(value)).toBe(value);
  });

  it.each([
    ["plain"],
    ["src/ok/file.ts"],
    [".hidden"],
    [".claude/settings.json"],
    ["a/worktrees/b"],
    ["src/dist/package.json:12"],
    [42],
    [null],
    [undefined],
    [true],
  ])("accepts %j", (value) => {
    expect(findBannedPath(value)).toBe("");
  });

  it("searches nested arrays and objects and returns the first violation", () => {
    expect(findBannedPath({ a: "ok", b: [["fine"], { c: "x/.turbo/y" }], d: "z/dist/w" })).toBe("x/.turbo/y");
    expect(findBannedPath({ a: ["ok", { b: "also/ok" }], c: [] })).toBe("");
    expect(findBannedPath([])).toBe("");
  });

  it("skips the cache key only at the top level, where array items still count as top level", () => {
    expect(findBannedPath({ cache: { cacheDir: "/p/.code-visualizer" } })).toBe("");
    expect(findBannedPath({ nested: { cache: "/p/.code-visualizer" } })).toBe("/p/.code-visualizer");
    expect(findBannedPath([{ cache: "x/dist/y" }])).toBe("");
    expect(findBannedPath({ list: [{ cache: "x/dist/y" }] })).toBe("x/dist/y");
  });

  it("assertNoBannedPaths names the location and the path", () => {
    expect(() => {
      assertNoBannedPaths({ changedFiles: ["dist/gen.ts"] }, "changes /repo");
    }).toThrow("banned generated/worktree path in changes /repo: dist/gen.ts");
    expect(() => {
      assertNoBannedPaths({ changedFiles: ["src/a.ts"] }, "changes /repo");
    }).not.toThrow();
  });
});

describe("checkOverview", () => {
  it("reports the file count when every invariant holds", () => {
    expect(checkOverview({ files: 12, totalDependencies: 4 }, target, 12)).toBe("12 files");
  });

  it("fails on the first violated invariant", () => {
    expect(() => checkOverview({}, target, 0)).toThrow("missing file count");
    expect(() => checkOverview({ files: 100 }, target, 10)).toThrow("likely generated/worktree pollution");
    expect(() => checkOverview({ files: 400, totalDependencies: 1 }, target, 400)).toThrow("likely unresolved workspace imports");
    expect(() => checkOverview({ files: 3 }, { ...target, minFiles: 9 }, 3)).toThrow("expected at least 9 files for t, got 3");
  });
});

describe("per-command payload checks", () => {
  it("checkHotspots needs at least one ranked entry", () => {
    expect(checkHotspots({ hotspots: [{ path: "a" }] })).toBe("ranked");
    expect(checkHotspots([{ path: "a" }])).toBe("ranked");
    expect(() => checkHotspots({ hotspots: [] })).toThrow("empty hotspots");
    expect(() => checkHotspots({})).toThrow("empty hotspots");
  });

  it("checkFile needs the path and the expected export", () => {
    const ok = { path: "src/a.ts", exports: [{ name: "beta" }, { name: "alpha" }] };
    expect(checkFile(ok, target)).toBe("src/a.ts / alpha");
    expect(() => checkFile({ ...ok, path: "" }, target)).toThrow("missing expected export");
    expect(() => checkFile({ path: "src/a.ts", exports: [{ name: "beta" }] }, target)).toThrow("missing expected export");
    expect(() => checkFile({ path: "src/a.ts" }, target)).toThrow("missing expected export");
  });

  it("checkSearch needs a results key and counts only array results", () => {
    expect(checkSearch({ results: [1, 2] })).toBe("2 results");
    expect(checkSearch({ results: "none" })).toBe("0 results");
    expect(() => checkSearch({})).toThrow("missing results");
  });

  it("checkChanges needs changedFiles", () => {
    expect(checkChanges({ changedFiles: ["a", "b"] })).toBe("2 changed");
    expect(() => checkChanges({})).toThrow("missing changedFiles");
  });

  it("checkDependents needs both dependent arrays", () => {
    const ok = { directDependents: [], transitiveDependents: [], totalAffected: 3 };
    expect(checkDependents(ok)).toBe("3 affected");
    expect(() => checkDependents({ transitiveDependents: [] })).toThrow("missing dependent arrays");
    expect(() => checkDependents({ directDependents: [] })).toThrow("missing dependent arrays");
  });

  it("checkCommandPayload rejects non-objects for every command", () => {
    for (const bad of [null, undefined, "text", 0]) {
      expect(() => checkCommandPayload("modules", bad)).toThrow("invalid JSON object");
    }
    expect(checkCommandPayload("modules", {})).toBe("json ok");
    expect(checkCommandPayload("clusters", [])).toBe("json ok");
  });

  it("checkCommandPayload validates the map payload", () => {
    expect(checkCommandPayload("map", { contextPack: {}, nodes: [] })).toBe("json ok");
    expect(() => checkCommandPayload("map", { nodes: [] })).toThrow("bad map payload");
    expect(() => checkCommandPayload("map", { contextPack: {}, nodes: {} })).toThrow("bad map payload");
  });

  it("checkCommandPayload validates the drift payload", () => {
    expect(checkCommandPayload("drift", { mode: "report-only", findings: [] })).toBe("json ok");
    expect(() => checkCommandPayload("drift", { mode: "enforce", findings: [] })).toThrow("bad drift payload");
    expect(() => checkCommandPayload("drift", { mode: "report-only", findings: {} })).toThrow("bad drift payload");
  });

  it("checkCommandPayload validates the health payload", () => {
    expect(checkCommandPayload("health", { score: 80, hotspots: [] })).toBe("json ok");
    expect(() => checkCommandPayload("health", { score: "80", hotspots: [] })).toThrow("bad health payload");
    expect(() => checkCommandPayload("health", { score: 80, hotspots: {} })).toThrow("bad health payload");
  });

  it("checkDuplicates validates mode, threshold and families", () => {
    const ok = { mode: "weak", threshold: 30, families: [], totalFamilies: 0 };
    expect(checkDuplicates(ok)).toBe("0 families");
    expect(() => checkDuplicates({ ...ok, mode: "strong" })).toThrow("bad duplicates payload");
    expect(() => checkDuplicates({ ...ok, threshold: "30" })).toThrow("bad duplicates payload");
    expect(() => checkDuplicates({ ...ok, families: {} })).toThrow("bad duplicates payload");
  });

  it("checkCheckResult accepts a verdict or findings and reports the exit status", () => {
    expect(checkCheckResult({ verdict: "pass" }, 0)).toBe("exit 0");
    expect(checkCheckResult({ findings: [] }, 1)).toBe("exit 1");
    expect(() => checkCheckResult({}, 0)).toThrow("missing verdict/findings");
  });

  it("checkSymbol, checkImpact and checkRename compare against the target symbol", () => {
    expect(checkSymbol({ name: "alpha" }, target)).toBe("alpha");
    expect(() => checkSymbol({ name: "beta" }, target)).toThrow("wrong symbol");
    expect(checkImpact({ symbol: "alpha", totalAffected: 2 }, target)).toBe("2 affected");
    expect(() => checkImpact({ symbol: "beta" }, target)).toThrow("wrong symbol");
    expect(checkRename({ oldName: "alpha", totalReferences: 4 }, target)).toBe("4 refs");
    expect(() => checkRename({ oldName: "beta", totalReferences: 4 }, target)).toThrow("bad rename payload");
    expect(() => checkRename({ oldName: "alpha", totalReferences: "4" }, target)).toThrow("bad rename payload");
  });

  it("checkInit needs the agent files and a JSON object", () => {
    expect(checkInit(true, {})).toBe("AGENTS.md + CLAUDE.md");
    expect(() => checkInit(false, {})).toThrow("missing agent files");
    expect(() => checkInit(true, null)).toThrow("invalid JSON");
    expect(() => checkInit(true, "text")).toThrow("invalid JSON");
  });

  it("checkErrorMessage requires the explanation on stderr", () => {
    expect(checkErrorMessage({ stderr: "boom: Invalid enum value" }, "Invalid enum value", "missing")).toBe("exit 2");
    expect(() => checkErrorMessage({ stderr: "boom" }, "Invalid enum value", "missing metric error")).toThrow(
      "missing metric error",
    );
  });
});
