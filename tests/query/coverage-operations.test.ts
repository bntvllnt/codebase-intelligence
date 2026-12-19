import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { operations } from "../../src/operations/index.js";
import { parseOperationInput, runOperation } from "../../src/operations/run.js";
import type { Operation, OperationContext } from "../../src/operations/types.js";
import { removeTempRepos } from "../helpers/temp-repo.js";
import {
  bridgeProject,
  bypassRoutesProject,
  packageProject,
  projectGraph,
  renderOn,
  repeatedRoutesProject,
  silentProject,
  tinyProject,
} from "./coverage-projects.js";

afterEach(removeTempRepos);

function throwValue(value: unknown): never {
  throw value;
}

function customOperation<TResult>(run: () => TResult): Operation<object, TResult> {
  return {
    name: "overview",
    cliCommand: "custom",
    mcpTool: "custom_tool",
    description: "An operation defined by the test",
    inputShape: {},
    inputSchema: z.object({}),
    run,
    formatText: () => "",
  };
}

describe("runOperation outcomes", () => {
  const { graph } = projectGraph(tinyProject());

  it("returns the message of an Error thrown by the operation", () => {
    const { graph: broken, repo } = projectGraph(tinyProject());
    repo.write("codebase-intelligence.json", "{ not json");

    const result = runOperation(operations.boundaries, broken, {}, { rootDir: repo.dir });

    expect(result).toEqual({ ok: false, error: expect.stringContaining("Invalid JSON in config file") });
  });

  it("stringifies a value thrown by the operation that is not an Error", () => {
    const operation = customOperation(() => throwValue("the disk fell off"));

    expect(runOperation(operation, graph, {})).toEqual({ ok: false, error: "the disk fell off" });
  });

  it("treats a result that is not an object as a success", () => {
    expect(runOperation(customOperation(() => "plain text"), graph, {})).toEqual({ ok: true, data: "plain text" });
    expect(runOperation(customOperation(() => [1, 2]), graph, {})).toEqual({ ok: true, data: [1, 2] });
  });

  it("reports a not-found result that names no symbol", () => {
    const data = { notFound: true, levels: [] };

    expect(runOperation(customOperation(() => data), graph, {})).toEqual({ ok: false, error: "Result not found", data });
  });

  it("reports a not-found result that names the symbol", () => {
    const data = { notFound: true, symbol: "ghost" };

    expect(runOperation(customOperation(() => data), graph, {})).toEqual({ ok: false, error: "Symbol not found: ghost", data });
  });

  it("returns an operation-reported error string with its data", () => {
    const data = { error: "nope", detail: 1 };

    expect(runOperation(customOperation(() => data), graph, {})).toEqual({ ok: false, error: "nope", data });
  });
});

describe("parseOperationInput messages", () => {
  it("names the field of an invalid argument", () => {
    expect(parseOperationInput(operations.fileContext, {})).toEqual({ ok: false, error: "filePath: Required" });
  });

  it("reports a root-level problem without a field prefix", () => {
    const parsed = parseOperationInput(operations.overview, "not an object");

    expect(parsed.ok).toBe(false);
    if (parsed.ok) throw new Error("expected a validation failure");
    expect(parsed.error).not.toContain(":");
    expect(parsed.error.length).toBeGreaterThan(0);
  });
});

describe("operations that need a project root", () => {
  it("fall back to the working directory when no root is given", () => {
    const { graph } = projectGraph(tinyProject());

    expect(runOperation(operations.ownership, graph, {}).ok).toBe(true);
    expect(runOperation(operations.workspaces, graph, {}).ok).toBe(true);
  });

  it("check no boundaries when neither a root nor a config file is given", () => {
    const { graph } = projectGraph(tinyProject());

    const result = runOperation(operations.boundaries, graph, {});

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.error);
    expect(result.data.zones).toEqual([]);
    expect(result.data.rules).toEqual([]);
    expect(result.data.verdict).toBe("pass");
  });

  it("load boundaries from an explicit config file when no root is given", () => {
    const { graph, repo } = projectGraph(
      { "ui/view.ts": "export const view = 1;\n", "data/store.ts": "export const store = 2;\n" },
    );
    repo.write(
      "custom.json",
      JSON.stringify({
        boundaries: {
          zones: [
            { name: "ui", patterns: ["ui/**"] },
            { name: "data", patterns: ["data/**"] },
          ],
          rules: [{ from: "ui", allow: ["data"] }],
        },
      }),
    );
    const context: OperationContext = { configPath: path.join(repo.dir, "custom.json") };

    const result = runOperation(operations.boundaries, graph, { list: true }, context);

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.error);
    expect(result.data.zones.map((zone) => zone.name).sort()).toEqual(["data", "ui"]);
  });
});

