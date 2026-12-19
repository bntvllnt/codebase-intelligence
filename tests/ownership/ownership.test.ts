import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { computeOwnership, formatOwnershipText } from "../../src/ownership/index.js";
import {
  blameAuthors,
  codeownerFor,
  packageNameFor,
  parseCodeowners,
} from "../../src/ownership/sources.js";
import { analyzeProject } from "../helpers/analyze-project.js";
import { cleanupTempDirs, commitAll, createProject, git, initGitRepo, makeTempDir, writeFiles } from "../helpers/check-project.js";

afterEach(cleanupTempDirs);

const CODEOWNERS = [
  "# who owns what",
  "",
  "* @org/everyone",
  "/src/api/ @org/api @alice",
  "src/core/ @org/core",
  "lonely-pattern",
  "",
].join("\n");

const FILES: Record<string, string> = {
  "package.json": JSON.stringify({ name: "root-pkg" }),
  CODEOWNERS,
  "src/api/handler.ts": [
    'import { run } from "../core/engine.js";',
    'import { tested } from "../util/tested.js";',
    "export function handle(): number {",
    "  return run() + tested();",
    "}",
    "",
  ].join("\n"),
  "src/core/engine.ts": "export function run(): number {\n  return 1;\n}\n",
  "src/util/tested.ts": "export function tested(): number {\n  return 2;\n}\n",
  "src/util/tested.test.ts": 'import { tested } from "./tested.js";\nexport const check = tested();\n',
  "packages/lib/package.json": JSON.stringify({ name: "@scope/lib" }),
  "packages/lib/src/lib.ts": "export const lib = 1;\n",
  "packages/bad/package.json": "{not json",
  "packages/bad/index.ts": "export const bad = 1;\n",
  "packages/noname/package.json": "{}",
  "packages/noname/index.ts": "export const noname = 1;\n",
  "packages/num/package.json": JSON.stringify({ name: 5 }),
  "packages/num/index.ts": "export const num = 1;\n",
};

/** The project above as a git repo: Alice commits everything, then Bob and Carol touch the handler. */
function gitProject(): string {
  const dir = createProject(FILES);
  initGitRepo(dir, "Alice");
  commitAll(dir, "init");
  const handler = path.join(dir, "src/api/handler.ts");
  for (const author of ["Bob", "Carol"]) {
    git(dir, "config", "user.name", author);
    fs.appendFileSync(handler, `export const by${author} = 1;\n`);
    commitAll(dir, `touch ${author}`);
  }
  return dir;
}

describe("parseCodeowners", () => {
  it("reads the root file, skipping comments, blank lines and ownerless patterns", () => {
    const dir = createProject({ CODEOWNERS });
    expect(parseCodeowners(dir)).toEqual([
      { pattern: "*", owners: ["@org/everyone"] },
      { pattern: "src/api/", owners: ["@org/api", "@alice"] },
      { pattern: "src/core/", owners: ["@org/core"] },
    ]);
  });

  it.each([".github/CODEOWNERS", "docs/CODEOWNERS"])("falls back to %s", (location) => {
    const dir = createProject({ [location]: "src/ @team\n" });
    expect(parseCodeowners(dir)).toEqual([{ pattern: "src/", owners: ["@team"] }]);
  });

  it("prefers the root file over .github and docs", () => {
    const dir = createProject({
      CODEOWNERS: "a/ @root\n",
      ".github/CODEOWNERS": "a/ @github\n",
      "docs/CODEOWNERS": "a/ @docs\n",
    });
    expect(parseCodeowners(dir)).toEqual([{ pattern: "a/", owners: ["@root"] }]);
  });

  it("handles CRLF line endings and extra whitespace", () => {
    const dir = createProject({ CODEOWNERS: "  /src/   @a   @b  \r\n\r\n/lib/ @c\r\n" });
    expect(parseCodeowners(dir)).toEqual([
      { pattern: "src/", owners: ["@a", "@b"] },
      { pattern: "lib/", owners: ["@c"] },
    ]);
  });

  it("returns nothing when there is no CODEOWNERS file", () => {
    expect(parseCodeowners(createProject({ "src/a.ts": "export const a = 1;\n" }))).toEqual([]);
  });
});

