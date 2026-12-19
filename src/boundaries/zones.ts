import path from "node:path";
import type { BoundaryMatchedZone } from "../types/index.js";
import type { ZoneConfig } from "./config.js";

export interface ZoneMatcher {
  zone: ZoneConfig;
  regexes: RegExp[];
  specificity: number;
}

function normalizePath(value: string): string {
  return value.split(path.sep).join("/");
}

function escapeRegex(value: string): string {
  return value.replace(/[|\\{}()[\]^$+?.]/g, "\\$&");
}

/** Turn a zone glob into an anchored regex: `**` crosses folders, `*` stays inside one. */
function globToRegex(pattern: string): RegExp {
  const normalized = normalizePath(pattern).replace(/^\/+/, "");
  let out = "^";
  for (let idx = 0; idx < normalized.length; idx += 1) {
    const char = normalized[idx];
    const next = normalized[idx + 1];
    if (char === "*" && next === "*") {
      out += ".*";
      idx += 1;
    } else if (char === "*") {
      out += "[^/]*";
    } else {
      out += escapeRegex(char);
    }
  }
  return new RegExp(`${out}$`);
}

function autoDiscoveredPatterns(zone: ZoneConfig): string[] {
  if (zone.autoDiscover !== true) return [];
  const name = zone.name.toLowerCase();
  return [`${name}/**`, `src/${name}/**`, `app/${name}/**`, `packages/*/${name}/**`];
}

function unique(values: readonly string[]): string[] {
  return [...new Set(values)].sort((left, right) => left.localeCompare(right));
}

/** One matcher per zone, most specific pattern first so narrower zones claim files before broader ones. */
export function buildMatchers(zones: readonly ZoneConfig[]): ZoneMatcher[] {
  return zones
    .map((zone) => {
      const patterns = unique([...zone.patterns, ...autoDiscoveredPatterns(zone)]);
      return {
        zone: { ...zone, patterns },
        regexes: patterns.map(globToRegex),
        specificity: Math.max(...patterns.map((pattern) => pattern.replace(/\*/g, "").length), 0),
      };
    })
    .sort((left, right) => right.specificity - left.specificity || left.zone.name.localeCompare(right.zone.name));
}

/** The first zone whose pattern matches the file, or null when the file belongs to none. */
export function zoneForFile(file: string, matchers: readonly ZoneMatcher[]): string | null {
  for (const matcher of matchers) {
    if (matcher.regexes.some((regex) => regex.test(file))) return matcher.zone.name;
  }
  return null;
}

/** Each zone with the files assigned to it. */
export function describeZones(
  matchers: readonly ZoneMatcher[],
  filePaths: readonly string[],
  zoneByFile: ReadonlyMap<string, string | null>,
): BoundaryMatchedZone[] {
  return matchers.map((matcher) => ({
    name: matcher.zone.name,
    patterns: matcher.zone.patterns,
    autoDiscover: matcher.zone.autoDiscover === true,
    matchedFiles: filePaths.filter((file) => zoneByFile.get(file) === matcher.zone.name),
  }));
}
