import { execFile, execSync, spawn, spawnSync, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { shortHash } from "../src/history/identity.js";
import { appendHistoryItem, readHistoryFile, reclaimLock, withHistoryLock } from "../src/history/store.js";

const pexec = promisify(execFile);

/** A parent that starts its child and never waits for it, so the child stays a zombie once it dies. */
const ZOMBIE_PARENT = "import subprocess, sys, time\nsubprocess.Popen(sys.argv[1:])\ntime.sleep(60)\n";
const hasPython = spawnSync("python3", ["-I", "-c", "pass"]).status === 0;
const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..");
const builtStore = pathToFileURL(path.join(repoRoot, "dist", "history", "store.js")).href;

let scratch = "";
let scripts = "";
const itemSchema = z.object({ tag: z.string(), i: z.number() });
const tagSchema = z.array(z.object({ tag: z.string() }));

beforeAll(() => {
  if (!fs.existsSync(path.join(repoRoot, "dist", "history", "store.js"))) execSync("pnpm build", { cwd: repoRoot, stdio: "inherit" });
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), "cbi-hist-store-"));
  scripts = fs.mkdtempSync(path.join(os.tmpdir(), "cbi-hist-store-scripts-"));
  fs.writeFileSync(
    path.join(scripts, "writer.mjs"),
    `import { appendHistoryItem } from ${JSON.stringify(builtStore)};
const [file, tag, count, pad, timeout] = process.argv.slice(2);
const options = timeout ? { lockTimeoutMs: Number(timeout) } : {};
for (let i = 0; i < Number(count); i++) appendHistoryItem(file, { tag, i, pad: "x".repeat(Number(pad ?? 0)) }, options);
`,
  );
  fs.writeFileSync(
    path.join(scripts, "holder.mjs"),
    `import { withHistoryLock } from ${JSON.stringify(builtStore)};
const [file, ms] = process.argv.slice(2);
withHistoryLock(file, () => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Number(ms)); });
`,
  );
  fs.writeFileSync(
    path.join(scripts, "dies-holding.mjs"),
    `import fs from "node:fs";
import { withHistoryLock } from ${JSON.stringify(builtStore)};
const [file, mode] = process.argv.slice(2);
if (mode === "legacy") {
  fs.writeFileSync(file + ".lock", String(process.pid) + "\\n", { flag: "wx" });
  process.kill(process.pid, "SIGKILL");
} else {
  withHistoryLock(file, () => { process.kill(process.pid, "SIGKILL"); });
}
`,
  );
}, 120_000);

afterAll(() => {
  fs.rmSync(scratch, { recursive: true, force: true });
  fs.rmSync(scripts, { recursive: true, force: true });
});

