import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  registerChanges,
  registerDependents,
  registerFile,
  registerHotspots,
  registerImpact,
  registerOverview,
  registerRename,
  registerSearch,
  registerSymbol,
} from "../../src/cli/commands/queries.js";
import {
  registerBoundaries,
  registerDrift,
  registerDuplicates,
  registerHealth,
  registerHighways,
  registerMap,
  registerOpportunities,
} from "../../src/cli/commands/reports.js";
import {
  registerArchitecture,
  registerClusters,
  registerDeadExports,
  registerForces,
  registerGroups,
  registerModules,
  registerOwners,
  registerProcesses,
  registerWorkspaces,
} from "../../src/cli/commands/structure.js";
import { cliRunner, createFixtureRepo, parseJsonObject, type FixtureRepo } from "./harness.js";

/** The graph query commands: every command backed by a registered operation. */
const runCommand = cliRunner([
  registerOverview,
  registerHotspots,
  registerFile,
  registerSearch,
  registerChanges,
  registerDependents,
  registerSymbol,
  registerImpact,
  registerRename,
  registerOpportunities,
  registerDuplicates,
  registerMap,
  registerDrift,
  registerHealth,
  registerBoundaries,
  registerHighways,
  registerModules,
  registerForces,
  registerDeadExports,
  registerGroups,
  registerProcesses,
  registerClusters,
  registerOwners,
  registerArchitecture,
  registerWorkspaces,
]);

interface SuccessCase {
  readonly name: string;
  readonly args: (src: string) => readonly string[];
  readonly title: string;
  readonly jsonKey: string;
}

const SUCCESS_CASES: readonly SuccessCase[] = [
  { name: "overview", args: (src) => ["overview", src], title: "Codebase Overview", jsonKey: "totalFiles" },
  {
    name: "hotspots",
    args: (src) => ["hotspots", src, "--metric", "complexity", "--limit", "3"],
    title: "Hotspots: complexity",
    jsonKey: "hotspots",
  },
  {
    name: "file",
    args: (src) => ["file", src, "auth/auth-service.ts"],
    title: "File: auth/auth-service.ts",
    jsonKey: "exports",
  },
  { name: "search", args: (src) => ["search", src, "auth", "--limit", "3"], title: 'Search: "auth"', jsonKey: "results" },
  {
    name: "dependents",
    args: (src) => ["dependents", src, "utils/logger.ts", "--depth", "3"],
    title: "Dependents: utils/logger.ts",
    jsonKey: "directDependents",
  },
  { name: "modules", args: (src) => ["modules", src], title: "Module Structure", jsonKey: "modules" },
  {
    name: "forces",
    args: (src) => ["forces", src, "--cohesion", "0.5", "--tension", "0.2", "--escape", "0.4"],
    title: "Force Analysis",
    jsonKey: "moduleCohesion",
  },
  {
    name: "dead-exports",
    args: (src) => ["dead-exports", src, "--limit", "5", "--module", "api"],
    title: "Dead Exports",
    jsonKey: "totalDeadExports",
  },
  {
    name: "opportunities",
    args: (src) => ["opportunities", src, "--limit", "5"],
    title: "Opportunities (",
    jsonKey: "opportunities",
  },
  {
    name: "duplicates",
    args: (src) => ["duplicates", src, "--mode", "strict", "--min-tokens", "20", "--skip-local"],
    title: "Duplicate Families: strict",
    jsonKey: "families",
  },
  { name: "groups", args: (src) => ["groups", src], title: "Groups", jsonKey: "groups" },
  { name: "symbol", args: (src) => ["symbol", src, "authenticate"], title: "Symbol: authenticate", jsonKey: "callers" },
  {
    name: "impact",
    args: (src) => ["impact", src, "authenticate"],
    title: "Impact Analysis: authenticate",
    jsonKey: "levels",
  },
  {
    name: "rename",
    args: (src) => ["rename", src, "authenticate", "verifyAuth"],
    title: "Rename: authenticate → verifyAuth (dry run)",
    jsonKey: "references",
  },
  {
    name: "processes",
    args: (src) => ["processes", src, "--limit", "3", "--entry", "main"],
    title: "Processes (",
    jsonKey: "processes",
  },
  {
    name: "map",
    args: (src) => ["map", src, "--focus", "auth/auth-service.ts", "--scope", "auth", "--depth", "2", "--context-budget", "400"],
    title: "Codebase Map",
    jsonKey: "contextPack",
  },
  {
    name: "drift",
    args: (src) => ["drift", src, "--min-score", "10", "--focus", "auth", "--scope", "auth"],
    title: "Content Drift (",
    jsonKey: "findings",
  },
  { name: "health", args: (src) => ["health", src], title: "Health Score:", jsonKey: "components" },
  {
    name: "boundaries",
    args: (src) => ["boundaries", src, "--list", "--preset", "layered"],
    title: "Boundaries:",
    jsonKey: "zones",
  },
  {
    name: "highways",
    args: (src) => ["highways", src, "--propose", "--min-routes", "2", "--operation", "create", "--shape", "User"],
    title: "Highways (",
    jsonKey: "opportunities",
  },
  { name: "clusters", args: (src) => ["clusters", src, "--min-files", "2"], title: "Clusters (", jsonKey: "clusters" },
  {
    name: "owners",
    args: (src) => ["owners", src, "--group-by", "directory", "--effort", "0"],
    title: "Ownership grouped by directory",
    jsonKey: "groups",
  },
  {
    name: "architecture",
    args: (src) => ["architecture", src],
    title: "Architecture Recommendations",
    jsonKey: "recommendations",
  },
  {
    name: "workspaces",
    args: (src) => ["workspaces", src, "--changed", "--base", "HEAD"],
    title: "Workspaces",
    jsonKey: "workspaces",
  },
];

