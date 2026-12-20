import { execFile, execSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { appendHistoryItem, readHistoryFile, writeFileAtomic } from "../src/history/store.js";

const pexec = promisify(execFile);
const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..");
const builtStore = pathToFileURL(path.join(repoRoot, "dist", "history", "store.js")).href;

let scratch = "";
let scripts = "";
const itemSchema = z.object({ tag: z.string(), i: z.number() });

beforeAll(() => {
  if (!fs.existsSync(path.join(repoRoot, "dist", "history", "store.js"))) execSync("pnpm build", { cwd: repoRoot, stdio: "inherit" });
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), "cbi-hist-store-"));
  scripts = fs.mkdtempSync(path.join(os.tmpdir(), "cbi-hist-store-scripts-"));
  fs.writeFileSync(
    path.join(scripts, "writer.mjs"),
    `import { appendHistoryItem } from ${JSON.stringify(builtStore)};
const [file, tag, count, pad] = process.argv.slice(2);
for (let i = 0; i < Number(count); i++) appendHistoryItem(file, { tag, i, pad: "x".repeat(Number(pad ?? 0)) });
`,
  );
  fs.writeFileSync(
    path.join(scripts, "holder.mjs"),
    `import fs from "node:fs";
const [lock, ms] = process.argv.slice(2);
fs.writeFileSync(lock, String(process.pid) + "\\n", { flag: "wx" });
setTimeout(() => { fs.rmSync(lock, { force: true }); }, Number(ms));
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
  return fs.readdirSync(dir).filter((entry) => entry.endsWith(".lock") || entry.endsWith(".tmp"));
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe("history store: atomic writes", () => {
  it("replaces the file in one step and leaves no temp file", () => {
    const dir = freshDir("atomic");
    const file = path.join(dir, "history.json");
    writeFileAtomic(file, "[1]\n");
    writeFileAtomic(file, "[1,2]\n");
    expect(fs.readFileSync(file, "utf-8")).toBe("[1,2]\n");
    expect(fs.readdirSync(dir)).toEqual(["history.json"]);
  });

  it("leaves the target and the directory untouched when the final rename fails", () => {
    const dir = freshDir("rename-fails");
    const target = path.join(dir, "history.json");
    fs.mkdirSync(path.join(target, "keep"), { recursive: true });
    expect(() => {
      writeFileAtomic(target, "[1]\n");
    }).toThrow();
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

function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error("expected a value");
  return value;
}

describe("history store: concurrent writers", () => {
  it("keeps every entry when several processes append at the same time", async () => {
    const dir = freshDir("concurrent");
    const file = path.join(dir, "history.json");
    const tags = ["p0", "p1", "p2", "p3", "p4", "p5"];
    await Promise.all(tags.map((tag) => pexec("node", [path.join(scripts, "writer.mjs"), file, tag, "8", "0"])));
    const items = z.array(itemSchema).parse(readHistoryFile(file).items);
    expect(items).toHaveLength(48);
    for (const tag of tags) expect(items.filter((item) => item.tag === tag).map((item) => item.i)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect(leftovers(dir)).toEqual([]);
  }, 120_000);

  it("waits for a lock another process holds, then appends", async () => {
    const dir = freshDir("held-lock");
    const file = path.join(dir, "history.json");
    const lock = `${file}.lock`;
    const holder = spawn("node", [path.join(scripts, "holder.mjs"), lock, "600"], { stdio: "ignore" });
    for (let i = 0; i < 200 && !fs.existsSync(lock); i++) await wait(10);
    expect(fs.existsSync(lock)).toBe(true);
    const started = Date.now();
    appendHistoryItem(file, { tag: "late", i: 0 });
    expect(Date.now() - started).toBeGreaterThanOrEqual(300);
    expect(readHistoryFile(file).items).toEqual([{ tag: "late", i: 0 }]);
    expect(leftovers(dir)).toEqual([]);
    await new Promise((resolve) => holder.on("exit", resolve));
  }, 60_000);

  it("reclaims a stale lock and stale temp files left by a dead writer, and ignores a fresh temp", () => {
    const dir = freshDir("stale");
    const file = path.join(dir, "history.json");
    fs.writeFileSync(file, JSON.stringify([{ tag: "old", i: 0 }]));
    const old = new Date(Date.now() - 120_000);
    fs.writeFileSync(`${file}.lock`, "99999\n");
    fs.utimesSync(`${file}.lock`, old, old);
    fs.writeFileSync(`${file}.99999.aaaa.tmp`, '[{"partial":');
    fs.utimesSync(`${file}.99999.aaaa.tmp`, old, old);
    fs.writeFileSync(`${file}.88888.bbbb.tmp`, '[{"in":"flight"');
    appendHistoryItem(file, { tag: "new", i: 0 });
    expect(readHistoryFile(file).items).toEqual([{ tag: "old", i: 0 }, { tag: "new", i: 0 }]);
    expect(leftovers(dir)).toEqual([`${path.basename(file)}.88888.bbbb.tmp`]);
  });

  it("leaves history intact when a writer is killed mid-write, and recovers once the dead lock goes stale", async () => {
    const dir = freshDir("killed");
    const file = path.join(dir, "history.json");
    const original = JSON.stringify([{ tag: "before", i: 0 }], null, 2);
    fs.writeFileSync(file, `${original}\n`);

    const writer = spawn("node", [path.join(scripts, "writer.mjs"), file, "doomed", "1", "40000000"], { stdio: "ignore" });
    const exited = new Promise((resolve) => writer.on("exit", resolve));
    for (let i = 0; i < 2000 && !fs.readdirSync(dir).some((name) => name.endsWith(".tmp")); i++) await wait(2);
    const sawTemp = fs.readdirSync(dir).some((name) => name.endsWith(".tmp"));
    writer.kill("SIGKILL");
    await exited;
    expect(sawTemp).toBe(true);

    const after = readHistoryFile(file);
    expect(after.problem).toBeNull();
    const tags = z.array(z.object({ tag: z.string() })).parse(after.items).map((item) => item.tag);
    expect(tags[0]).toBe("before");
    expect(tags.length === 1 || (tags.length === 2 && tags[1] === "doomed")).toBe(true);

    const lock = `${file}.lock`;
    if (fs.existsSync(lock)) {
      const old = new Date(Date.now() - 120_000);
      fs.utimesSync(lock, old, old);
    }
    for (const name of fs.readdirSync(dir).filter((entry) => entry.endsWith(".tmp"))) {
      const old = new Date(Date.now() - 120_000);
      fs.utimesSync(path.join(dir, name), old, old);
    }
    appendHistoryItem(file, { tag: "after", i: 0 });
    const finalTags = z.array(z.object({ tag: z.string() })).parse(readHistoryFile(file).items).map((item) => item.tag);
    expect(finalTags[0]).toBe("before");
    expect(finalTags.at(-1)).toBe("after");
    expect(leftovers(dir)).toEqual([]);
  }, 120_000);
});
