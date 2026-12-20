import { randomBytes } from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import { z } from "zod";
import { shortHash } from "./identity.js";

const LOCK_TIMEOUT_MS = 15_000;
/** A lock held from another host, whose process cannot be checked, is assumed abandoned after this long without a heartbeat. */
const LOCK_ABANDONED_MS = 600_000;
/** A lock whose owner cannot be read is given this long to finish being written before it counts as abandoned. */
const LOCK_UNREADABLE_MS = 10_000;
const TEMP_STALE_MS = 60_000;
const WRITE_CHUNK_BYTES = 1 << 20;
const MAX_COMMIT_ATTEMPTS = 5;

/**
 * The pid namespace of this process on Linux, where one pid can name different processes in different
 * namespaces (containers sharing a host name or a volume). Empty where the OS does not expose it.
 */
function pidNamespace(): string {
  try {
    return fs.readlinkSync("/proc/self/ns/pid");
  } catch {
    return "";
  }
}

/** Who may check a lock holder's pid: the same host name and, where the OS exposes it, the same pid namespace. */
function localHostId(): string {
  const namespace = pidNamespace();
  return shortHash(namespace === "" ? os.hostname() : `${os.hostname()}\0${namespace}`, 12);
}

const LOCAL_HOST = localHostId();

const lockInfoSchema = z.object({
  token: z.string().min(1),
  pid: z.number().int().positive(),
  host: z.string(),
  /** The holder's process start time where the OS exposes it, so a reused pid is not mistaken for the holder. */
  start: z.string().optional(),
});
type LockInfo = z.infer<typeof lockInfoSchema>;