interface FailureCase {
  readonly name: string;
  readonly args: (src: string) => readonly string[];
  readonly exitCode: number;
  readonly stderr: string;
  /** Validation failures must not parse the codebase first. */
  readonly beforeLoad: boolean;
}

const FAILURE_CASES: readonly FailureCase[] = [
  { name: "unknown hotspot metric", args: (s) => ["hotspots", s, "--metric", "bogus"], exitCode: 2, stderr: "Error: metric: Invalid enum value. Expected 'coupling'", beforeLoad: true },
  { name: "non-numeric limit", args: (s) => ["hotspots", s, "--limit", "abc"], exitCode: 2, stderr: "Error: limit: Expected number, received string", beforeLoad: true },
  { name: "negative limit", args: (s) => ["hotspots", s, "--limit", "-3"], exitCode: 2, stderr: "Error: limit: Number must be greater than 0", beforeLoad: true },
  { name: "zero search limit", args: (s) => ["search", s, "auth", "--limit", "0"], exitCode: 2, stderr: "Error: limit: Number must be greater than 0", beforeLoad: true },
  { name: "non-numeric cohesion", args: (s) => ["forces", s, "--cohesion", "abc"], exitCode: 2, stderr: "Error: cohesionThreshold: Expected number, received string", beforeLoad: true },
  { name: "unknown change scope", args: (s) => ["changes", s, "--scope", "weird"], exitCode: 2, stderr: "Error: scope: Invalid enum value. Expected 'staged' | 'unstaged' | 'all', received 'weird'", beforeLoad: true },
  { name: "unknown duplicate mode", args: (s) => ["duplicates", s, "--mode", "nope"], exitCode: 2, stderr: "Error: mode: Invalid enum value. Expected 'strict' | 'mild' | 'weak', received 'nope'", beforeLoad: true },
  { name: "unknown map format", args: (s) => ["map", s, "--format", "bogus"], exitCode: 2, stderr: "Error: format: Invalid enum value. Expected 'json' | 'markdown' | 'dot' | 'graphml', received 'bogus'", beforeLoad: true },
  { name: "unknown owners grouping", args: (s) => ["owners", s, "--group-by", "nope"], exitCode: 2, stderr: "Error: groupBy: Invalid enum value. Expected 'owner' | 'package' | 'directory', received 'nope'", beforeLoad: true },
  { name: "non-numeric min score", args: (s) => ["health", s, "--min-score", "abc"], exitCode: 2, stderr: "Error: minScore: Expected number, received string", beforeLoad: true },
  { name: "unknown boundaries preset", args: (s) => ["boundaries", s, "--preset", "nope"], exitCode: 2, stderr: "Error: preset: Invalid enum value. Expected 'bulletproof' | 'layered' | 'hexagonal' | 'feature-sliced', received 'nope'", beforeLoad: true },
  { name: "file missing from the graph", args: (s) => ["file", s, "nope/missing.ts"], exitCode: 1, stderr: "Error: File not found in graph: nope/missing.ts\n\nDid you mean:\n  ", beforeLoad: false },
  { name: "dependents of a missing file", args: (s) => ["dependents", s, "nope/missing.ts"], exitCode: 1, stderr: "Error: File not found in graph: nope/missing.ts", beforeLoad: false },
  { name: "unknown symbol", args: (s) => ["symbol", s, "noSuchSymbol"], exitCode: 1, stderr: "Error: Symbol not found: noSuchSymbol", beforeLoad: false },
  { name: "missing boundaries config", args: (s) => ["boundaries", s, "--config", "/nonexistent/cfg.json"], exitCode: 1, stderr: "Error: Config file not found", beforeLoad: false },
  { name: "path that does not exist", args: () => ["overview", "/nonexistent/path"], exitCode: 1, stderr: "Error: Path does not exist: /nonexistent/path", beforeLoad: true },
];