describe("codeownerFor", () => {
  const entries = [
    { pattern: "*", owners: ["@everyone"] },
    { pattern: "src/api/", owners: ["@api", "@alice"] },
    { pattern: "src/api/special.ts", owners: ["@special"] },
    { pattern: "docs/*.md", owners: ["@docs"] },
  ];

  it("lets the last matching entry win", () => {
    expect(codeownerFor("README.md", entries)).toBe("@everyone");
    expect(codeownerFor("src/api/handler.ts", entries)).toBe("@api,@alice");
    expect(codeownerFor("src/api/special.ts", entries)).toBe("@special");
    expect(codeownerFor("docs/guide.md", entries)).toBe("@docs");
  });

  it("reports unowned when nothing matches", () => {
    expect(codeownerFor("src/api/handler.ts", [{ pattern: "lib/", owners: ["@lib"] }])).toBe("unowned");
    expect(codeownerFor("src/api/handler.ts", [])).toBe("unowned");
  });
});

describe("packageNameFor", () => {
  it("uses the nearest package.json at or above the file", () => {
    const dir = createProject(FILES);
    expect(packageNameFor(dir, "src/api/handler.ts")).toBe("root-pkg");
    expect(packageNameFor(dir, "packages/lib/src/lib.ts")).toBe("@scope/lib");
  });

  it("uses the package folder when the manifest has no usable name", () => {
    const dir = createProject(FILES);
    expect(packageNameFor(dir, "packages/bad/index.ts")).toBe("packages/bad");
    expect(packageNameFor(dir, "packages/noname/index.ts")).toBe("packages/noname");
    expect(packageNameFor(dir, "packages/num/index.ts")).toBe("packages/num");
  });

  it("uses '.' for a nameless manifest at the root and when no manifest exists", () => {
    expect(packageNameFor(createProject({ "package.json": "{}", "src/a.ts": "export const a = 1;\n" }), "src/a.ts")).toBe(".");
    expect(packageNameFor(createProject({ "src/a.ts": "export const a = 1;\n" }), "src/a.ts")).toBe(".");
  });

  it("never looks above the project root", () => {
    const parent = makeTempDir("ci-parent");
    writeFiles(parent, { "package.json": JSON.stringify({ name: "outer" }), "inner/src/a.ts": "export const a = 1;\n" });
    expect(packageNameFor(path.join(parent, "inner"), "src/a.ts")).toBe(".");
  });
});

describe("blameAuthors", () => {
  it("lists every distinct commit author of a file", () => {
    const dir = gitProject();
    expect([...blameAuthors(dir, "src/api/handler.ts")].sort()).toEqual(["Alice", "Bob", "Carol"]);
    expect([...blameAuthors(dir, "src/core/engine.ts")]).toEqual(["Alice"]);
  });

  it("is empty for untracked files and outside a git repository", () => {
    const dir = gitProject();
    fs.writeFileSync(path.join(dir, "untracked.ts"), "export const u = 1;\n");
    expect(blameAuthors(dir, "untracked.ts").size).toBe(0);
    expect(blameAuthors(createProject({ "a.ts": "export const a = 1;\n" }), "a.ts").size).toBe(0);
  });
});