interface LockState {
  text: string;
  info: LockInfo | null;
  mtimeMs: number;
  /** Time since the last heartbeat, never negative: a future-dated mtime counts as just touched. */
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

const HISTORY_KEY = /^[0-9a-f]{64}$/;

/** The secret that keys the hashes of named refs, and whether this call had to make it. */
interface HistoryKey {
  key: string;
  /** Why a new key was made: none existed, or the file held something that is not a key. Null when the key was already there. */
  created: "missing" | "corrupt" | null;
}

/** A key on disk, or why there is none. Anything but "no such file" and a valid key is a corrupt key. */
function readKeyFile(keyFile: string): { key: string } | { problem: "missing" | "corrupt" } {
  try {
    const key = fs.readFileSync(keyFile, "utf-8").trim();
    return HISTORY_KEY.test(key) ? { key } : { problem: "corrupt" };
  } catch (error) {
    if (errorCode(error) === "ENOENT") return { problem: "missing" };
    if (errorCode(error) === "EISDIR") return { problem: "corrupt" };
    throw error;
  }
}

/**
 * The secret that keys the hashes of named refs in `file`'s entries. It is a random value stored beside the
 * history file and never in it, so a copy of the history alone cannot be used to guess a branch name. Only a
 * scope that names a branch or tag needs it: the default base, `HEAD~N` and commit ids are recorded without it.
 *
 * A missing key is created atomically: the complete key is written to a private temp file and linked into
 * place, which fails if another run linked one first, and that run's key is the one used. A file that holds
 * something other than a key is replaced by rename, and reported as `created: "corrupt"`, never silently.
 * Losing or replacing the key only makes earlier named-ref scopes compare as changed, never wrongly equal.
 */
export function loadHistoryKey(file: string): HistoryKey {
  const keyFile = `${file}.key`;
  const found = readKeyFile(keyFile);
  if ("key" in found) return { key: found.key, created: null };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const key = randomBytes(32).toString("hex");
  const temp = `${keyFile}.${String(process.pid)}.${randomBytes(4).toString("hex")}.tmp`;
  fs.writeFileSync(temp, key, { flag: "wx", mode: 0o600 });
  try {
    if (found.problem === "missing") {
      try {
        fs.linkSync(temp, keyFile);
        return { key, created: "missing" };
      } catch (error) {
        const winner = errorCode(error) === "EEXIST" ? readKeyFile(keyFile) : null;
        if (winner !== null && "key" in winner) return { key: winner.key, created: null };
      }
    }
    fs.renameSync(temp, keyFile);
    return { key, created: found.problem };
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

function errorCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error && typeof error.code === "string" ? error.code : undefined;
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** Signal 0 only probes: it delivers nothing. EPERM still means the process exists. */
function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return errorCode(error) === "EPERM";
  }
}

/** State and start time (clock ticks since boot) from `/proc/<pid>/stat`. Null where the OS does not expose them. */
function processStat(pid: number): { state: string; start: string } | null {
  try {
    const stat = fs.readFileSync(`/proc/${String(pid)}/stat`, "utf-8");
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    const state = fields.at(0);
    const start = fields.at(19);
    return state === undefined || start === undefined ? null : { state, start };
  } catch {
    return null;
  }
}

/**
 * Whether `pid` is a live process. A zombie (exited, not yet reaped) is not. Where the OS exposes process
 * start times, neither is a different process that reused the pid: `start` is what was recorded when the
 * lock was taken. Elsewhere liveness is the pid alone.
 */
function processRunning(pid: number, start?: string): boolean {
  if (!processExists(pid)) return false;
  const stat = processStat(pid);
  if (stat === null) return true;
  if (stat.state === "Z" || stat.state === "X") return false;
  return start === undefined || stat.start === start;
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

/**
 * Remove temp files left by writers that are gone. A temp whose writer is still running is never removed,
 * however long that writer has been paused: it will finish or discard the file itself. A temp that names no
 * writer is removed once it has been untouched for a minute.
 */
function removeAbandonedTemps(file: string): void {
  const dir = path.dirname(file);
  const prefix = `${path.basename(file)}.`;
  for (const name of fs.readdirSync(dir)) {
    if (!name.startsWith(prefix) || !name.endsWith(".tmp")) continue;
    const owner = /^(\d+)\.[0-9a-f]+\.tmp$/.exec(name.slice(prefix.length));
    const temp = path.join(dir, name);
    try {
      if (owner !== null ? !processRunning(Number(owner[1])) : Date.now() - fs.statSync(temp).mtimeMs > TEMP_STALE_MS) fs.rmSync(temp, { force: true });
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
    return { text, info: parseLockInfo(text), mtimeMs, ageMs: Math.max(0, Date.now() - mtimeMs) };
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
  return processRunning(info.pid, info.start)
    ? `held by pid ${String(info.pid)} (running, last heartbeat ${seconds(ageMs)} ago)`
    : `held by pid ${String(info.pid)} (not running)`;
}

/**
 * Decide whether a lock may be taken over. A running holder on this host is never displaced, however
 * long it has been paused or silent. Only a holder that is provably gone is reclaimed (its pid is not
 * running, is a zombie, or now belongs to a different process), whatever the age of the lock. Holders
 * that cannot be checked fall back to silence: an owner that cannot be read, or one on another host.
 */
function reclaimable(state: LockState): boolean {
  const { info, ageMs } = state;
  if (info === null) return ageMs > LOCK_UNREADABLE_MS;
  if (info.host === LOCAL_HOST) return !processRunning(info.pid, info.start);
  return ageMs > LOCK_ABANDONED_MS;
}

/** Put a lock that was moved aside by mistake back, unless a new one has been taken since. */
function putBack(aside: string, lock: string): void {
  try {
    fs.linkSync(aside, lock);
  } catch {
    return;
  }
}

/**
 * Take over a lock that was judged abandoned, only if it is still exactly the lock that was judged: the
 * same owner text and the same heartbeat time, checked before and again after moving it aside. A holder
 * that heartbeated in between is put back. The rename is atomic, so only one contender wins.
 */
export function reclaimLock(lock: string, judged: Pick<LockState, "text" | "mtimeMs">): boolean {
  const unchanged = (state: LockState | null): boolean => state !== null && state.text === judged.text && state.mtimeMs === judged.mtimeMs;
  if (!unchanged(readLockState(lock))) return false;
  const aside = `${lock}.reclaimed-${String(process.pid)}-${randomBytes(4).toString("hex")}`;
  try {
    fs.renameSync(lock, aside);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return false;
    throw error;
  }
  try {
    if (unchanged(readLockState(aside))) return true;
    putBack(aside, lock);
    return false;
  } finally {
    fs.rmSync(aside, { force: true });
  }
}

interface HeldLock extends HistoryLock {
  release: () => void;
}

/** Take an exclusive lock, retrying with backoff. A lock is reclaimed only from a holder that is gone; a running holder is waited for. */
function acquireLock(lock: string, timeoutMs: number): HeldLock {
  const token = randomBytes(8).toString("hex");
  const text = JSON.stringify({ token, pid: process.pid, host: LOCAL_HOST, start: processStat(process.pid)?.start } satisfies LockInfo);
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
 * A missing temp file or history file at the final step means someone took them while this writer was
 * paused: the attempt is abandoned (null) and the caller retries under a fresh lock.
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
    if (errorCode(error) === "ENOENT") return null;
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
