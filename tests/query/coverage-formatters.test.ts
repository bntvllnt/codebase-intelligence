import { afterEach, describe, expect, it } from "vitest";
import { operations } from "../../src/operations/index.js";
import { signatureSuffix } from "../../src/operations/format-text.js";
import { removeTempRepos } from "../helpers/temp-repo.js";
import {
  bridgeProject,
  bypassRoutesProject,
  emptyGraph,
  longRoutesProject,
  packageProject,
  projectGraph,
  renderGraph,
  renderOn,
  repeatedRoutesProject,
  tinyProject,
} from "./coverage-projects.js";

afterEach(removeTempRepos);

/**
 * Each formatter is a pure function of one operation result. A branch the analysis never produces from a small
 * project is reached by rendering a real result with exactly one field changed, never an invented result.
 */

describe("signature suffix", () => {
  it("is empty without a signature and dash-separated with one", () => {
    expect(signatureSuffix(undefined)).toBe("");
    expect(signatureSuffix("")).toBe("");
    expect(signatureSuffix("(a: number): void")).toBe(" — (a: number): void");
  });

  it("follows each export of a file with its signature", () => {
    const { text } = renderOn(
      { "src/main.ts": "export function ping(): void {}\n" },
      operations.fileContext,
      { filePath: "src/main.ts" },
    );

    expect(text).toMatch(/\n {2}function\s+ping \(1 LOC\) — ping\(\): void\n/);
  });
});

describe("file context text", () => {
  it("marks a bridge file", () => {
    const { text } = renderOn(bridgeProject(), operations.fileContext, { filePath: "mid/hub.ts" });

    expect(text).toContain("Bridge:      yes");
  });

  it("names the test file of a tested file and lists its dead exports", () => {
    const { text } = renderOn(packageProject(), operations.fileContext, { filePath: "big/engine.ts" });

    expect(text).toContain("Has tests:   yes (big/engine.test.ts)");
    expect(text).toContain("  Dead exports: v0, v2, v3");
  });

  it("tags the dependents that import only types", () => {
    const { text } = renderOn(bypassRoutesProject(), operations.fileContext, { filePath: "src/types.ts" });

    expect(text).toContain("Dependents (5)");
    expect(text).toContain("  src/normalize.ts → {UserDraft} [type]");
  });
});

describe("dependents text", () => {
  it("prints only the risk summary for a file nothing imports", () => {
    const { text } = renderOn(tinyProject(), operations.dependents, { filePath: "src/a.ts" });

    expect(text).toContain("Risk level: LOW");
    expect(text).toContain("Total affected: 0");
    expect(text).not.toContain("Direct dependents");
    expect(text).not.toContain("Transitive dependents");
  });
});

describe("search text", () => {
  it("offers the index terms a failed query resembles", () => {
    const { text } = renderOn(bypassRoutesProject(), operations.search, { query: "normaliz" });

    expect(text).toBe('No results for "normaliz"\n\nDid you mean: normalize?');
  });

  it("offers nothing when no index term resembles the query", () => {
    const { text } = renderOn(bypassRoutesProject(), operations.search, { query: "zzzz" });

    expect(text).toBe('No results for "zzzz"');
  });
});

describe("symbol context text", () => {
  const files = {
    "src/main.ts": "export default function main(a: number): void {}\nexport function ping(): void {}\n",
  };

  it("says whether the symbol is the default export", () => {
    const fallback = renderOn(files, operations.symbolContext, { name: "default" }).text;

    expect(fallback).toContain("Default:    yes");
    expect(fallback).toContain("Signature:  default(a: number): void");
    expect(renderOn(files, operations.symbolContext, { name: "ping" }).text).toContain("Default:    no");
  });

  it("prints none for the types a function neither consumes nor produces", () => {
    const { text } = renderOn(files, operations.symbolContext, { name: "ping" });

    expect(text).toContain("Signature:  ping(): void\nConsumes:   none\nProduces:   none\n");
  });

  it("leaves out the signature block for a symbol without type facts", () => {
    const run = renderOn(files, operations.symbolContext, { name: "ping" });

    if ("error" in run.data) throw new Error(run.data.error);
    const untyped = { ...run.data, typeFacts: undefined };

    expect(run.text).toContain("Signature:");
    expect(run.format(untyped)).not.toContain("Signature:");
    expect(run.format(untyped)).toContain("Fan-in:");
  });
});

describe("dead exports text", () => {
  it("explains why a package entry point is listed", () => {
    const { text } = renderOn(packageProject(), operations.deadExports, { limit: 50 });

    expect(text).toMatch(/index\.ts \(2\/2 unused, \w+ confidence\):\n {2}public API: /);
  });
});

describe("opportunities text", () => {
  it("falls back to a manual review when an opportunity suggests no command", () => {
    const run = renderOn(tinyProject(), operations.opportunities, {});
    const bare = {
      ...run.data,
      opportunities: run.data.opportunities.map((entry) => ({ ...entry, suggestedCommands: [] })),
    };

    expect(run.data.opportunities.length).toBeGreaterThan(0);
    expect(run.text).not.toContain("Review target manually");
    expect(run.format(bare)).toContain("  Next:       Review target manually");
  });
});

