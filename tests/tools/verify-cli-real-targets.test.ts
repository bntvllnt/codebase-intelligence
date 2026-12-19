import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { resolveConfig } from "../../tools/verify-cli-real-config.mjs";
import {
  applyHeavyThresholds,
  buildTargets,
  discoverHomeTargets,
  loadMatrixFile,
  targetsFromSpec,
  trackedTypeScriptCount,
  uniqueTargets,
} from "../../tools/verify-cli-real-targets.mjs";
import type { Target } from "../../tools/verify-cli-real-targets.mjs";
import { initTrackedRepo, makeTempDir, removeTempDirs, tsFiles, writeFiles } from "./verify-cli-real-fixtures.js";

afterEach(removeTempDirs);

function target(name: string, targetPath: string, extra: Partial<Target> = {}): Target {
  return { name, path: targetPath, file: "", symbol: "", ...extra };
}

function writeMatrix(content: string): string {
  const file = path.join(makeTempDir(), "matrix.json");
  fs.writeFileSync(file, content);
  return file;
}

/**
 * A fake home directory with real git repositories: beta(5), edge(4, at the default depth limit),
 * alpha(3), tiny(1) are discoverable; the rest must be skipped or never reached.
 */
function buildHome(): string {
  const home = makeTempDir("cbi-home-");
  initTrackedRepo(path.join(home, "work", "alpha"), tsFiles(3));
  initTrackedRepo(path.join(home, "work", "beta"), tsFiles(5));
  initTrackedRepo(path.join(home, "work", "tiny"), tsFiles(1));
  initTrackedRepo(path.join(home, "x1", "x2", "x3", "x4", "edge"), tsFiles(4));
  initTrackedRepo(path.join(home, "work", "alpha", "vendor", "inner"), tsFiles(9));
  initTrackedRepo(path.join(home, "node_modules", "dep"), tsFiles(8));
  initTrackedRepo(path.join(home, ".claude", "worktrees", "wt"), tsFiles(8));
  initTrackedRepo(path.join(home, "a", "b", "c", "d", "e", "far"), tsFiles(7));
  fs.writeFileSync(path.join(home, "notes.txt"), "not a directory");
  fs.symlinkSync(path.join(home, "work", "beta"), path.join(home, "link-to-beta"));
  return home;
}

const discoveryLimits = { maxDepth: 5, limit: 6 };

describe("targetsFromSpec", () => {
  it("trims, drops blanks and numbers the remaining specs", () => {
    expect(targetsFromSpec([" /a ", "", "  ", "/b"], "external")).toEqual([
      { name: "external-1", path: "/a", file: "", symbol: "" },
      { name: "external-2", path: "/b", file: "", symbol: "" },
    ]);
  });

  it("returns nothing for the empty spec an unset environment produces", () => {
    expect(targetsFromSpec([""], "external")).toEqual([]);
  });
});

describe("loadMatrixFile", () => {
  it("returns no targets without a file path", () => {
    expect(loadMatrixFile(undefined)).toEqual([]);
    expect(loadMatrixFile("")).toEqual([]);
  });

  it("reads a top-level array and applies per-field defaults", () => {
    const file = writeMatrix(
      JSON.stringify([
        { name: "named", path: "/a", file: "src/a.ts", symbol: "alpha", minFiles: 10, minDependencies: 4 },
        { path: "/b", minFiles: "10", minDependencies: null },
        { name: "no-path" },
        { path: "" },
      ]),
    );
    expect(loadMatrixFile(file)).toEqual([
      { name: "named", path: "/a", file: "src/a.ts", symbol: "alpha", minFiles: 10, minDependencies: 4 },
      { name: "matrix-2", path: "/b", file: "", symbol: "", minFiles: undefined, minDependencies: undefined },
    ]);
  });

  it("reads the targets array of an object", () => {
    const file = writeMatrix(JSON.stringify({ targets: [{ path: "/a" }] }));
    expect(loadMatrixFile(file).map((entry) => entry.name)).toEqual(["matrix-1"]);
  });

  it.each([["{}"], ['{"targets":"nope"}'], ["{\"other\":[]}"]])("returns nothing for %s", (content) => {
    expect(loadMatrixFile(writeMatrix(content))).toEqual([]);
  });

  it("throws on malformed JSON", () => {
    expect(() => loadMatrixFile(writeMatrix("{not json"))).toThrow(SyntaxError);
  });

  it("throws when the file is missing", () => {
    expect(() => loadMatrixFile(path.join(makeTempDir(), "absent.json"))).toThrow(/ENOENT/);
  });
});

