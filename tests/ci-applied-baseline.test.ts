import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { analyzeGraph } from "../src/analyzer/index.js";
import { formatCiResult, resolveCiInputs, runCi } from "../src/ci/index.js";
import { buildGraph } from "../src/graph/index.js";
import { parseCodebase } from "../src/parser/index.js";
import { runCheck } from "../src/rules/check.js";
import type { CodebaseGraph, OutputFormat } from "../src/types/index.js";
import { cleanupGateProjects, makeUnusedDependencyProject, writeConfig, writeRaw, UNUSED_DEPENDENCY_RULES } from "./helpers/gate-project.js";

/**
 * `runCi` carries the baseline it applied, in memory, for in-process callers such as the finding
 * history recorder. The ids never reach a public output: only the source and counts do.
 */
const FORMATS: readonly OutputFormat[] = [
  "text",
  "json",
  "sarif",
  "markdown",
  "annotations",
  "pr-comment-github",
  "pr-comment-gitlab",
  "badge",
  "codeclimate",
  "compact",
];

const STALE_IDS = ["stale-id-alpha", "stale-id-beta"];

let dir = "";
let graph: CodebaseGraph;
let fingerprint = "";

beforeAll(() => {
  dir = makeUnusedDependencyProject();
  const parsed = parseCodebase(dir);
  graph = analyzeGraph(buildGraph(parsed), parsed);
  const first = runCi(graph, dir, { newOnly: false });
  fingerprint = first.check.findings[0]?.fingerprint ?? "";
  expect(fingerprint).not.toBe("");
  writeRaw(dir, "baseline.json", JSON.stringify({ fingerprints: [fingerprint, ...STALE_IDS, fingerprint] }));
});

afterAll(() => {
  cleanupGateProjects();
});

describe("runCi hands in-process callers the baseline it applied", () => {
  it("returns the de-duplicated ids with their source and the file that was read", () => {
    const result = runCi(graph, dir, { newOnly: false, baseline: "baseline.json" });

    expect(result.appliedBaseline).toBeDefined();
    expect([...(result.appliedBaseline?.fingerprints ?? [])].sort()).toEqual([fingerprint, ...STALE_IDS].sort());
    expect(result.appliedBaseline).toMatchObject({ path: "baseline.json", source: "flag", file: path.join(dir, "baseline.json") });
    expect(result.baseline).toEqual({ path: "baseline.json", source: "flag", ignoredFindings: 1 });
  });

  it("names the config as the source when the baseline comes from the config", () => {
    writeConfig(dir, "from-config.json", { rules: UNUSED_DEPENDENCY_RULES, ci: { failOn: "warn" }, baseline: "baseline.json" });

    const result = runCi(graph, dir, { newOnly: false, configPath: path.join(dir, "from-config.json") });

    expect(result.appliedBaseline?.source).toBe("config:baseline");
    expect(result.appliedBaseline?.fingerprints.size).toBe(1 + STALE_IDS.length);
  });

  it("returns no applied baseline when none was used", () => {
    const result = runCi(graph, dir, { newOnly: false });

    expect(result.appliedBaseline).toBeUndefined();
    expect(result.baseline).toEqual({ ignoredFindings: 0 });
  });

  it.each(FORMATS)("keeps every baseline id out of the %s output", (format) => {
    const result = runCi(graph, dir, { newOnly: false, baseline: "baseline.json" });

    const rendered = formatCiResult(result, format);

    for (const id of [fingerprint, ...STALE_IDS]) expect(rendered).not.toContain(id);
  });

  it("publishes only the source, the path and the count in the JSON result", () => {
    const result = runCi(graph, dir, { newOnly: false, baseline: "baseline.json" });

    const published = z.object({ baseline: z.record(z.string(), z.unknown()) }).passthrough().parse(JSON.parse(formatCiResult(result, "json")));

    expect(published).not.toHaveProperty("appliedBaseline");
    expect(published.baseline).toEqual({ path: "baseline.json", source: "flag", ignoredFindings: 1 });
    expect(Object.keys(published.baseline).sort()).toEqual(["ignoredFindings", "path", "source"]);
  });
});

describe("validated inputs are used instead of being read again", () => {
  it("runs from resolved inputs after the config and the baseline file are gone", () => {
    const scratch = makeUnusedDependencyProject({ baseline: "baseline.json" });
    writeRaw(scratch, "baseline.json", JSON.stringify({ fingerprints: [fingerprint, ...STALE_IDS] }));
    const inputs = resolveCiInputs(scratch, {});
    expect(inputs.baseline?.source).toBe("config:baseline");
    fs.rmSync(path.join(scratch, "baseline.json"));
    fs.rmSync(path.join(scratch, "codebase-intelligence.json"));

    const result = runCi(graph, scratch, { newOnly: false }, inputs);

    expect(result.appliedBaseline?.fingerprints).toBe(inputs.baseline?.fingerprints);
    expect(result.baseline).toMatchObject({ path: "baseline.json", source: "config:baseline", ignoredFindings: 1 });
    expect(result.check.findings).toHaveLength(0);
  });

  it("still lets an explicit option win over the resolved config", () => {
    const inputs = resolveCiInputs(dir, {});

    const strict = runCi(graph, dir, { newOnly: false }, inputs);
    const relaxed = runCi(graph, dir, { newOnly: false, failOn: "never" }, inputs);

    expect(strict.check.verdict).toBe("fail");
    expect(relaxed.check.verdict).toBe("warn");
  });

  it("makes runCheck use a loaded config and still apply the overrides", () => {
    const inputs = resolveCiInputs(dir, {});
    const scratch = makeUnusedDependencyProject();
    fs.rmSync(path.join(scratch, "codebase-intelligence.json"));

    expect(runCheck(graph, scratch, { loaded: inputs.loaded }).verdict).toBe("fail");
    expect(runCheck(graph, scratch, { loaded: inputs.loaded, failOn: "never" }).verdict).toBe("warn");
  });

  it("throws on an unusable baseline when the inputs are resolved, before any graph exists", () => {
    writeRaw(dir, "broken-baseline.json", JSON.stringify({ fingerprints: [fingerprint, 7] }));

    expect(() => resolveCiInputs(dir, { baseline: "broken-baseline.json" })).toThrow(/invalid entry at fingerprints\[1\]/);
    expect(() => resolveCiInputs(dir, { baseline: "absent.json" })).toThrow(/baseline file not found/);
  });
});