describe("duplication text", () => {
  const input = { minTokens: 5 };

  function familyId(files: Record<string, string>, minTokens: number): string {
    const id = renderOn(files, operations.duplication, { minTokens }).data.families.at(0)?.id;
    if (id === undefined) throw new Error("expected a duplicate family");
    return id;
  }

  it("prints each member of a traced family and how similar every pair is", () => {
    const id = familyId(repeatedRoutesProject(), input.minTokens);

    const run = renderOn(repeatedRoutesProject(), operations.duplication, { ...input, trace: id });

    expect(run.text).toContain(`Trace: ${id}`);
    expect(run.text).toContain("  src/admin.ts::createUserFromAdmin\n    Block ");
    expect(run.text).toContain("  Pairwise:\n    src/admin.ts::createUserFromAdmin ↔ src/rest.ts::createUserFromRest: 1");
    expect(run.text).not.toContain("    ...");
  });

  it("prints no pairwise block when the trace compares nothing", () => {
    const id = familyId(repeatedRoutesProject(), input.minTokens);
    const run = renderOn(repeatedRoutesProject(), operations.duplication, { ...input, trace: id });
    if (run.data.trace === undefined) throw new Error("expected a trace");

    const unpaired = { ...run.data, trace: { ...run.data.trace, pairwise: [] } };

    expect(run.format(unpaired)).toContain(`Trace: ${id}`);
    expect(run.format(unpaired)).not.toContain("Pairwise:");
  });

  it("marks a traced member whose tokens were cut off", () => {
    const id = familyId(longRoutesProject(), 30);

    const run = renderOn(longRoutesProject(), operations.duplication, { minTokens: 30, trace: id });

    expect(run.data.trace?.members.every((member) => member.truncated)).toBe(true);
    expect(run.text).toContain("    ...");
  });

  it("says why a requested trace matched no family", () => {
    const run = renderOn(repeatedRoutesProject(), operations.duplication, { ...input, trace: "dup-nope" });
    if (run.data.trace === undefined) throw new Error("expected a trace");
    const unexplained = { ...run.data, trace: { ...run.data.trace, reason: undefined } };

    expect(run.data.families).toEqual([]);
    expect(run.text).toContain("Trace dup-nope: No duplicate family matched");
    expect(run.format(unexplained)).toContain("Trace dup-nope: not found");
  });

  it("says no family exists when a project has no duplicates", () => {
    const { text } = renderOn(tinyProject(), operations.duplication, {});

    expect(text).toContain("No duplicate families found.");
  });
});

describe("content drift text", () => {
  it("prints the focus of a focused report", () => {
    const { text } = renderOn(repeatedRoutesProject(), operations.contentDrift, { focus: "src/rest.ts", minScore: 0 });

    expect(text).toContain("Focus: src/rest.ts");
    expect(text).toContain("  File: src/rest.ts");
  });

  it("prints none for an empty intent or behavior and a manual next step without actions", () => {
    const run = renderOn(repeatedRoutesProject(), operations.contentDrift, { focus: "src/rest.ts", minScore: 0 });
    const bare = {
      ...run.data,
      findings: run.data.findings.map((finding) => ({
        ...finding,
        declaredIntent: { ...finding.declaredIntent, tokens: [] },
        actualBehavior: { ...finding.actualBehavior, tokens: [] },
        actions: [],
      })),
    };

    expect(run.data.findings.length).toBeGreaterThan(0);
    expect(run.text).not.toContain("Intent: none");
    expect(run.format(bare)).toContain("  Intent: none\n  Behavior: none\n");
    expect(run.format(bare)).toContain("  Next: Inspect manually");
  });
});

describe("health text", () => {
  it("prints the warning about a coverage report it could not use", () => {
    const { text } = renderOn(
      { ...tinyProject(), "coverage/coverage-final.json": "{}" },
      operations.health,
      {},
    );

    expect(text).toContain("Coverage warning: coverage/coverage-final.json has no Istanbul statement counts");
  });

  it("prints no next steps for a project without source files", () => {
    const { text } = renderGraph(emptyGraph(), operations.health, {});

    expect(text).toContain("Health Score: 100.00 (pass)");
    expect(text).not.toContain("\nNext\n");
    expect(text).toContain("no source files found");
  });
});

describe("changes text", () => {
  it("prints the git failure as the whole text outside a repository", () => {
    const { text } = renderOn(tinyProject(), operations.changes, {});

    expect(text).toBe("Git not available or not in a git repository");
  });

  it("says nothing changed in a clean repository", () => {
    const { text } = renderOn(tinyProject(), operations.changes, {}, {});

    expect(text).toContain("No changes detected.");
    expect(text).not.toContain("Changed files");
  });

  it("lists a changed file that holds no known symbols without affected files or risk metrics", () => {
    const { graph, repo } = projectGraph({ ...tinyProject(), "README.md": "first\n" }, {});
    repo.write("README.md", "second\n");

    const { text } = renderGraph(graph, operations.changes, {}, { rootDir: repo.dir });

    expect(text).toContain("Changed files (1):\n  README.md");
    expect(text).not.toContain("Changed symbols:");
    expect(text).not.toContain("Affected files");
    expect(text).not.toContain("Risk Metrics");
  });
});

describe("codebase map text", () => {
  it("names the overview and prints no ranked lists for a project without files", () => {
    const { text } = renderGraph(emptyGraph(), operations.codebaseMap, {});

    expect(text).toContain("Focus: overview");
    expect(text).not.toContain("\nFiles\n");
    expect(text).not.toContain("\nSymbols\n");
    expect(text).not.toContain("\nTests\n");
  });

  it("prints no next commands when the context pack has none", () => {
    const run = renderOn(tinyProject(), operations.codebaseMap, {});
    const withoutNext = { ...run.data, contextPack: { ...run.data.contextPack, nextCommands: [] } };

    expect(run.text).toContain("\nNext\n");
    expect(run.format(withoutNext)).not.toContain("\nNext\n");
  });
});
