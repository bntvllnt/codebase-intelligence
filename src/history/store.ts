import { randomBytes } from "crypto";
import fs from "fs";
import path from "path";

const LOCK_TIMEOUT_MS = 15_000;
const LOCK_STALE_MS = 10_000;
const TEMP_STALE_MS = 60_000;

export function historyFilePath(rootDir: string): string {
  return path.join(rootDir, ".codebase-intelligence", "history.json");
}

function errorCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error && typeof error.code === "string" ? error.code : undefined;
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

export interface HistoryRead {
  /** Every stored item, exactly as parsed, so a rewrite keeps entries this version does not understand. */
  items: unknown[];
  /** Set when the file exists but is not a JSON array; `items` is empty then. */
  problem: string | null;
}

/** Read the history file. A missing file is empty history; an unreadable one throws; invalid content reports `problem`. */
export function readHistoryFile(file: string): HistoryRead {
  let text: string;
  try {
    text = fs.readFileSync(file, "utf-8");
  } catch (error) {
    if (errorCode(error) === "ENOENT") return { items: [], problem: null };
    throw new Error(`cannot read ${file}: ${errorCode(error) ?? "unknown error"}`, { cause: error });
  }
  try {
    const parsed: unknown = JSON.parse(text);
    return Array.isArray(parsed) ? { items: parsed, problem: null } : { items: [], problem: "not a JSON array" };
  } catch {
    return { items: [], problem: "not valid JSON" };
  }
}

function removeStaleTemps(file: string): void {
  const dir = path.dirname(file);
  const prefix = `${path.basename(file)}.`;
  for (const name of fs.readdirSync(dir)) {
    if (!name.startsWith(prefix) || !name.endsWith(".tmp")) continue;
    const temp = path.join(dir, name);
    try {
      if (Date.now() - fs.statSync(temp).mtimeMs > TEMP_STALE_MS) fs.rmSync(temp, { force: true });
    } catch {
      continue;
    }
  }
}

function removeStaleLock(lock: string): void {
  try {
    if (Date.now() - fs.statSync(lock).mtimeMs > LOCK_STALE_MS) fs.rmSync(lock, { force: true });
  } catch {
    return;
  }
}

/** Take an exclusive lock file, retrying with backoff. Returns the release function. */
function acquireLock(lock: string): () => void {
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  let delay = 5;
  for (;;) {
    try {
      fs.writeFileSync(lock, `${String(process.pid)}\n`, { flag: "wx" });
      return () => {
        fs.rmSync(lock, { force: true });
      };
    } catch (error) {
      if (errorCode(error) !== "EEXIST") throw error;
    }
    removeStaleLock(lock);
    if (Date.now() >= deadline) throw new Error(`history is locked by another run (${lock}); retry later`);
    sleepSync(delay + Math.floor(Math.random() * delay));
    delay = Math.min(delay * 2, 250);
  }
}

/** Write `data` to a temp file in the same directory, flush it, then rename over `file`. */
export function writeFileAtomic(file: string, data: string): void {
  const temp = `${file}.${String(process.pid)}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    const fd = fs.openSync(temp, "wx");
    try {
      fs.writeFileSync(fd, data);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(temp, file);
  } catch (error) {
    fs.rmSync(temp, { force: true });
    throw error;
  }
}

export interface AppendResult {
  /** Where an unreadable history file was moved before a fresh one was started. */
  movedAside: string | null;
}

/**
 * Append one entry without losing concurrent writers: take the lock, re-read the file, append,
 * and replace it atomically. An invalid existing file is moved to `history.json.corrupt-<time>`
 * (never overwritten) and a new file is started; an unreadable one throws.
 */
export function appendHistoryItem(file: string, item: unknown): AppendResult {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const release = acquireLock(`${file}.lock`);
  try {
    removeStaleTemps(file);
    const { items, problem } = readHistoryFile(file);
    let movedAside: string | null = null;
    if (problem !== null) {
      movedAside = `${file}.corrupt-${new Date().toISOString().replaceAll(":", "-")}`;
      fs.renameSync(file, movedAside);
    }
    writeFileAtomic(file, `${JSON.stringify([...items, item], null, 2)}\n`);
    return { movedAside };
  } finally {
    release();
  }
}
