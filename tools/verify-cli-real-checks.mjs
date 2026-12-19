/**
 * Invariants and payload checks for CLI output on real codebases.
 * Pure: every function inspects the data it is given and throws an Error describing the first violation.
 * The check* functions return the detail text reported next to a PASS line.
 */

export const LARGE_REPO_FILE_THRESHOLD = 300;
export const GENERATED_DIRS = new Set([
  ".code-visualizer",
  ".next",
  "dist",
  "coverage",
  ".turbo",
  ".cache",
  ".worktrees",
]);

const PARSED_TO_TRACKED_TOLERANCE = 1.25;
const PARSED_TO_TRACKED_SLACK = 20;
const MIN_LARGE_REPO_DEPENDENCY_DENSITY = 0.05;

/**
 * Read the first array found under one of `keys`, or the value itself when it is an array.
 * @param {unknown} value
 * @param {readonly string[]} keys
 * @returns {any[]}
 */
export function arrayAt(value, keys) {
  if (Array.isArray(value)) return value;
  for (const key of keys) {
    if (Array.isArray(value?.[key])) return value[key];
  }
  return [];
}

/** File paths listed in a hotspots payload, whichever key each entry uses; entries without a string path are skipped. */
export function hotspotFiles(hotspots) {
  return arrayAt(hotspots, ["hotspots", "files", "results"])
    .map((item) => item?.file ?? item?.path ?? item?.id ?? item?.relativePath)
    .filter((file) => typeof file === "string");
}

/** Name of the first export that has a string name, or undefined. */
export function firstExportName(fileContext) {
  return arrayAt(fileContext, ["exports"]).find((entry) => typeof entry?.name === "string")?.name;
}

/** File count of an overview payload. */
export function overviewFileCount(overview) {
  const files = overview.files ?? overview.fileCount ?? overview.totalFiles;
  if (typeof files !== "number") throw new Error("missing file count");
  return files;
}

/**
 * Fail when far more files were parsed than git tracks (generated or worktree pollution).
 * Skipped when git tracks nothing.
 */
export function assertParsedToTrackedRatio(trackedFiles, parsedFiles) {
  if (trackedFiles === 0) return;

  const allowed = Math.ceil(trackedFiles * PARSED_TO_TRACKED_TOLERANCE + PARSED_TO_TRACKED_SLACK);
  if (parsedFiles > allowed) {
    throw new Error(
      `parsed ${parsedFiles} files but git tracks ${trackedFiles}; likely generated/worktree pollution`,
    );
  }
}

/** Fail when a large repo has suspiciously few dependencies (unresolved workspace imports). */
export function assertDependencyDensity(overview) {
  const files = overviewFileCount(overview);
  const dependencies = overview.totalDependencies;
  if (files < LARGE_REPO_FILE_THRESHOLD || typeof dependencies !== "number") return;

  const minDependencies = Math.floor(files * MIN_LARGE_REPO_DEPENDENCY_DENSITY);
  if (dependencies < minDependencies) {
    throw new Error(
      `only ${dependencies} dependencies for ${files} files; likely unresolved workspace imports`,
    );
  }
}

/** Fail when the overview is below the target's own minFiles / minDependencies. */
export function assertTargetThresholds(target, overview) {
  const files = overviewFileCount(overview);
  const dependencies = overview.totalDependencies;

  if (typeof target.minFiles === "number" && files < target.minFiles) {
    throw new Error(`expected at least ${target.minFiles} files for ${target.name}, got ${files}`);
  }

  if (typeof target.minDependencies === "number" && typeof dependencies === "number" && dependencies < target.minDependencies) {
    throw new Error(`expected at least ${target.minDependencies} dependencies for ${target.name}, got ${dependencies}`);
  }
}

/** Fail when any path in a payload points into generated or worktree directories. */
export function assertNoBannedPaths(value, location) {
  const violation = findBannedPath(value);
  if (violation) {
    throw new Error(`banned generated/worktree path in ${location}: ${violation}`);
  }
}

/**
 * First path string under a generated or worktree directory, or "".
 * The top-level `cache` key is skipped because it legitimately lists cache directories.
 */
