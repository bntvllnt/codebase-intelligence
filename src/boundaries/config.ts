import type { BoundariesConfig, BoundariesResult, BoundaryPreset, BoundaryRule } from "../types/index.js";

export type ZoneConfig = NonNullable<BoundariesConfig["zones"]>[number];

export interface ResolvedBoundaryConfig {
  preset: BoundariesResult["preset"];
  zones: ZoneConfig[];
  rules: BoundaryRule[];
}

const PRESET_CONFIGS = {
  layered: {
    zones: [
      { name: "ui", patterns: ["src/ui/**", "src/components/**", "app/**"] },
      { name: "application", patterns: ["src/app/**", "src/application/**", "src/services/**"] },
      { name: "domain", patterns: ["src/domain/**", "src/core/**"] },
      { name: "infrastructure", patterns: ["src/infra/**", "src/infrastructure/**", "src/db/**", "src/adapters/**"] },
      { name: "shared", patterns: ["src/shared/**", "src/utils/**", "src/types/**"] },
    ],
    rules: [
      { from: "domain", allow: ["shared"] },
      { from: "application", allow: ["domain", "shared"] },
      { from: "ui", allow: ["application", "domain", "shared"] },
      { from: "infrastructure", allow: ["domain", "shared"] },
      { from: "shared", allow: [] },
    ],
  },
  hexagonal: {
    zones: [
      { name: "domain", patterns: ["src/domain/**", "src/core/**"] },
      { name: "application", patterns: ["src/application/**", "src/app/**", "src/services/**"] },
      { name: "adapter", patterns: ["src/adapters/**", "src/http/**", "src/api/**"] },
      { name: "infrastructure", patterns: ["src/infra/**", "src/infrastructure/**", "src/db/**"] },
      { name: "shared", patterns: ["src/shared/**", "src/utils/**", "src/types/**"] },
    ],
    rules: [
      { from: "domain", allow: ["shared"] },
      { from: "application", allow: ["domain", "shared"] },
      { from: "adapter", allow: ["application", "domain", "shared"] },
      { from: "infrastructure", allow: ["domain", "shared"] },
      { from: "shared", allow: [] },
    ],
  },
  "feature-sliced": {
    zones: [
      { name: "app", patterns: ["src/app/**", "app/**"] },
      { name: "pages", patterns: ["src/pages/**", "pages/**"] },
      { name: "widgets", patterns: ["src/widgets/**"] },
      { name: "features", patterns: ["src/features/**"] },
      { name: "entities", patterns: ["src/entities/**"] },
      { name: "shared", patterns: ["src/shared/**", "src/utils/**", "src/types/**"] },
    ],
    rules: [
      { from: "shared", allow: [] },
      { from: "entities", allow: ["shared"] },
      { from: "features", allow: ["entities", "shared"] },
      { from: "widgets", allow: ["features", "entities", "shared"] },
      { from: "pages", allow: ["widgets", "features", "entities", "shared"] },
      { from: "app", allow: ["pages", "widgets", "features", "entities", "shared"] },
    ],
  },
  bulletproof: {
    zones: [
      { name: "entry", patterns: ["src/routes/**", "src/controllers/**", "src/api/**"] },
      { name: "feature", patterns: ["src/features/**", "src/modules/**"] },
      { name: "domain", patterns: ["src/domain/**", "src/core/**"] },
      { name: "data", patterns: ["src/data/**", "src/repositories/**", "src/db/**"] },
      { name: "shared", patterns: ["src/shared/**", "src/utils/**", "src/types/**"] },
    ],
    rules: [
      { from: "entry", allow: ["feature", "domain", "shared"] },
      { from: "feature", allow: ["domain", "data", "shared"] },
      { from: "domain", allow: ["shared"] },
      { from: "data", allow: ["domain", "shared"] },
      { from: "shared", allow: [] },
    ],
  },
} satisfies Record<BoundaryPreset, { zones: ZoneConfig[]; rules: BoundaryRule[] }>;

function sortedStrings(values: Iterable<string>): string[] {
  return [...values].sort((left, right) => left.localeCompare(right));
}

/** Merge rules that share a source zone, sorting zones and their allow/forbid lists. */
function combineRules(rules: readonly BoundaryRule[]): BoundaryRule[] {
  const bySource = new Map<string, { allow?: Set<string>; forbid?: Set<string> }>();
  for (const rule of rules) {
    const existing = bySource.get(rule.from) ?? {};
    if (rule.allow) existing.allow = new Set([...(existing.allow ?? []), ...rule.allow]);
    if (rule.forbid) existing.forbid = new Set([...(existing.forbid ?? []), ...rule.forbid]);
    bySource.set(rule.from, existing);
  }

  return [...bySource.entries()]
    .map(([from, rule]) => ({
      from,
      ...(rule.allow ? { allow: sortedStrings(rule.allow) } : {}),
      ...(rule.forbid ? { forbid: sortedStrings(rule.forbid) } : {}),
    }))
    .sort((left, right) => left.from.localeCompare(right.from));
}

/**
 * Pick the zones and rules to enforce. An explicit preset wins; otherwise the project
 * config applies, falling back to its preset for whatever zones or rules it leaves out.
 */
export function resolveConfig(preset: BoundaryPreset | undefined, configured: BoundariesConfig | undefined): ResolvedBoundaryConfig {
  if (preset) {
    const presetConfig = PRESET_CONFIGS[preset];
    return { preset, zones: presetConfig.zones, rules: combineRules(presetConfig.rules) };
  }

  const presetName = configured?.preset;
  const presetConfig = presetName ? PRESET_CONFIGS[presetName] : undefined;
  const zones = configured?.zones ?? presetConfig?.zones ?? [];
  const rules = configured?.rules ?? presetConfig?.rules ?? [];
  const label: BoundariesResult["preset"] = configured?.zones || configured?.rules
    ? configured.preset ?? "custom"
    : presetName ?? "none";
  return { preset: label, zones, rules: combineRules(rules) };
}
