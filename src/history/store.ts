import { randomBytes } from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import { z } from "zod";
import { shortHash } from "./identity.js";

const LOCK_TIMEOUT_MS = 15_000;
/** A holder that looks alive but has sent no heartbeat for this long is assumed to be a reused pid, not a writer. */
const LOCK_ABANDONED_MS = 600_000;
/** A lock whose owner cannot be read is given this long to finish being written before it counts as abandoned. */
const LOCK_UNREADABLE_MS = 10_000;
const TEMP_STALE_MS = 60_000;
const WRITE_CHUNK_BYTES = 1 << 20;
const MAX_COMMIT_ATTEMPTS = 5;
const LOCAL_HOST = shortHash(os.hostname(), 12);

const lockInfoSchema = z.object({ token: z.string().min(1), pid: z.number().int().positive(), host: z.string() });
type LockInfo = z.infer<typeof lockInfoSchema>;

interface LockState {
  text: string;
  info: LockInfo | null;
  ageMs: number;
}

interface LockOptions {
  /** How long to wait for another writer before giving up. */
  lockTimeoutMs?: number;
}

/** What a writer can do while it holds the lock. */
interface HistoryLock {
  /** Refresh the lock's mtime. False when the lock is no longer ours. */
  heartbeat: () => boolean;
  /** True while the lock file still carries our owner token. */
  isHeld: () => boolean;
}

export function historyFilePath(rootDir: string): string {
  return path.join(rootDir, ".codebase-intelligence", "history.json");
}

function errorCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error && typeof error.code === "string" ? error.code : undefined;
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** Signal 0 only probes: it delivers nothing. EPERM still means the process exists. */
function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return errorCode(error) === "EPERM";
  }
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

/** Remove temp files left by writers that are gone: their pid is not running, or they are long untouched. */
function removeAbandonedTemps(file: string): void {
  const dir = path.dirname(file);
  const prefix = `${path.basename(file)}.`;
  for (const name of fs.readdirSync(dir)) {
    if (!name.startsWith(prefix) || !name.endsWith(".tmp")) continue;
    const owner = /^(\d+)\.[0-9a-f]+\.tmp$/.exec(name.slice(prefix.length));
    const temp = path.join(dir, name);
    try {
      const writerGone = owner !== null && !processAlive(Number(owner[1]));
      if (writerGone || Date.now() - fs.statSync(temp).mtimeMs > TEMP_STALE_MS) fs.rmSync(temp, { force: true });
    } catch {
      continue;
    }
  }
}