export function findBannedPath(value, keyPath = []) {
  if (typeof value === "string") return bannedStringPath(value);

  if (Array.isArray(value)) {
    for (const item of value) {
      const result = findBannedPath(item, keyPath);
      if (result) return result;
    }
    return "";
  }

  if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      if (keyPath.length === 0 && key === "cache") continue;
      const result = findBannedPath(item, [...keyPath, key]);
      if (result) return result;
    }
  }

  return "";
}

function bannedStringPath(value) {
  const normalized = value.replaceAll("\\", "/");
  if (normalized.includes("package.json:")) return "";
  if (!normalized.includes("/") && !normalized.startsWith(".")) return "";
  const segments = normalized.split("/");
  if (segments.includes(".claude") && segments.includes("worktrees")) return value;
  return segments.some((segment) => GENERATED_DIRS.has(segment)) ? value : "";
}

/** Overview must report a plausible, unpolluted file count that meets the target's thresholds. */
export function checkOverview(overview, target, trackedFiles) {
  const files = overviewFileCount(overview);
  assertParsedToTrackedRatio(trackedFiles, files);
  assertDependencyDensity(overview);
  assertTargetThresholds(target, overview);
  return `${files} files`;
}

export function checkHotspots(hotspots) {
  if (arrayAt(hotspots, ["hotspots", "files", "results"]).length === 0) throw new Error("empty hotspots");
  return "ranked";
}

export function checkFile(result, target) {
  if (!result.path || !arrayAt(result, ["exports"]).some((entry) => entry.name === target.symbol)) {
    throw new Error("missing expected export");
  }
  return `${target.file} / ${target.symbol}`;
}

export function checkSearch(result) {
  if (!("results" in result)) throw new Error("missing results");
  return `${Array.isArray(result.results) ? result.results.length : 0} results`;
}

export function checkChanges(result) {
  if (!("changedFiles" in result)) throw new Error("missing changedFiles");
  return `${result.changedFiles.length} changed`;
}

export function checkDependents(result) {
  if (!("directDependents" in result) || !("transitiveDependents" in result)) {
    throw new Error("missing dependent arrays");
  }
  return `${result.totalAffected} affected`;
}

/** Shape check for the commands that only need valid JSON, plus the extra fields of map, drift and health. */
export function checkCommandPayload(command, result) {
  if (!result || typeof result !== "object") throw new Error("invalid JSON object");
  if (command === "map" && (!result.contextPack || !Array.isArray(result.nodes))) {
    throw new Error("bad map payload");
  }
  if (command === "drift" && (result.mode !== "report-only" || !Array.isArray(result.findings))) {
    throw new Error("bad drift payload");
  }
  if (command === "health" && (typeof result.score !== "number" || !Array.isArray(result.hotspots))) {
    throw new Error("bad health payload");
  }
  return "json ok";
}

export function checkDuplicates(result) {
  if (result.mode !== "weak" || typeof result.threshold !== "number" || !Array.isArray(result.families)) {
    throw new Error("bad duplicates payload");
  }
  return `${result.totalFamilies} families`;
}

/** `check` may exit 0 or 1; either way it must emit a verdict or findings. */
export function checkCheckResult(result, status) {
  if (!("verdict" in result) && !("findings" in result)) throw new Error("missing verdict/findings");
  return `exit ${status}`;
}

export function checkSymbol(result, target) {
  if (result.name !== target.symbol) throw new Error("wrong symbol");
  return target.symbol;
}

export function checkImpact(result, target) {
  if (result.symbol !== target.symbol) throw new Error("wrong symbol");
  return `${result.totalAffected} affected`;
}

export function checkRename(result, target) {
  if (result.oldName !== target.symbol || typeof result.totalReferences !== "number") {
    throw new Error("bad rename payload");
  }
  return `${result.totalReferences} refs`;
}

/** `init` must write both agent files and return a JSON object. */
export function checkInit(hasAgentFiles, result) {
  if (!hasAgentFiles) throw new Error("missing agent files");
  if (!result || typeof result !== "object") throw new Error("invalid JSON");
  return "AGENTS.md + CLAUDE.md";
}

/** A rejected invocation must explain itself on stderr. */
export function checkErrorMessage(result, expected, missingMessage) {
  if (!result.stderr.includes(expected)) throw new Error(missingMessage);
  return "exit 2";
}
