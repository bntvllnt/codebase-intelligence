import type {
  BoundariesConfig,
  BoundariesResult,
  BoundaryPreset,
  CodebaseGraph,
} from "../types/index.js";
import { resolveConfig } from "./config.js";
import { findViolations } from "./violations.js";
import { buildMatchers, describeZones, zoneForFile } from "./zones.js";

export interface BoundaryOptions {
  preset?: BoundaryPreset;
  list?: boolean;
  config?: BoundariesConfig;
}

/**
 * Check every import edge against the zone rules from a preset or the project config.
 */
export function computeBoundaries(graph: CodebaseGraph, options: BoundaryOptions = {}): BoundariesResult {
  const config = resolveConfig(options.preset, options.config);
  const matchers = buildMatchers(config.zones);
  const filePaths = graph.nodes
    .filter((node) => node.type === "file")
    .map((node) => node.path)
    .sort((left, right) => left.localeCompare(right));
  const zoneByFile = new Map(filePaths.map((file) => [file, zoneForFile(file, matchers)]));
  const zones = describeZones(matchers, filePaths, zoneByFile);
  const violations = findViolations(
    graph.edges,
    zoneByFile,
    new Map(config.rules.map((rule) => [rule.from, rule])),
  );

  return {
    preset: config.preset,
    zones,
    rules: config.rules,
    violations,
    summary: {
      zones: zones.length,
      rules: config.rules.length,
      checkedEdges: graph.edges.length,
      violations: violations.length,
      unassignedFiles: filePaths.filter((file) => zoneByFile.get(file) === null).length,
    },
    verdict: violations.length > 0 ? "fail" : "pass",
  };
}