function freshDir(name: string): string {
  const dir = path.join(scratch, name);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function leftovers(dir: string): string[] {
  return fs.readdirSync(dir).filter((entry) => entry.endsWith(".lock") || entry.endsWith(".tmp") || entry.includes(".reclaimed-"));
}

function hasTemp(dir: string): boolean {
  return fs.readdirSync(dir).some((name) => name.endsWith(".tmp"));
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error("expected a value");
  return value;
}

function failure(action: () => unknown): string {
  try {
    action();
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error("expected the call to throw");
}

function tagsOf(file: string): string[] {
  return tagSchema.parse(readHistoryFile(file).items).map((item) => item.tag);
}

function exitOf(child: ChildProcess): Promise<number | null> {
  return new Promise((resolve) => {
    child.on("exit", (code) => {
      resolve(code);
    });
  });
}

/** The state letter Linux reports for `pid` (R, S, T, Z...), or an empty string when there is no such process. */
function processState(pid: number): string {
  try {
    const stat = fs.readFileSync(`/proc/${String(pid)}/stat`, "utf-8");
    return stat.charAt(stat.lastIndexOf(")") + 2);
  } catch {
    return "";
  }
}

/** A pid that belonged to a process which has already exited and been reaped. */
async function deadPid(): Promise<number> {
  const child = spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
  const pid = must(child.pid);
  await exitOf(child);
  return pid;
}

/** Start a writer whose item is large, and return once its temp file shows it is in the middle of writing. */
async function startSlowWriter(dir: string, file: string, tag: string): Promise<{ child: ChildProcess; exited: Promise<number | null> }> {
  const child = spawn("node", [path.join(scripts, "writer.mjs"), file, tag, "1", "40000000"], { stdio: "ignore" });
  const exited = exitOf(child);
  for (let i = 0; i < 5000 && !hasTemp(dir); i++) await wait(2);
  expect(hasTemp(dir)).toBe(true);
  return { child, exited };
}

describe("history store: atomic writes", () => {
  it("replaces the file in one step and leaves no temp file or lock behind", () => {
    const dir = freshDir("atomic");
    const file = path.join(dir, "history.json");
    appendHistoryItem(file, 1);
    appendHistoryItem(file, 2);
    expect(fs.readFileSync(file, "utf-8")).toBe("[1,2]\n");
    expect(fs.readdirSync(dir)).toEqual(["history.json"]);
  });

  it("leaves the target and the directory untouched when the final step fails", () => {
    const dir = freshDir("rename-fails");
    const target = path.join(dir, "history.json");
    fs.mkdirSync(path.join(target, "keep"), { recursive: true });
    expect(() => appendHistoryItem(target, 1)).toThrow();
    expect(fs.readdirSync(dir)).toEqual(["history.json"]);
    expect(fs.readdirSync(target)).toEqual(["keep"]);
  });
});

describe("history store: appending", () => {
  it("creates the directory, keeps items it does not understand, and appends", () => {
    const file = path.join(freshDir("append"), "nested", "history.json");
    expect(appendHistoryItem(file, { tag: "a", i: 0 })).toEqual({ movedAside: null });
    fs.writeFileSync(file, JSON.stringify([{ keep: "me" }, 7, { tag: "a", i: 0 }]));
    appendHistoryItem(file, { tag: "a", i: 1 });
    expect(readHistoryFile(file)).toEqual({ items: [{ keep: "me" }, 7, { tag: "a", i: 0 }, { tag: "a", i: 1 }], problem: null });
    expect(leftovers(path.dirname(file))).toEqual([]);
  });

  it("writes compact JSON on one line, so a long history does not carry indentation", () => {
    const file = path.join(freshDir("compact"), "history.json");
    appendHistoryItem(file, { tag: "a", i: 0, nested: { deep: [1, 2] } });
    appendHistoryItem(file, { tag: "a", i: 1 });
    expect(fs.readFileSync(file, "utf-8")).toBe(`${JSON.stringify([{ tag: "a", i: 0, nested: { deep: [1, 2] } }, { tag: "a", i: 1 }])}\n`);
  });

  it("moves invalid content aside instead of overwriting it, for invalid JSON and for a non-array", () => {
    const dir = freshDir("corrupt");
    const file = path.join(dir, "history.json");
    for (const [content, problem] of [["{ nope", "not valid JSON"], ['{"a":1}', "not a JSON array"]] as const) {
      fs.writeFileSync(file, content);
      expect(readHistoryFile(file)).toEqual({ items: [], problem });
      const { movedAside } = appendHistoryItem(file, { tag: "fresh", i: 0 });
      expect(fs.readFileSync(must(movedAside), "utf-8")).toBe(content);
      expect(readHistoryFile(file).items).toEqual([{ tag: "fresh", i: 0 }]);
    }
    expect(fs.readdirSync(dir).filter((name) => name.includes(".corrupt-"))).toHaveLength(2);
  });

  it("fails clearly, without touching anything, when the history path cannot be read", () => {
    const dir = freshDir("unreadable");
    const file = path.join(dir, "history.json");
    fs.mkdirSync(file);
    expect(() => appendHistoryItem(file, { tag: "x", i: 0 })).toThrow(/cannot read .*history\.json: EISDIR/);
    expect(fs.statSync(file).isDirectory()).toBe(true);
    expect(leftovers(dir)).toEqual([]);
  });
});

describe("history store: lock ownership", () => {
  it("does not remove a lock that a successor took while the action was running", () => {
    const file = path.join(freshDir("replaced-lock"), "history.json");
    const lock = `${file}.lock`;
    const successor = JSON.stringify({ token: "successor", pid: process.pid, host: "elsewhere" });
    withHistoryLock(file, () => {
      fs.rmSync(lock);
      fs.writeFileSync(lock, successor);
    });
    expect(fs.readFileSync(lock, "utf-8")).toBe(successor);
  });

  it("removes its own lock when the action throws", () => {
    const dir = freshDir("action-throws");
    const file = path.join(dir, "history.json");
    expect(() =>
      withHistoryLock(file, () => {
        throw new Error("boom");
      }),
    ).toThrow("boom");
    expect(leftovers(dir)).toEqual([]);
  });

  it("refreshes the lock's heartbeat while held, and reports once the lock is no longer its own", () => {
    const file = path.join(freshDir("heartbeat"), "history.json");
    const lock = `${file}.lock`;
    withHistoryLock(file, (held) => {
      const old = new Date(Date.now() - 300_000);
      fs.utimesSync(lock, old, old);
      expect(held.heartbeat()).toBe(true);
      expect(Date.now() - fs.statSync(lock).mtimeMs).toBeLessThan(10_000);
      expect(held.isHeld()).toBe(true);
      fs.rmSync(lock);
      expect(held.heartbeat()).toBe(false);
      expect(held.isHeld()).toBe(false);
    });
  });

  it("keeps the lock's heartbeat fresh while a long write is in progress", async () => {
    const dir = freshDir("heartbeat-write");
    const file = path.join(dir, "history.json");
    const lock = `${file}.lock`;
    const { child, exited } = await startSlowWriter(dir, file, "slow");
    child.kill("SIGSTOP");
    const old = new Date(Date.now() - 300_000);
    fs.utimesSync(lock, old, old);
    expect(Date.now() - fs.statSync(lock).mtimeMs).toBeGreaterThan(250_000);
    child.kill("SIGCONT");
    let refreshed = false;
    for (let i = 0; i < 500 && !refreshed && fs.existsSync(lock); i++) {
      refreshed = Date.now() - fs.statSync(lock).mtimeMs < 20_000;
      if (!refreshed) await wait(2);
    }
    expect(await exited).toBe(0);
    expect(refreshed).toBe(true);
  }, 120_000);
});

describe("history store: taking over a lock", () => {
  it("takes over only the lock it judged, and puts back one that was refreshed or replaced since", () => {
    const dir = freshDir("reclaim-recheck");
    const lock = path.join(dir, "history.json.lock");
    const judgedAt = new Date(Math.floor(Date.now() / 1000) * 1000 - 3_600_000);
    const write = (text: string): void => {
      fs.writeFileSync(lock, text);
      fs.utimesSync(lock, judgedAt, judgedAt);
    };
    write("owner-one");
    const judged = { text: "owner-one", mtimeMs: fs.statSync(lock).mtimeMs };

    const now = new Date();
    fs.utimesSync(lock, now, now);
    expect(reclaimLock(lock, judged)).toBe(false);
    expect(fs.readFileSync(lock, "utf-8")).toBe("owner-one");

    write("owner-two");
    expect(reclaimLock(lock, judged)).toBe(false);
    expect(fs.readFileSync(lock, "utf-8")).toBe("owner-two");

    write("owner-one");
    expect(reclaimLock(lock, judged)).toBe(true);
    expect(fs.existsSync(lock)).toBe(false);
    expect(leftovers(dir)).toEqual([]);
    expect(reclaimLock(lock, judged)).toBe(false);
  });
});

describe("history store: concurrent writers", () => {
  it("keeps every entry when several processes append at the same time", async () => {
    const dir = freshDir("concurrent");
    const file = path.join(dir, "history.json");
    const tags = ["p0", "p1", "p2", "p3", "p4", "p5", "p6", "p7"];
    await Promise.all(tags.map((tag) => pexec("node", [path.join(scripts, "writer.mjs"), file, tag, "6", "0"])));
    const items = z.array(itemSchema).parse(readHistoryFile(file).items);
    expect(items).toHaveLength(48);
    for (const tag of tags) expect(items.filter((item) => item.tag === tag).map((item) => item.i)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(leftovers(dir)).toEqual([]);
  }, 120_000);

  it("waits for a lock another live process holds, then appends", async () => {
    const dir = freshDir("held-lock");
    const file = path.join(dir, "history.json");
    const lock = `${file}.lock`;
    const holder = spawn("node", [path.join(scripts, "holder.mjs"), file, "1500"], { stdio: "ignore" });
    const exited = exitOf(holder);
    for (let i = 0; i < 500 && !fs.existsSync(lock); i++) await wait(10);
    expect(fs.existsSync(lock)).toBe(true);
    const started = Date.now();
    appendHistoryItem(file, { tag: "late", i: 0 });
    expect(Date.now() - started).toBeGreaterThanOrEqual(300);
    expect(readHistoryFile(file).items).toEqual([{ tag: "late", i: 0 }]);
    expect(leftovers(dir)).toEqual([]);
    await exited;
  }, 60_000);

  it("reclaims the lock of a dead writer at once and clears its temp files, but keeps the temp file of any live writer however old it is", async () => {
    const dir = freshDir("stale");
    const file = path.join(dir, "history.json");
    fs.writeFileSync(file, JSON.stringify([{ tag: "old", i: 0 }]));
    const gone = await deadPid();
    fs.writeFileSync(`${file}.lock`, `${String(gone)}\n`);
    fs.writeFileSync(`${file}.${String(gone)}.aaaa.tmp`, '[{"partial":');
    const base = path.basename(file);
    const live = `${base}.${String(process.pid)}.bbbb.tmp`;
    const silent = `${base}.${String(process.pid)}.cccc.tmp`;
    const unowned = `${base}.nobody.tmp`;
    const unownedLongAgo = `${base}.nobody-long-ago.tmp`;
    for (const name of [live, silent, unowned, unownedLongAgo]) fs.writeFileSync(path.join(dir, name), '[{"in":"flight"');
    const longAgo = new Date(Date.now() - 3_600_000);
    for (const name of [silent, unownedLongAgo]) fs.utimesSync(path.join(dir, name), longAgo, longAgo);
    const started = Date.now();
    appendHistoryItem(file, { tag: "new", i: 0 });
    expect(Date.now() - started).toBeLessThan(5000);
    expect(readHistoryFile(file).items).toEqual([{ tag: "old", i: 0 }, { tag: "new", i: 0 }]);
    expect(new Set(leftovers(dir))).toEqual(new Set([live, silent, unowned]));
  });

  it("never takes a lock it cannot prove abandoned, says why it gave up, and writes nothing", async () => {
    const dir = freshDir("diagnostics");
    const file = path.join(dir, "history.json");
    const holder = spawn("node", [path.join(scripts, "holder.mjs"), file, "4000"], { stdio: "ignore" });
    const exited = exitOf(holder);
    for (let i = 0; i < 500 && !fs.existsSync(`${file}.lock`); i++) await wait(10);
    const message = failure(() => appendHistoryItem(file, { tag: "x", i: 0 }, { lockTimeoutMs: 600 }));
    expect(message).toContain("history is locked");
    expect(message).toContain(`held by pid ${String(holder.pid)} (running`);
    expect(message).toContain("wrote nothing");
    expect(fs.existsSync(file)).toBe(false);
    expect(hasTemp(dir)).toBe(false);
    await exited;
    appendHistoryItem(file, { tag: "after", i: 0 });
    expect(tagsOf(file)).toEqual(["after"]);
  }, 60_000);

  it("keeps the lock of an unreadable owner or another host until it has been silent for a long time", () => {
    const cases = [
      { name: "unreadable", text: "not a lock", why: "its owner cannot be read", silentMs: 30_000 },
      { name: "elsewhere", text: JSON.stringify({ token: "t", pid: 1, host: "feedfacefeed" }), why: "another host", silentMs: 660_000 },
    ];
    for (const { name, text, why, silentMs } of cases) {
      const dir = freshDir(`lock-${name}`);
      const file = path.join(dir, "history.json");
      fs.writeFileSync(`${file}.lock`, text);
      expect(failure(() => appendHistoryItem(file, { tag: "x", i: 0 }, { lockTimeoutMs: 300 }))).toContain(why);
      const old = new Date(Date.now() - silentMs);
      fs.utimesSync(`${file}.lock`, old, old);
      appendHistoryItem(file, { tag: "y", i: 0 }, { lockTimeoutMs: 2000 });
      expect(tagsOf(file)).toEqual(["y"]);
      expect(leftovers(dir)).toEqual([]);
    }
  });

  it("does not trust a pid from a lock that names only the host, because another pid namespace can reuse it", () => {
    const namespaced = fs.existsSync("/proc/self/ns/pid");
    const dir = freshDir("lock-host-only");
    const file = path.join(dir, "history.json");
    const lock = `${file}.lock`;
    fs.writeFileSync(lock, JSON.stringify({ token: "t", pid: process.pid, host: shortHash(os.hostname(), 12) }));

    const message = failure(() => appendHistoryItem(file, { tag: "x", i: 0 }, { lockTimeoutMs: 300 }));
    expect(message).toContain(namespaced ? "another host" : `held by pid ${String(process.pid)} (running`);
    expect(fs.existsSync(lock)).toBe(true);
    if (!namespaced) return;

    const old = new Date(Date.now() - 660_000);
    fs.utimesSync(lock, old, old);
    appendHistoryItem(file, { tag: "y", i: 0 }, { lockTimeoutMs: 2000 });
    expect(tagsOf(file)).toEqual(["y"]);
    expect(leftovers(dir)).toEqual([]);
  });

  it("never takes the lock of a running holder however long its heartbeat has been silent, and leaves that lock as it was", async () => {
    const dir = freshDir("silent-live");
    const file = path.join(dir, "history.json");
    const lock = `${file}.lock`;
    const holder = spawn("node", [path.join(scripts, "holder.mjs"), file, "2500"], { stdio: "ignore" });
    const exited = exitOf(holder);
    for (let i = 0; i < 500 && !fs.existsSync(lock); i++) await wait(10);
    const before = fs.readFileSync(lock, "utf-8");
    const longAgo = new Date(Date.now() - 3_600_000);
    fs.utimesSync(lock, longAgo, longAgo);

    const message = failure(() => appendHistoryItem(file, { tag: "x", i: 0 }, { lockTimeoutMs: 800 }));
    expect(message).toContain(`held by pid ${String(holder.pid)} (running`);
    expect(message).toContain("wrote nothing");
    expect(fs.readFileSync(lock, "utf-8")).toBe(before);
    expect(fs.existsSync(file)).toBe(false);

    await exited;
    expect(fs.existsSync(lock)).toBe(false);
    appendHistoryItem(file, { tag: "after", i: 0 });
    expect(tagsOf(file)).toEqual(["after"]);
  }, 60_000);

  it.runIf(process.platform === "linux")("treats a lock whose pid now belongs to a different process as abandoned, and the old holder's release leaves the new lock alone", async () => {
    const dir = freshDir("pid-reused");
    const file = path.join(dir, "history.json");
    const lock = `${file}.lock`;
    const holder = spawn("node", [path.join(scripts, "holder.mjs"), file, "2500"], { stdio: "ignore" });
    const exited = exitOf(holder);
    for (let i = 0; i < 500 && !fs.existsSync(lock); i++) await wait(10);
    const recorded = z.object({ token: z.string(), pid: z.number(), host: z.string(), start: z.string().optional() }).parse(JSON.parse(fs.readFileSync(lock, "utf-8")));
    expect(recorded.pid).toBe(holder.pid);
    fs.writeFileSync(lock, JSON.stringify({ ...recorded, start: String(Number(recorded.start ?? "0") + 1) }));

    const started = Date.now();
    appendHistoryItem(file, { tag: "taken-over", i: 0 }, { lockTimeoutMs: 2000 });
    expect(Date.now() - started).toBeLessThan(1500);
    expect(recorded.start).toMatch(/^\d+$/);
    const successor = JSON.stringify({ token: "successor", pid: must(holder.pid), host: "elsewhere" });
    fs.writeFileSync(lock, successor);
    await exited;
    expect(fs.readFileSync(lock, "utf-8")).toBe(successor);
    expect(tagsOf(file)).toEqual(["taken-over"]);
  }, 60_000);

  it.runIf(process.platform === "linux" && hasPython)("reclaims at once the lock of a holder that was killed and not yet reaped", async () => {
    const dir = freshDir("zombie");
    const file = path.join(dir, "history.json");
    const lock = `${file}.lock`;
    const parent = spawn("python3", ["-I", "-c", ZOMBIE_PARENT, process.execPath, path.join(scripts, "dies-holding.mjs"), file, "real"], { stdio: "ignore" });
    try {
      let state = "";
      for (let i = 0; i < 1000 && state !== "Z"; i++) {
        await wait(10);
        state = fs.existsSync(lock) ? processState(z.object({ pid: z.number() }).parse(JSON.parse(fs.readFileSync(lock, "utf-8"))).pid) : "";
      }
      expect(state).toBe("Z");
      const started = Date.now();
      appendHistoryItem(file, { tag: "after-zombie", i: 0 }, { lockTimeoutMs: 3000 });
      expect(Date.now() - started).toBeLessThan(2000);
      expect(tagsOf(file)).toEqual(["after-zombie"]);
      expect(leftovers(dir)).toEqual([]);
    } finally {
      parent.kill("SIGKILL");
    }
  }, 60_000);

  it("reclaims a dead holder's lock whatever its mtime says, and never prints a negative age for a running one", async () => {
    const dir = freshDir("future-mtime");
    const file = path.join(dir, "history.json");
    const lock = `${file}.lock`;
    const future = new Date(Date.now() + 3_600_000);

    fs.writeFileSync(lock, `${String(await deadPid())}\n`);
    fs.utimesSync(lock, future, future);
    appendHistoryItem(file, { tag: "after-dead", i: 0 }, { lockTimeoutMs: 2000 });
    expect(tagsOf(file)).toEqual(["after-dead"]);

    fs.writeFileSync(lock, `${String(process.pid)}\n`);
    fs.utimesSync(lock, future, future);
    const message = failure(() => appendHistoryItem(file, { tag: "x", i: 0 }, { lockTimeoutMs: 300 }));
    expect(message).toContain(`held by pid ${String(process.pid)} (running, last heartbeat 0s ago)`);
    expect(message).not.toMatch(/heartbeat -\d/);
    fs.rmSync(lock);
  });

  it("does not take over a lock from a live writer that is paused for an hour, says who holds it, and loses neither entry", async () => {
    const dir = freshDir("paused");
    const file = path.join(dir, "history.json");
    const lock = `${file}.lock`;
    fs.writeFileSync(file, JSON.stringify([{ tag: "before", i: 0 }]));
    const paused = await startSlowWriter(dir, file, "paused");
    paused.child.kill("SIGSTOP");
    const hourAgo = new Date(Date.now() - 3_600_000);
    fs.utimesSync(lock, hourAgo, hourAgo);
    for (const name of fs.readdirSync(dir).filter((entry) => entry.endsWith(".tmp"))) fs.utimesSync(path.join(dir, name), hourAgo, hourAgo);
    const heldBy = fs.readFileSync(lock, "utf-8");

    const message = failure(() => appendHistoryItem(file, { tag: "impatient", i: 0 }, { lockTimeoutMs: 1500 }));
    expect(message).toContain(`held by pid ${String(paused.child.pid)} (running`);
    expect(message).toContain("wrote nothing");
    expect(fs.readFileSync(lock, "utf-8")).toBe(heldBy);
    expect(tagsOf(file)).toEqual(["before"]);

    const contender = spawn("node", [path.join(scripts, "writer.mjs"), file, "contender", "1", "0", "90000"], { stdio: "ignore" });
    const contenderExit = exitOf(contender);
    await wait(2500);
    expect(fs.readFileSync(lock, "utf-8")).toBe(heldBy);
    expect(tagsOf(file)).toEqual(["before"]);

    paused.child.kill("SIGCONT");
    expect(await contenderExit).toBe(0);
    expect(await paused.exited).toBe(0);
    expect(tagsOf(file)).toEqual(["before", "paused", "contender"]);
    expect(leftovers(dir)).toEqual([]);
  }, 180_000);

  it("retries instead of overwriting when its lock was removed while it was paused, and a cleanup by the other writer leaves its temp file alone", async () => {
    const dir = freshDir("lost-lock");
    const file = path.join(dir, "history.json");
    fs.writeFileSync(file, JSON.stringify([{ tag: "before", i: 0 }]));
    const paused = await startSlowWriter(dir, file, "paused");
    paused.child.kill("SIGSTOP");
    expect(tagsOf(file)).toEqual(["before"]);
    const hourAgo = new Date(Date.now() - 3_600_000);
    for (const name of fs.readdirSync(dir).filter((entry) => entry.endsWith(".tmp"))) fs.utimesSync(path.join(dir, name), hourAgo, hourAgo);
    fs.rmSync(`${file}.lock`);
    appendHistoryItem(file, { tag: "other", i: 0 });
    expect(hasTemp(dir)).toBe(true);
    paused.child.kill("SIGCONT");
    expect(await paused.exited).toBe(0);
    expect(tagsOf(file)).toEqual(["before", "other", "paused"]);
    expect(leftovers(dir)).toEqual([]);
  }, 180_000);

  it("retries under a fresh lock, and does not fail, when its temp file is gone at the final rename", async () => {
    const dir = freshDir("temp-vanished");
    const file = path.join(dir, "history.json");
    fs.writeFileSync(file, JSON.stringify([{ tag: "before", i: 0 }]));
    const paused = await startSlowWriter(dir, file, "paused");
    paused.child.kill("SIGSTOP");
    for (const name of fs.readdirSync(dir).filter((entry) => entry.endsWith(".tmp"))) fs.rmSync(path.join(dir, name));
    paused.child.kill("SIGCONT");
    expect(await paused.exited).toBe(0);
    expect(tagsOf(file)).toEqual(["before", "paused"]);
    expect(leftovers(dir)).toEqual([]);
  }, 180_000);

  it("recovers from a writer killed holding the lock without waiting for the lock to age, and keeps history intact", async () => {
    const dir = freshDir("killed");
    const file = path.join(dir, "history.json");
    fs.writeFileSync(file, `${JSON.stringify([{ tag: "before", i: 0 }])}\n`);

    const doomed = await startSlowWriter(dir, file, "doomed");
    doomed.child.kill("SIGKILL");
    await doomed.exited;
    expect(fs.existsSync(`${file}.lock`)).toBe(true);

    const after = readHistoryFile(file);
    expect(after.problem).toBeNull();
    const tags = tagSchema.parse(after.items).map((item) => item.tag);
    expect(tags[0]).toBe("before");
    expect(tags.length === 1 || (tags.length === 2 && tags[1] === "doomed")).toBe(true);

    const started = Date.now();
    appendHistoryItem(file, { tag: "after", i: 0 });
    expect(Date.now() - started).toBeLessThan(8000);
    const finalTags = tagsOf(file);
    expect(finalTags[0]).toBe("before");
    expect(finalTags.at(-1)).toBe("after");
    expect(leftovers(dir)).toEqual([]);
  }, 120_000);

  it.each(["legacy", "real"] as const)("lets several contenders recover from a dead holder (%s lock) at once without losing an entry", async (mode) => {
    const dir = freshDir(`dead-${mode}`);
    const file = path.join(dir, "history.json");
    const dying = spawn("node", [path.join(scripts, "dies-holding.mjs"), file, mode], { stdio: "ignore" });
    await exitOf(dying);
    expect(fs.existsSync(`${file}.lock`)).toBe(true);
    const started = Date.now();
    const tags = ["c0", "c1", "c2", "c3"];
    await Promise.all(tags.map((tag) => pexec("node", [path.join(scripts, "writer.mjs"), file, tag, "3", "0"])));
    expect(Date.now() - started).toBeLessThan(8000);
    const items = z.array(itemSchema).parse(readHistoryFile(file).items);
    expect(items).toHaveLength(12);
    for (const tag of tags) expect(items.filter((item) => item.tag === tag).map((item) => item.i)).toEqual([0, 1, 2]);
    expect(leftovers(dir)).toEqual([]);
  }, 120_000);
});
