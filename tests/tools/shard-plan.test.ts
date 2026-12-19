import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createVitest } from "vitest/node";
import { afterEach, describe, expect, it, vi } from "vitest";
import config from "../../vitest.config.js";
import {
  DURATIONS_FILE,
  MIN_WEIGHT,
  durationsFromReport,
  loadDurations,
  main,
  planShards,
  relativeKey,
  shardSpecs,
} from "../../tools/shard-plan.mjs";

const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../tools/shard-plan.mjs");
const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cbi-shard-plan-"));
  tempDirs.push(dir);
  return dir;
}

function capture(): { io: { stdout: { write: (t: string) => void }; stderr: { write: (t: string) => void } }; out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  return { io: { stdout: { write: (t) => out.push(t) }, stderr: { write: (t) => err.push(t) } }, out, err };
}

const sum = (files: string[], weights: Record<string, number>): number => files.reduce((total, file) => total + (weights[file] ?? 0), 0);

describe("planShards", () => {
  it("balances total weight instead of file count, longest file first", () => {
    const weights = { "a.ts": 10, "b.ts": 6, "c.ts": 5, "d.ts": 4, "e.ts": 1 };
    const shards = planShards(Object.keys(weights), weights, 2);
    expect(shards).toEqual([["a.ts", "d.ts"], ["b.ts", "c.ts", "e.ts"]]);
    expect(shards.map((files) => sum(files, weights))).toEqual([14, 12]);
  });

  it("partitions every file exactly once and is deterministic for any input order", () => {
    const files = Array.from({ length: 23 }, (_, i) => `t${String(i).padStart(2, "0")}.ts`);
    const weights = Object.fromEntries(files.map((file, i) => [file, (i * 7) % 11]));
    const shards = planShards(files, weights, 4);
    expect(shards.flat().sort()).toEqual(files);
    expect(planShards([...files].reverse(), weights, 4)).toEqual(shards);
    expect(planShards([...files, files[0]], weights, 4)).toEqual(shards);
  });

  it("weighs unknown files at the median of the known weights", () => {
    expect(planShards(["x.ts", "a.ts", "b.ts", "c.ts"], { "a.ts": 1, "b.ts": 3, "c.ts": 9 }, 2)).toEqual([["c.ts"], ["a.ts", "b.ts", "x.ts"]]);
    expect(planShards(["x.ts", "a.ts", "b.ts"], { "a.ts": 2, "b.ts": 4 }, 2)).toEqual([["b.ts"], ["a.ts", "x.ts"]]);
    expect(planShards(["b.ts", "a.ts", "c.ts"], {}, 2)).toEqual([["a.ts", "c.ts"], ["b.ts"]]);
  });

  it("spreads files that recorded 0 s instead of piling them on the first shard", () => {
    const files = Array.from({ length: 8 }, (_, i) => `z${String(i)}.ts`);
    const zeros = Object.fromEntries(files.map((file) => [file, 0]));
    expect(MIN_WEIGHT).toBe(0.1);
    expect(planShards(files, zeros, 4)).toEqual([
      ["z0.ts", "z4.ts"],
      ["z1.ts", "z5.ts"],
      ["z2.ts", "z6.ts"],
      ["z3.ts", "z7.ts"],
    ]);
    expect(planShards(["a.ts", ...files.slice(0, 3)], { ...zeros, "a.ts": 0.3 }, 2)).toEqual([["a.ts"], ["z0.ts", "z1.ts", "z2.ts"]]);
  });

  it("leaves extra shards empty and rejects a non-positive or fractional count", () => {
    expect(planShards(["a.ts"], {}, 3)).toEqual([["a.ts"], [], []]);
    expect(() => planShards(["a.ts"], {}, 0)).toThrow("shard count must be a positive integer, got 0");
    expect(() => planShards(["a.ts"], {}, 1.5)).toThrow("got 1.5");
  });
});

describe("shardSpecs", () => {
  it("returns the specs of one shard, keyed by repository-relative path", () => {
    const root = path.join(os.tmpdir(), "repo");
    const specs = ["src/a.test.ts", "src/b.test.ts", "tests/c.test.ts"].map((rel) => ({ moduleId: path.join(root, rel) }));
    const weights = { "src/a.test.ts": 9, "src/b.test.ts": 5, "tests/c.test.ts": 4 };
    expect(shardSpecs(specs, { root, weights, index: 1, count: 2 })).toEqual([specs[0]]);
    expect(shardSpecs(specs, { root, weights, index: 2, count: 2 })).toEqual([specs[1], specs[2]]);
    expect(relativeKey(root, specs[2].moduleId)).toBe("tests/c.test.ts");
  });
});

describe("test-durations.json", () => {
  it("maps repository-relative test paths to non-negative seconds", () => {
    for (const [file, seconds] of Object.entries(loadDurations())) {
      expect(file).toMatch(/^(src|tests)\/.+\.test\.ts$/);
      expect(seconds).toBeGreaterThanOrEqual(0);
    }
  });
});

