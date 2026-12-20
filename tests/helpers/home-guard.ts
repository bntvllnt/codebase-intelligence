import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Read-only observer for the developer's real home directory. Tests that touch
 * skill directories pass a temp HOME explicitly; this proves none of them
 * leaked into the real one. It never writes, and it is the only place a test
 * reads `os.homedir()`: the value is never passed to code under test.
 */

const WATCHED = [
  path.join(".claude", "skills"),
  path.join(".claude", "skills", "codebase-intelligence"),
  path.join(".claude", "skills", "codebase-intelligence", "SKILL.md"),
  path.join(".agents", "skills"),
  path.join(".agents", "skills", "codebase-intelligence"),
  path.join(".agents", "skills", "codebase-intelligence", "SKILL.md"),
];

export type HomeSnapshot = Record<string, string>;

function describeEntry(target: string): string {
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(target);
  } catch {
    return "absent";
  }
  if (stat.isSymbolicLink()) return `link:${fs.readlinkSync(target)}`;
  if (stat.isFile()) return `file:${crypto.createHash("sha256").update(fs.readFileSync(target)).digest("hex")}:${String(stat.mtimeMs)}`;
  if (stat.isDirectory()) return `dir:${fs.readdirSync(target).sort().join(",")}`;
  return "other";
}

/**
 * Record what exists at every real-home path a skill command could write.
 *
 * @returns Entry description per watched path, keyed by home-relative path.
 */
export function snapshotRealHome(): HomeSnapshot {
  const home = os.homedir();
  return Object.fromEntries(WATCHED.map((rel) => [rel, describeEntry(path.join(home, rel))]));
}
