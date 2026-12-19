import { afterEach, describe, expect, it } from "vitest";
import { analyzeProject } from "../../tests/helpers/analyze-project.js";
import { createTempRepo, removeTempRepos, type TempRepo } from "../../tests/helpers/temp-repo.js";
import { computeWorkspaces, formatWorkspacesText } from "./index.js";

const MONOREPO = {
  "package.json": JSON.stringify({ name: "mono", private: true }),
  "index.ts": "export const root = 1;\n",
  "packages/app/package.json": JSON.stringify({ name: "@mono/app" }),
  "packages/app/src/main.ts": 'import { lib } from "../../lib/src/lib.js";\nexport const main = lib;\n',
  "packages/lib/package.json": JSON.stringify({ name: "@mono/lib" }),
  "packages/lib/src/lib.ts": 'import { main } from "../../app/src/main.js";\nexport const lib = 1;\nexport const back = main;\n',
  "packages/broken/package.json": "{ not json",
  "packages/broken/src/b.ts": "export const b = 1;\n",
  "packages/unnamed/package.json": JSON.stringify({ version: "1.0.0" }),
  "packages/unnamed/src/u.ts": "export const u = 1;\n",
  "node_modules/dep/package.json": JSON.stringify({ name: "dep" }),
  "dist/package.json": JSON.stringify({ name: "built" }),
};

function monorepo(): TempRepo {
  return createTempRepo(MONOREPO);
}

afterEach(() => {
  removeTempRepos();
});

describe("computeWorkspaces", () => {
  it("lists every workspace by package.json, skipping node_modules and dist, with name fallbacks", () => {
    const repo = monorepo();

    const result = computeWorkspaces(analyzeProject(repo.dir), repo.dir, { base: "HEAD" });

    expect(result.workspaces.map((item) => [item.name, item.path])).toEqual([
      ["mono", "."],
      ["@mono/app", "packages/app"],
      ["broken", "packages/broken"],
      ["@mono/lib", "packages/lib"],
      ["unnamed", "packages/unnamed"],
    ]);
    expect(result.base).toBe("HEAD");
    expect(result.changedOnly).toBe(false);
  });

  it("counts the files that belong to each workspace", () => {
    const repo = monorepo();

    const result = computeWorkspaces(analyzeProject(repo.dir), repo.dir, { base: "HEAD" });

    const filesByName = Object.fromEntries(result.workspaces.map((item) => [item.name, item.files]));
    expect(filesByName["@mono/app"]).toBe(1);
    expect(filesByName["@mono/lib"]).toBe(1);
    expect(filesByName.broken).toBe(1);
    expect(filesByName.mono).toBe(5);
    expect(result.workspaces.find((item) => item.name === "@mono/app")?.evidence).toEqual(["files=1", "changed=false", "cycles=1"]);
  });

  it("detects the circular dependency between packages", () => {
    const repo = monorepo();

    const result = computeWorkspaces(analyzeProject(repo.dir), repo.dir, { base: "HEAD" });

    expect(result.crossPackageCycles).toHaveLength(1);
    expect([...new Set(result.crossPackageCycles[0])].sort()).toEqual(["packages/app/src/main.ts", "packages/lib/src/lib.ts"]);
    const app = result.workspaces.find((item) => item.name === "@mono/app");
    expect(app?.cycles).toEqual(result.crossPackageCycles);
    expect(result.workspaces.find((item) => item.name === "broken")?.cycles).toEqual([]);
    expect(result.summary).toBe("5 workspace(s); 0 changed since HEAD; 1 cross-package cycle(s).");
  });

  it("marks only the workspaces touched since the base commit as changed", () => {
    const repo = monorepo();
    repo.write("packages/app/src/main.ts", 'import { lib } from "../../lib/src/lib.js";\nexport const main = lib + 1;\n');
    repo.commit("touch app");
    const graph = analyzeProject(repo.dir);

    const all = computeWorkspaces(graph, repo.dir, { base: "HEAD~1" });
    expect(all.workspaces.filter((item) => item.changed).map((item) => item.name)).toEqual(["@mono/app"]);
    expect(all.summary).toContain("1 changed since HEAD~1");

    const changedOnly = computeWorkspaces(graph, repo.dir, { base: "HEAD~1", changedOnly: true });
    expect(changedOnly.changedOnly).toBe(true);
    expect(changedOnly.workspaces.map((item) => item.name)).toEqual(["@mono/app"]);
    expect(changedOnly.summary).toBe("1 workspace(s); 1 changed since HEAD~1; 1 cross-package cycle(s).");
  });

  it("marks the root workspace changed only for root-level files", () => {
    const repo = monorepo();
    repo.write("index.ts", "export const root = 2;\n");
    repo.commit("touch root");

    const result = computeWorkspaces(analyzeProject(repo.dir), repo.dir, { base: "HEAD~1", changedOnly: true });

    expect(result.workspaces.map((item) => item.name)).toEqual(["mono"]);
  });

  it("reports nothing as changed when the base ref cannot be resolved or git is absent", () => {
    const repo = monorepo();
    const graph = analyzeProject(repo.dir);

    expect(computeWorkspaces(graph, repo.dir, { base: "no-such-ref" }).workspaces.every((item) => !item.changed)).toBe(true);
    expect(computeWorkspaces(graph, repo.dir).base).toBe("origin/main");

    const plain = createTempRepo(MONOREPO, { git: false });
    expect(computeWorkspaces(analyzeProject(plain.dir), plain.dir, { base: "HEAD" }).workspaces.every((item) => !item.changed)).toBe(true);
  });

  it("renders a one-line summary per workspace", () => {
    const repo = monorepo();
    const text = formatWorkspacesText(computeWorkspaces(analyzeProject(repo.dir), repo.dir, { base: "HEAD" }));

    expect(text.split("\n").slice(0, 4)).toEqual([
      "Workspaces",
      "5 workspace(s); 0 changed since HEAD; 1 cross-package cycle(s).",
      "",
      "mono .: 5 file(s), changed=false, cycles=1",
    ]);
    expect(text).toContain("@mono/app packages/app: 1 file(s), changed=false, cycles=1");
  });
});