describe("applyHeavyThresholds", () => {
  const self = "/self";

  it("does nothing outside the heavy profile", () => {
    const list = [target("a", "/a")];
    applyHeavyThresholds(list, "default", self, 300, 5);
    expect(list[0]).toEqual(target("a", "/a"));
  });

  it("gives non-self targets default minimums without overriding their own", () => {
    const list = [
      target("self", "/self/../self"),
      target("plain", "/a"),
      target("own", "/b", { minFiles: 7, minDependencies: 2 }),
      target("unset", "/c", { minFiles: undefined }),
    ];
    applyHeavyThresholds(list, "heavy", self, 300, 5);
    expect(list.map((entry) => [entry.name, entry.minFiles, entry.minDependencies])).toEqual([
      ["self", undefined, undefined],
      ["plain", 300, 5],
      ["own", 7, 2],
      ["unset", 300, 5],
    ]);
  });

  it("sets minDependencies only when the default is positive", () => {
    const list = [target("plain", "/a")];
    applyHeavyThresholds(list, "heavy", self, 300, 0);
    expect(list[0]?.minFiles).toBe(300);
    expect(list[0]?.minDependencies).toBeUndefined();
  });
});

describe("uniqueTargets", () => {
  it("drops missing paths and keeps the first of targets that share a real path", () => {
    const dir = makeTempDir();
    const link = path.join(makeTempDir(), "link");
    fs.symlinkSync(dir, link);
    const other = makeTempDir();
    const result = uniqueTargets([
      target("missing", path.join(dir, "absent")),
      target("first", dir),
      target("via-link", link),
      target("again", dir),
      target("other", other),
    ]);
    expect(result.map((entry) => entry.name)).toEqual(["first", "other"]);
  });
});

describe("trackedTypeScriptCount", () => {
  it("counts tracked .ts and .tsx files, not declarations or other files, within the target directory", () => {
    const repo = initTrackedRepo(makeTempDir(), {
      "a.ts": "",
      "b.tsx": "",
      "c.d.ts": "",
      "d.js": "",
      "README.md": "",
      "sub/e.ts": "",
      "sub/deep/f.ts": "",
    });
    expect(trackedTypeScriptCount(repo)).toBe(4);
    expect(trackedTypeScriptCount(path.join(repo, "sub"))).toBe(2);
  });

  it("ignores files git does not track", () => {
    const repo = initTrackedRepo(makeTempDir(), { "a.ts": "" });
    writeFiles(repo, { "untracked.ts": "" });
    expect(trackedTypeScriptCount(repo)).toBe(1);
  });

  it("returns 0 outside a git repository", () => {
    const dir = makeTempDir();
    writeFiles(dir, { "a.ts": "" });
    expect(trackedTypeScriptCount(dir)).toBe(0);
  });

  it("returns 0 when git cannot list the files", () => {
    const repo = initTrackedRepo(makeTempDir(), { "a.ts": "" });
    fs.writeFileSync(path.join(repo, ".git", "index"), "corrupt");
    expect(trackedTypeScriptCount(repo)).toBe(0);
  });

  it("counts a tracked symlink whose path is the target itself", () => {
    const dir = makeTempDir();
    writeFiles(dir, { "real/e.ts": "" });
    fs.symlinkSync("real", path.join(dir, "link.ts"));
    initTrackedRepo(dir, {});
    expect(trackedTypeScriptCount(path.join(dir, "link.ts"))).toBe(1);
  });
});