describe("vitest.config.ts sequencer", () => {
  it("shards a real vitest project by the plan and keeps vitest's sort", async () => {
    const root = tempDir();
    for (const name of ["a", "b", "c", "d"]) fs.writeFileSync(path.join(root, `${name}.test.ts`), "export {};\n");
    const Sequencer = config.test?.sequence?.sequencer;
    if (!Sequencer) throw new Error("vitest.config.ts sets no sequencer");

    const shardOf = async (shard: string | undefined): Promise<string[]> => {
      const ctx = await createVitest("test", { root, config: false, watch: false, shard, include: ["*.test.ts"] });
      try {
        const sequencer = new Sequencer(ctx);
        const specs = await ctx.globTestSpecifications();
        const picked = await sequencer.shard(specs);
        expect(await sequencer.sort(picked)).toHaveLength(picked.length);
        return picked.map((spec) => relativeKey(root, spec.moduleId)).sort();
      } finally {
        await ctx.close();
      }
    };

    expect(await shardOf("1/2")).toEqual(["a.test.ts", "c.test.ts"]);
    expect(await shardOf("2/2")).toEqual(["b.test.ts", "d.test.ts"]);
    expect(await shardOf(undefined)).toEqual(["a.test.ts", "b.test.ts", "c.test.ts", "d.test.ts"]);
  });
});

describe("durationsFromReport", () => {
  it("converts a vitest JSON report to sorted per-file seconds", () => {
    const root = path.join(os.tmpdir(), "repo");
    const report = {
      testResults: [
        { name: path.join(root, "tests/z.test.ts"), startTime: 1000, endTime: 13_340 },
        { name: path.join(root, "src/a.test.ts"), startTime: 0, endTime: 40 },
      ],
    };
    const durations = durationsFromReport(report, root);
    expect(durations).toEqual({ "src/a.test.ts": 0, "tests/z.test.ts": 12.3 });
    expect(Object.keys(durations)).toEqual(["src/a.test.ts", "tests/z.test.ts"]);
    expect(durationsFromReport({}, root)).toEqual({});
  });
});

describe("main", () => {
  function writeReport(dir: string): string {
    const file = path.join(dir, "report.json");
    fs.writeFileSync(file, JSON.stringify({ testResults: [{ name: path.join(dir, "src/x.test.ts"), startTime: 0, endTime: 2500 }] }));
    return file;
  }

  it("writes the durations file from a report", () => {
    const dir = tempDir();
    const out = path.join(dir, "durations.json");
    const { io, out: stdout } = capture();
    expect(main(["--from", writeReport(dir), "--root", dir, "--out", out], io)).toBe(0);
    expect(fs.readFileSync(out, "utf8")).toBe('{\n  "src/x.test.ts": 2.5\n}\n');
    expect(stdout.join("")).toBe(`wrote 1 test durations to ${out}\n`);
  });

  it("returns 2 with usage on missing or unknown arguments", () => {
    const missing = capture();
    expect(main([], missing.io)).toBe(2);
    expect(missing.err.join("")).toContain("usage: node tools/shard-plan.mjs --from REPORT.json");
    const unknown = capture();
    expect(main(["--nope"], unknown.io)).toBe(2);
    expect(unknown.err.join("")).toContain("--nope");
  });

  it("defaults to the repository root and tools/test-durations.json", () => {
    const dir = tempDir();
    const report = path.join(dir, "report.json");
    fs.writeFileSync(report, JSON.stringify({ testResults: [] }));
    const writes: Array<[string, string]> = [];
    const spy = vi.spyOn(fs, "writeFileSync").mockImplementation((file, data) => {
      writes.push([String(file), typeof data === "string" ? data : "<non-string>"]);
    });
    try {
      expect(main(["--from", report], capture().io)).toBe(0);
    } finally {
      spy.mockRestore();
    }
    expect(writes).toEqual([[DURATIONS_FILE, "{}\n"]]);
  });

  it("runs as the entry module and sets the exit code", async () => {
    const savedArgv = process.argv;
    const savedExitCode = process.exitCode;
    process.argv = [process.execPath, SCRIPT];
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    vi.resetModules();
    try {
      await import("../../tools/shard-plan.mjs");
      expect(process.exitCode).toBe(2);
    } finally {
      stderr.mockRestore();
      process.argv = savedArgv;
      process.exitCode = savedExitCode;
    }
  });

  it("exits 0 from a real process and writes the file", () => {
    const dir = tempDir();
    const out = path.join(dir, "d.json");
    const result = spawnSync(process.execPath, [SCRIPT, "--from", writeReport(dir), "--root", dir, "--out", out], { encoding: "utf8" });
    expect(result.status).toBe(0);
    expect(JSON.parse(fs.readFileSync(out, "utf8"))).toEqual({ "src/x.test.ts": 2.5 });
  });
});
