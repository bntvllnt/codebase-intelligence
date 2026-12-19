/**
 * Target selection for the real-codebase verification tool: explicit paths, matrix files,
 * home-directory discovery of git repositories, and the git facts used to judge them.
 * A target is `{ name, path, file, symbol, minFiles?, minDependencies? }`.
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { GENERATED_DIRS, LARGE_REPO_FILE_THRESHOLD } from "./verify-cli-real-checks.mjs";

const DISCOVERY_SKIP_DIRS = new Set([...GENERATED_DIRS, ".git", "node_modules", ".claude"]);

/**
 * Turn comma-separated path specs into unnamed-file targets named `<prefix>-<n>`.
 * @param {readonly string[]} values
 * @param {string} namePrefix
 */
export function targetsFromSpec(values, namePrefix) {
  return values
    .map((value) => value.trim())
    .filter(Boolean)
    .map((targetPath, index) => ({
      name: `${namePrefix}-${index + 1}`,
      path: targetPath,
      file: "",
      symbol: "",
    }));
}

/**
 * Read targets from a JSON matrix: an array, or an object with a `targets` array.
 * Entries without a path are dropped. Throws when the file is missing or not JSON.
 * @param {string | undefined} filePath
 */
export function loadMatrixFile(filePath) {
  if (!filePath) return [];
  const raw = JSON.parse(fs.readFileSync(filePath, "utf-8"));
  const entries = Array.isArray(raw) ? raw : raw.targets;
  if (!Array.isArray(entries)) return [];
  return entries.map((entry, index) => ({
    name: String(entry.name ?? `matrix-${index + 1}`),
    path: String(entry.path ?? ""),
    file: String(entry.file ?? ""),
    symbol: String(entry.symbol ?? ""),
    minFiles: typeof entry.minFiles === "number" ? entry.minFiles : undefined,
    minDependencies: typeof entry.minDependencies === "number" ? entry.minDependencies : undefined,
  })).filter((entry) => entry.path);
}

/**
 * Under the heavy profile, give every target except the tool's own repo default size minimums.
 * Mutates `list`.
 */
export function applyHeavyThresholds(list, profile, selfRoot, minFiles, minDependencies) {
  if (profile !== "heavy") return;
  for (const target of list) {
    if (path.resolve(target.path) === path.resolve(selfRoot)) continue;
    if (target.minFiles == null) target.minFiles = minFiles;
    if (minDependencies > 0 && target.minDependencies == null) target.minDependencies = minDependencies;
  }
}

/** Keep the first target per real path and drop paths that do not exist. */
export function uniqueTargets(candidates) {
  const seen = new Set();
  const targets = [];

  for (const target of candidates) {
    if (!fs.existsSync(target.path)) continue;
    const realPath = fs.realpathSync(target.path);
    if (seen.has(realPath)) continue;
    seen.add(realPath);
    targets.push(target);
  }

  return targets;
}

/**
 * Number of git-tracked .ts/.tsx files (excluding .d.ts) under `targetPath`; 0 outside a git repo.
 * @param {string} targetPath
 */
export function trackedTypeScriptCount(targetPath) {
  const target = path.resolve(targetPath);
  const rootResult = spawnSync("git", ["-C", target, "rev-parse", "--show-toplevel"], {
    encoding: "utf-8",
  });
  if (rootResult.status !== 0) return 0;

  const repoRoot = rootResult.stdout.trim();
  const filesResult = spawnSync("git", ["-C", repoRoot, "ls-files", "--", "*.ts", "*.tsx"], {
    encoding: "utf-8",
  });
  if (filesResult.status !== 0) return 0;

  return filesResult.stdout
    .split("\n")
    .filter(Boolean)
    .map((file) => path.resolve(repoRoot, file))
    .filter((file) => file.startsWith(`${target}${path.sep}`) || file === target)
    .filter((file) => !file.endsWith(".d.ts"))
    .length;
}

/**
 * Breadth-first search below `homeDir` for git repositories with enough tracked TypeScript files.
 * Does not descend into repositories or generated directories; returns the largest `limit` repos.
 * @param {string} homeDir
 * @param {number} minTrackedFiles
 * @param {{ maxDepth: number, limit: number }} options
 */
export function discoverHomeTargets(homeDir, minTrackedFiles, { maxDepth, limit }) {
  const repos = [];
  const queue = [{ dir: homeDir, depth: 0 }];

  while (queue.length > 0) {
    const current = queue.shift();
    if (current.depth > maxDepth || !fs.existsSync(current.dir)) continue;

    if (fs.existsSync(path.join(current.dir, ".git"))) {
      const trackedFiles = trackedTypeScriptCount(current.dir);
      if (trackedFiles >= minTrackedFiles) {
        repos.push({ path: current.dir, trackedFiles });
      }
      continue;
    }

    for (const entry of fs.readdirSync(current.dir, { withFileTypes: true })) {
      if (!entry.isDirectory() || DISCOVERY_SKIP_DIRS.has(entry.name)) continue;
      queue.push({ dir: path.join(current.dir, entry.name), depth: current.depth + 1 });
    }
  }

  return repos
    .sort((left, right) => right.trackedFiles - left.trackedFiles)
    .slice(0, limit)
    .map((repo, index) => ({
      name: `home-${index + 1}-${path.basename(repo.path)}`,
      path: repo.path,
      file: "",
      symbol: "",
    }));
}

/**
 * Assemble the run's targets: the tool's own repo, matrix entries, explicit specs and discovered repos,
 * de-duplicated by real path, with heavy-profile thresholds applied.
 * @param {ReturnType<import("./verify-cli-real-config.mjs").resolveConfig>} config
 * @param {string} root the repository the tool runs from
 * @param {string} homedir searched when discovery is on and no home directory was given
 */
export function buildTargets(config, root, homedir) {
  const selfTarget = { name: "self", path: root, file: "src/install/index.ts", symbol: "upsertManagedBlock" };
  const extraTargets = targetsFromSpec(config.targetSpecs, "external");
  const matrixTargets = loadMatrixFile(config.matrixFile);
  const heavy = config.profile === "heavy";
  const discoveredTargets = config.discover
    ? discoverHomeTargets(config.homeDir ?? homedir, heavy ? LARGE_REPO_FILE_THRESHOLD : 1, {
        maxDepth: config.discoverDepth,
        limit: config.discoverLimit,
      })
    : [];

  const targets = uniqueTargets([selfTarget, ...matrixTargets, ...extraTargets, ...discoveredTargets]);
  applyHeavyThresholds(targets, config.profile, root, config.minFiles, config.minDependencies);
  return targets;
}