describe("computeOwnership", () => {
  it("joins CODEOWNERS, packages and git authors per file and skips test files", () => {
    const dir = gitProject();
    const result = computeOwnership(analyzeProject(dir), dir);
    const byFile = new Map(result.files.map((file) => [file.file, file]));

    expect(byFile.has("src/util/tested.test.ts")).toBe(false);
    expect(byFile.get("src/api/handler.ts")).toMatchObject({
      owner: "@org/api,@alice",
      package: "root-pkg",
      directory: "src/api",
      busFactor: 3,
      hasTests: false,
    });
    expect(byFile.get("src/api/handler.ts")?.evidence).toEqual(
      expect.arrayContaining(["owner=@org/api,@alice", "authors=3", "package=root-pkg"]),
    );
    expect(byFile.get("src/core/engine.ts")).toMatchObject({ owner: "@org/core", busFactor: 1 });
    expect(byFile.get("packages/lib/src/lib.ts")).toMatchObject({ owner: "@org/everyone", package: "@scope/lib" });
  });

  it("flags a file with dependents and no tests as a coverage gap, and a tested file as covered", () => {
    const dir = gitProject();
    const byFile = new Map(computeOwnership(analyzeProject(dir), dir).files.map((file) => [file.file, file]));

    expect(byFile.get("src/core/engine.ts")).toMatchObject({ hasTests: false, coverageGap: true });
    expect(byFile.get("src/util/tested.ts")).toMatchObject({ hasTests: true, coverageGap: false });
    expect(byFile.get("src/core/engine.ts")?.riskScore).toBeGreaterThan(byFile.get("src/util/tested.ts")?.riskScore ?? Infinity);
  });

  it("sorts files by risk, then by path", () => {
    const dir = gitProject();
    const files = computeOwnership(analyzeProject(dir), dir).files;
    for (let index = 1; index < files.length; index += 1) {
      const [previous, current] = [files[index - 1], files[index]];
      expect(
        previous.riskScore > current.riskScore
        || (previous.riskScore === current.riskScore && previous.file.localeCompare(current.file) < 0),
      ).toBe(true);
    }
  });

  it("groups by owner by default", () => {
    const dir = gitProject();
    const result = computeOwnership(analyzeProject(dir), dir);

    expect(result.groupBy).toBe("owner");
    expect(result.groups.map((group) => group.key)).toEqual(
      expect.arrayContaining(["@org/api,@alice", "@org/core", "@org/everyone"]),
    );
    const everyone = result.groups.find((group) => group.key === "@org/everyone");
    expect(everyone?.files).toBeGreaterThanOrEqual(4);
    expect(everyone?.owners).toEqual(["@org/everyone"]);
    expect(everyone?.evidence).toEqual(
      expect.arrayContaining([`files=${String(everyone?.files)}`, "owners=@org/everyone"]),
    );
    expect(result.summary).toBe(`${result.groups.length} owner group(s); top risk ${result.groups[0].key}.`);
  });

  it("groups by package", () => {
    const dir = gitProject();
    const result = computeOwnership(analyzeProject(dir), dir, { groupBy: "package" });

    expect(result.groupBy).toBe("package");
    expect(result.groups.map((group) => group.key).sort()).toEqual([
      "@scope/lib",
      "packages/bad",
      "packages/noname",
      "packages/num",
      "root-pkg",
    ]);
  });

  it("groups by directory", () => {
    const dir = gitProject();
    const result = computeOwnership(analyzeProject(dir), dir, { groupBy: "directory" });

    expect(result.groups.map((group) => group.key)).toEqual(
      expect.arrayContaining(["src/api", "src/core", "src/util", "packages/lib/src", "packages/bad"]),
    );
  });

  it("orders groups by total risk and caps hotspots at ten", () => {
    const dir = createProject(
      Object.fromEntries(Array.from({ length: 12 }, (_, index) => [`d${String(index).padStart(2, "0")}/f.ts`, "export const f = 1;\n"])),
    );
    const result = computeOwnership(analyzeProject(dir), dir, { groupBy: "directory" });

    expect(result.groups).toHaveLength(12);
    expect(result.hotspots).toHaveLength(10);
    expect(result.hotspots).toEqual(result.groups.slice(0, 10));
    expect(result.groups.map((group) => group.key)).toEqual([...result.groups.map((group) => group.key)].sort());
  });

  it("drops files below the effort threshold before grouping", () => {
    const dir = gitProject();
    const graph = analyzeProject(dir);
    const all = computeOwnership(graph, dir);
    const risky = computeOwnership(graph, dir, { effort: all.files[0].riskScore });
    const none = computeOwnership(graph, dir, { effort: all.files[0].riskScore + 1000 });

    expect(risky.groups.reduce((sum, group) => sum + group.files, 0)).toBeLessThan(
      all.groups.reduce((sum, group) => sum + group.files, 0),
    );
    expect(risky.files).toHaveLength(all.files.length);
    expect(none.groups).toEqual([]);
    expect(none.summary).toBe("0 owner group(s); top risk none.");
  });

  it("marks files as unowned without a CODEOWNERS file", () => {
    const withoutOwners = Object.fromEntries(Object.entries(FILES).filter(([name]) => name !== "CODEOWNERS"));
    const dir = createProject(withoutOwners);
    const result = computeOwnership(analyzeProject(dir), dir);

    expect(result.files.every((file) => file.owner === "unowned")).toBe(true);
    expect(result.groups).toHaveLength(1);
    expect(result.groups[0]).toMatchObject({ key: "unowned", owners: ["unowned"] });
  });
});

describe("formatOwnershipText", () => {
  it("prints the heading, the summary and one line per hotspot", () => {
    const dir = gitProject();
    const result = computeOwnership(analyzeProject(dir), dir, { groupBy: "package" });
    const lines = formatOwnershipText(result).split("\n");

    expect(lines[0]).toBe("Ownership grouped by package");
    expect(lines[1]).toBe(result.summary);
    expect(lines[2]).toBe("");
    expect(lines).toHaveLength(3 + result.hotspots.length);
    const [top] = result.hotspots;
    expect(lines[3]).toBe(
      `${top.key}: ${String(top.files)} file(s), risk ${top.riskScore.toFixed(2)}, bus factor ${String(top.busFactor)}, coverage gaps ${String(top.coverageGaps)}`,
    );
  });
});