function parseLockInfo(text: string): LockInfo | null {
  const legacy = /^(\d+)\s*$/.exec(text);
  if (legacy) return { token: "legacy", pid: Number(legacy[1]), host: LOCAL_HOST };
  try {
    const parsed = lockInfoSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function readLockState(lock: string): LockState | null {
  try {
    const mtimeMs = fs.statSync(lock).mtimeMs;
    const text = fs.readFileSync(lock, "utf-8");
    return { text, info: parseLockInfo(text), ageMs: Date.now() - mtimeMs };
  } catch (error) {
    if (errorCode(error) === "ENOENT") return null;
    throw error;
  }
}

function seconds(ms: number): string {
  return `${String(Math.round(ms / 1000))}s`;
}

function describeHolder(state: LockState): string {
  const { info, ageMs } = state;
  if (info === null) return `its owner cannot be read (untouched for ${seconds(ageMs)})`;
  if (info.host !== LOCAL_HOST) return `held by a process on another host (last heartbeat ${seconds(ageMs)} ago)`;
  return processAlive(info.pid)
    ? `held by pid ${String(info.pid)} (running, last heartbeat ${seconds(ageMs)} ago)`
    : `held by pid ${String(info.pid)} (not running)`;
}

/**
 * Decide whether a lock may be taken over. A running holder on this host is never displaced, however
 * long it has been paused: only a holder that is provably gone, or a lock nobody has touched for
 * minutes (an owner that cannot be read, another host, a reused pid), is reclaimed.
 */
function reclaimable(state: LockState): boolean {
  const { info, ageMs } = state;
  if (info === null) return ageMs > LOCK_UNREADABLE_MS;
  if (info.host === LOCAL_HOST && !processAlive(info.pid)) return true;
  return ageMs > LOCK_ABANDONED_MS;
}

/**
 * Take over a lock judged reclaimable: rename it aside (atomic, so only one contender wins), then
 * confirm what was moved is the lock that was judged. A fresher lock moved by mistake is put back.
 */
function reclaimLock(lock: string, judged: LockState): void {
  const aside = `${lock}.reclaimed-${String(process.pid)}-${randomBytes(4).toString("hex")}`;
  try {
    fs.renameSync(lock, aside);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return;
    throw error;
  }
  try {
    if (fs.readFileSync(aside, "utf-8") !== judged.text) {
      try {
        fs.linkSync(aside, lock);
      } catch {
        return;
      }
    }
  } finally {
    fs.rmSync(aside, { force: true });
  }
}

interface HeldLock extends HistoryLock {
  release: () => void;
}

/** Take an exclusive lock, retrying with backoff, and reclaiming it only from a holder that is gone. */
function acquireLock(lock: string, timeoutMs: number): HeldLock {
  const token = randomBytes(8).toString("hex");
  const text = JSON.stringify({ token, pid: process.pid, host: LOCAL_HOST } satisfies LockInfo);
  const deadline = Date.now() + timeoutMs;
  let delay = 5;
  for (;;) {
    try {
      fs.writeFileSync(lock, text, { flag: "wx" });
      const isHeld = (): boolean => readLockState(lock)?.text === text;
      return {
        isHeld,
        heartbeat: () => {
          if (!isHeld()) return false;
          const now = new Date();
          fs.utimesSync(lock, now, now);
          return true;
        },
        release: () => {
          if (isHeld()) fs.rmSync(lock, { force: true });
        },
      };
    } catch (error) {
      if (errorCode(error) !== "EEXIST") throw error;
    }
    const state = readLockState(lock);
    if (state !== null && reclaimable(state)) {
      reclaimLock(lock, state);
      continue;
    }
    if (Date.now() >= deadline) {
      const holder = state === null ? "it was just released" : describeHolder(state);
      throw new Error(
        `history is locked (${lock}): ${holder}. Gave up after ${seconds(timeoutMs)} and wrote nothing. If no other \`ci --history\` is running, delete the lock file and run again.`,
      );
    }
    sleepSync(delay + Math.floor(Math.random() * delay));
    delay = Math.min(delay * 2, 250);
  }
}

/** Run `action` while holding the history lock. The lock is released only if it is still ours. */
export function withHistoryLock<T>(file: string, action: (lock: HistoryLock) => T, options: LockOptions = {}): T {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const held = acquireLock(`${file}.lock`, options.lockTimeoutMs ?? LOCK_TIMEOUT_MS);
  try {
    return action({ heartbeat: held.heartbeat, isHeld: held.isHeld });
  } finally {
    held.release();
  }
}

/** Write `data` to a temp file in the same directory and flush it, calling `onChunk` after each chunk. */
function writeTemp(file: string, data: string, onChunk: () => void): string {
  const temp = `${file}.${String(process.pid)}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    const fd = fs.openSync(temp, "wx");
    try {
      const bytes = Buffer.from(data);
      for (let offset = 0; offset < bytes.length; ) {
        offset += fs.writeSync(fd, bytes, offset, Math.min(WRITE_CHUNK_BYTES, bytes.length - offset));
        onChunk();
      }
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    return temp;
  } catch (error) {
    fs.rmSync(temp, { force: true });
    throw error;
  }
}

/** Write `data` to a temp file in the same directory, flush it, then rename over `file`. */
export function writeFileAtomic(file: string, data: string): void {
  const temp = writeTemp(file, data, () => undefined);
  try {
    fs.renameSync(temp, file);
  } catch (error) {
    fs.rmSync(temp, { force: true });
    throw error;
  }
}

/** Identity of the file as read: a replacement by another writer changes it even when the size does not. */
function fileSignature(file: string): string | null {
  try {
    const stat = fs.statSync(file);
    return `${String(stat.ino)}:${String(stat.size)}:${String(stat.mtimeMs)}`;
  } catch (error) {
    if (errorCode(error) === "ENOENT") return null;
    throw error;
  }
}

interface AppendResult {
  /** Where an unreadable history file was copied before a fresh one replaced it. */
  movedAside: string | null;
}

/**
 * One attempt under the lock. The rename happens only if the lock is still ours and the file is
 * exactly as it was read, so a writer that was paused past a takeover aborts instead of overwriting.
 */
function tryAppend(file: string, item: unknown, lock: HistoryLock): AppendResult | null {
  removeAbandonedTemps(file);
  lock.heartbeat();
  const before = fileSignature(file);
  const { items, problem } = readHistoryFile(file);
  const temp = writeTemp(file, `${JSON.stringify([...items, item])}\n`, () => {
    lock.heartbeat();
  });
  try {
    if (!lock.isHeld() || fileSignature(file) !== before) {
      fs.rmSync(temp, { force: true });
      return null;
    }
    let movedAside: string | null = null;
    if (problem !== null) {
      movedAside = `${file}.corrupt-${new Date().toISOString().replaceAll(":", "-")}`;
      fs.copyFileSync(file, movedAside, fs.constants.COPYFILE_EXCL);
    }
    fs.renameSync(temp, file);
    return { movedAside };
  } catch (error) {
    fs.rmSync(temp, { force: true });
    throw error;
  }
}

/**
 * Append one entry without losing concurrent writers: take the lock, re-read the file, append, and
 * replace it atomically as compact JSON. An invalid existing file is copied to
 * `history.json.corrupt-<time>` before it is replaced, never silently overwritten; an unreadable one
 * throws. If the lock cannot be taken within the timeout this throws and writes nothing.
 */
export function appendHistoryItem(file: string, item: unknown, options: LockOptions = {}): AppendResult {
  for (let attempt = 0; attempt < MAX_COMMIT_ATTEMPTS; attempt++) {
    const result = withHistoryLock(file, (lock) => tryAppend(file, item, lock), options);
    if (result !== null) return result;
  }
  throw new Error(`could not append to ${file}: the history changed under every attempt; nothing was written`);
}