describe("forces text", () => {
  it("lists bridges, deep modules, seams and locality risks of a bridged project", () => {
    const { text, data } = renderOn(bridgeProject(), operations.forces, {});

    expect(data.bridgeFiles.map((bridge) => bridge.file)).toEqual(["mid/hub.ts"]);
    expect(text).toContain("Bridge Files (1):");
    expect(text).toContain("  mid/hub.ts (betweenness:");
    expect(text).toContain("Deep Modules (1):");
    expect(text).toContain("engine/ (");
    expect(text).toContain("Seam Candidates (1):");
    expect(text).toContain("Locality Risks (1):");
    expect(text).toContain("Tension Files (");
  });

  it("prints no ranked sections for a project with nothing to rank", () => {
    const { text } = renderOn(tinyProject(), operations.forces, {});

    for (const heading of [
      "Tension Files",
      "Bridge Files",
      "Extraction Candidates",
      "Shallow Modules",
      "Deep Modules",
      "Seam Candidates",
      "Locality Risks",
    ]) {
      expect(text).not.toContain(heading);
    }
    expect(text).toContain("Module Cohesion:");
  });
});

describe("module structure text", () => {
  it("lists cross-module dependencies when modules import each other", () => {
    const { text } = renderOn(bridgeProject(), operations.moduleStructure, {});

    expect(text).toContain("Cross-Module Dependencies (");
    expect(text).toContain("ent/ → mid/");
  });

  it("omits the dependency sections for a single module", () => {
    const { text } = renderOn(tinyProject(), operations.moduleStructure, {});

    expect(text).not.toContain("Cross-Module Dependencies");
    expect(text).not.toContain("Circular Dependencies");
  });
});

describe("boundaries text", () => {
  const files = {
    "ui/view.ts": "import { store } from '../data/store.js';\nexport const view = store;\n",
    "data/store.ts": "import { view } from '../ui/view.js';\nimport '../ui/side.js';\nexport const store = 1;\nexport const echo = view;\n",
    "ui/side.ts": "export const side = 1;\n",
    "shared/util.ts": "export const util = 1;\n",
  };
  const config = {
    boundaries: {
      zones: [
        { name: "ui", patterns: ["ui/**"] },
        { name: "data", patterns: ["data/**"] },
        { name: "shared", patterns: ["shared/**"] },
      ],
      rules: [
        { from: "ui", allow: ["data"] },
        { from: "data", forbid: ["ui"] },
        { from: "shared", allow: ["ui"], forbid: ["data"] },
      ],
    },
  };

  it("prints every violation with its rule, symbols and next step when listing zones and rules", () => {
    const { text, data } = renderOn(files, operations.boundaries, { list: true }, { git: false, config });

    expect(data.verdict).toBe("fail");
    expect(text).toContain("Boundaries: FAIL");
    expect(text).toContain("\n  from=ui allow=data\n");
    expect(text).toContain("\n  from=data forbid=ui\n");
    expect(text).toContain("\n  from=shared allow=ui forbid=data\n");
    expect(text).toContain("Violations");
    expect(text).toMatch(/rule=\S+; symbols=view/);
    expect(text).toMatch(/rule=\S+; symbols=\*/);
    expect(text).toContain("    next=");
  });

  it("falls back to a manual step for a violation that carries no suggested action", () => {
    const run = renderOn(files, operations.boundaries, {}, { git: false, config });
    const withoutActions = {
      ...run.data,
      violations: run.data.violations.map((violation) => ({ ...violation, actions: [] })),
    };

    expect(run.data.violations.length).toBeGreaterThan(0);
    expect(run.text).not.toContain("next=Inspect manually");
    expect(run.format(withoutActions)).toContain("    next=Inspect manually");
  });

  it("prints only the verdict summary when a project respects its rules", () => {
    const { text } = renderOn(tinyProject(), operations.boundaries, {});

    expect(text).toContain("No boundary violations.");
    expect(text).not.toContain("Zones\n");
  });
});