let repo: FixtureRepo;

beforeAll(() => {
  repo = createFixtureRepo();
});

afterAll(() => {
  repo.cleanup();
});

describe("operation commands: success", () => {
  it.each(SUCCESS_CASES)("$name prints its text report", async ({ args, title }) => {
    const run = await runCommand(args(repo.src));
    expect(run.exitCode).toBe(0);
    expect(run.stdout).toContain(title);
    expect(run.stdout.trimStart().startsWith("{")).toBe(false);
  });

  it.each(SUCCESS_CASES)("$name --json prints a JSON object carrying cache facts", async ({ args, jsonKey }) => {
    const run = await runCommand([...args(repo.src), "--json"]);
    expect(run.exitCode).toBe(0);
    const json = parseJsonObject(run.stdout);
    expect(json).toHaveProperty(jsonKey);
    expect(json).toHaveProperty("cache");
  });
});

describe("operation commands: failures", () => {
  it.each(FAILURE_CASES)("$name", async ({ args, exitCode, stderr, beforeLoad }) => {
    const run = await runCommand(args(repo.src));
    expect(run.exitCode).toBe(exitCode);
    expect(run.stderr).toContain(stderr);
    expect(run.stdout).toBe("");
    if (beforeLoad) expect(run.stderr).not.toContain("Parsing");
  });
});

describe("operation commands: defaults and gates", () => {
  it("hotspots says which metric it defaulted to, on stderr, in text mode", async () => {
    const run = await runCommand(["hotspots", repo.src]);
    expect(run.exitCode).toBe(0);
    expect(run.stdout).toContain("Hotspots: coupling");
    expect(run.stderr).toContain("Showing coupling (default). Use --metric to change.\n");
  });

  it("hotspots stays quiet about the default when a metric is given or JSON is requested", async () => {
    const explicit = await runCommand(["hotspots", repo.src, "--metric", "coupling"]);
    expect(explicit.stderr).not.toContain("Showing coupling");
    const json = await runCommand(["hotspots", repo.src, "--json"]);
    expect(json.stderr).not.toContain("Showing coupling");
    expect(parseJsonObject(json.stdout)).toHaveProperty("hotspots");
  });

  it("search defaults to 20 results", async () => {
    const run = await runCommand(["search", repo.src, "user", "--json"]);
    expect(run.exitCode).toBe(0);
    const results = parseJsonObject(run.stdout)["results"];
    expect(Array.isArray(results)).toBe(true);
    expect(Array.isArray(results) && results.length).toBeGreaterThan(0);
    expect(Array.isArray(results) && results.length).toBeLessThanOrEqual(20);
  });

  it("health exits 1 when the score is below --min-score and still prints the report", async () => {
    const run = await runCommand(["health", repo.src, "--min-score", "99"]);
    expect(run.exitCode).toBe(1);
    expect(run.stdout).toMatch(/Health Score: [\d.]+ \(fail\)/);
  });

  it("health --json reports the failing verdict", async () => {
    const run = await runCommand(["health", repo.src, "--min-score", "99", "--json"]);
    expect(run.exitCode).toBe(1);
    expect(parseJsonObject(run.stdout)).toMatchObject({ verdict: "fail" });
  });

  it("health exits 0 when the score meets --min-score", async () => {
    const run = await runCommand(["health", repo.src, "--min-score", "1"]);
    expect(run.exitCode).toBe(0);
    expect(run.stdout).toMatch(/Health Score: [\d.]+ \(pass\)/);
  });
});