describe("discoverHomeTargets", () => {
  it("returns the largest repositories first, named by rank and directory", () => {
    const found = discoverHomeTargets(buildHome(), 1, discoveryLimits);
    expect(found.map((entry) => entry.name)).toEqual([
      "home-1-beta",
      "home-2-edge",
      "home-3-alpha",
      "home-4-tiny",
    ]);
    expect(found.every((entry) => entry.file === "" && entry.symbol === "")).toBe(true);
    expect(found[0]?.path.endsWith(path.join("work", "beta"))).toBe(true);
  });

  it("applies the minimum tracked file count", () => {
    const names = discoverHomeTargets(buildHome(), 4, discoveryLimits).map((entry) => entry.name);
    expect(names).toEqual(["home-1-beta", "home-2-edge"]);
  });

  it("keeps only `limit` repositories", () => {
    const names = discoverHomeTargets(buildHome(), 1, { maxDepth: 5, limit: 2 }).map((entry) => entry.name);
    expect(names).toEqual(["home-1-beta", "home-2-edge"]);
  });

  it("does not look deeper than maxDepth", () => {
    const names = discoverHomeTargets(buildHome(), 1, { maxDepth: 4, limit: 6 }).map((entry) => entry.name);
    expect(names).toEqual(["home-1-beta", "home-2-alpha", "home-3-tiny"]);
  });

  it("returns nothing for a home directory that does not exist", () => {
    expect(discoverHomeTargets(path.join(makeTempDir(), "absent"), 1, discoveryLimits)).toEqual([]);
  });
});

describe("buildTargets", () => {
  it("starts from the tool's own repository with its fixed file and symbol", () => {
    const root = makeTempDir();
    expect(buildTargets(resolveConfig([], {}), root, "/unused")).toEqual([
      { name: "self", path: root, file: "src/install/index.ts", symbol: "upsertManagedBlock" },
    ]);
  });

  it("orders self, matrix, explicit specs and flag targets, dropping missing paths and duplicates", () => {
    const root = makeTempDir();
    const matrixRepo = makeTempDir();
    const envRepo = makeTempDir();
    const flagRepo = makeTempDir();
    const matrix = writeMatrix(
      JSON.stringify({ targets: [{ name: "from-matrix", path: matrixRepo, file: "src/a.ts", symbol: "alpha" }] }),
    );
    const config = resolveConfig(["--matrix", matrix, "--target", `${flagRepo},${matrixRepo},${root}`], {
      CBI_REAL_TARGETS: `${envRepo},/absent/repo`,
    });
    const names = buildTargets(config, root, "/unused").map((entry) => [entry.name, entry.path]);
    expect(names).toEqual([
      ["self", root],
      ["from-matrix", matrixRepo],
      ["external-1", envRepo],
      ["external-3", flagRepo],
    ]);
  });

  it("applies heavy thresholds to everything but the tool's own repository", () => {
    const root = makeTempDir();
    const external = makeTempDir();
    const config = resolveConfig(["--profile", "heavy", "--target", external], {
      CBI_REAL_MIN_FILES: "40",
      CBI_REAL_MIN_DEPS: "9",
    });
    const [self, other] = buildTargets(config, root, "/unused");
    expect(self.minFiles).toBeUndefined();
    expect(other).toMatchObject({ path: external, minFiles: 40, minDependencies: 9 });
  });

  it("discovers repositories under --home and honors the depth and limit settings", () => {
    const home = buildHome();
    const config = resolveConfig(["--home", home], { CBI_REAL_DISCOVER_LIMIT: "2" });
    const names = buildTargets(config, makeTempDir(), "/unused").map((entry) => entry.name);
    expect(names).toEqual(["self", "home-1-beta", "home-2-edge"]);
    const shallow = resolveConfig(["--home", home], { CBI_REAL_DISCOVER_DEPTH: "1" });
    expect(buildTargets(shallow, makeTempDir(), "/unused").map((entry) => entry.name)).toEqual(["self"]);
  });

  it("falls back to the given home directory when discovery is on without --home", () => {
    const home = buildHome();
    const names = buildTargets(resolveConfig(["--discover-home"], {}), makeTempDir(), home).map((entry) => entry.name);
    expect(names).toEqual(["self", "home-1-beta", "home-2-edge", "home-3-alpha", "home-4-tiny"]);
  });

  it("only discovers large repositories under the heavy profile", () => {
    const config = resolveConfig(["--profile", "heavy", "--home", buildHome()], {});
    expect(buildTargets(config, makeTempDir(), "/unused").map((entry) => entry.name)).toEqual(["self"]);
  });

  it("throws when the matrix file is unreadable", () => {
    const config = resolveConfig(["--matrix", path.join(makeTempDir(), "absent.json")], {});
    expect(() => buildTargets(config, makeTempDir(), "/unused")).toThrow(/ENOENT/);
  });
});