describe("highways text", () => {
  it("prints canonical node, bypassed routes and duplicated callees for a cowpath", () => {
    const { text, data } = renderOn(
      bypassRoutesProject(),
      operations.highways,
      { operation: "create", shape: "UserDraft", minRoutes: 3 },
    );

    expect(data.opportunities.map((item) => item.kind)).toEqual(expect.arrayContaining(["bypass", "cowpath"]));
    expect(text).toContain("Operation: create");
    expect(text).toContain("Shape: UserDraft");
    expect(text).toContain("  Canonical: ");
    expect(text).toContain("  Bypass routes: ");
    expect(text).toContain("  Duplicated callees: ");
    expect(text).not.toContain("  Proposal: ");
  });

  it("prints the synthesized proposal and its cycle safety", () => {
    const { text, data } = renderOn(
      repeatedRoutesProject(),
      operations.highways,
      { operation: "create", shape: "UserDraft", minRoutes: 3, propose: true },
    );

    expect(data.opportunities.some((item) => item.proposal !== undefined)).toBe(true);
    expect(text).toContain("  Proposal: createUserDraft in src/create-user-draft.highway.ts");
    expect(text).toContain("  Signature: createUserDraft(input: UserDraft): User");
    expect(text).toContain("  Cycle safety: safe — ");
  });

  it("calls a proposal unsafe when its cycle safety says it is", () => {
    const run = renderOn(
      repeatedRoutesProject(),
      operations.highways,
      { operation: "create", shape: "UserDraft", minRoutes: 3, propose: true },
    );
    const unsafe = {
      ...run.data,
      opportunities: run.data.opportunities.map((item) =>
        item.proposal === undefined
          ? item
          : { ...item, proposal: { ...item.proposal, cycleSafety: { ...item.proposal.cycleSafety, safe: false } } }
      ),
    };

    expect(run.text).toContain("  Cycle safety: safe — ");
    expect(run.format(unsafe)).toContain("  Cycle safety: unsafe — ");
    expect(run.format(unsafe)).not.toContain("  Cycle safety: safe — ");
  });

  it("states whether a requested trace was found", () => {
    const first = renderOn(bypassRoutesProject(), operations.highways, { operation: "create", shape: "UserDraft", minRoutes: 3 });
    const id = first.data.opportunities.at(0)?.id;
    if (id === undefined) throw new Error("expected at least one highway opportunity");

    const found = renderOn(
      bypassRoutesProject(),
      operations.highways,
      { operation: "create", shape: "UserDraft", minRoutes: 3, trace: id },
    );
    const missing = renderOn(
      bypassRoutesProject(),
      operations.highways,
      { operation: "create", shape: "UserDraft", minRoutes: 3, trace: "hwy-bypass-0000000000" },
    );

    expect(found.text).toContain(`Trace: ${id} (found)`);
    expect(missing.text).toContain("Trace: hwy-bypass-0000000000 (not found)");
  });

  it("prints no operation or shape line when none was asked for", () => {
    const { text } = renderOn(tinyProject(), operations.highways, {});

    expect(text).not.toContain("Operation:");
    expect(text).not.toContain("Shape:");
    expect(text).toContain("Routes: 0");
  });
});

describe("groups and clusters text", () => {
  it("prints one row per top-level group", () => {
    const { text } = renderOn(packageProject(), operations.groups, {});

    expect(text).toMatch(/\n\s+1 HUB\s+3\s/);
    expect(text).toMatch(/\n\s+2 CONSUMERS\s+10\s/);
  });

  it("prints the clusters of a project", () => {
    const { text } = renderOn(bridgeProject(), operations.clusters, {});

    expect(text).toMatch(/^Clusters \(\d+ of \d+\)/);
  });
});

describe("silent project", () => {
  it("has no exports, imports, or dependents to print", () => {
    const { text } = renderOn(silentProject(), operations.fileContext, { filePath: "src/quiet.ts" });

    expect(text).not.toContain("Exports (");
    expect(text).not.toContain("Imports (");
    expect(text).not.toContain("Dependents (");
    expect(text).toContain("Bridge:      no");
    expect(text).toContain("Has tests:   no");
    expect(text).not.toContain("Dead exports:");
  });
});
