import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadConfig, findConfigFile, ConfigError } from "../src/config/index.js";

// Real temp config files on disk — no mocking of fs or the loader.

describe("config loader", () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "ci-cfg-"));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const write = (name: string, content: unknown): void =>
    fs.writeFileSync(path.join(dir, name), typeof content === "string" ? content : JSON.stringify(content));

  it("discovers codebase-intelligence.json and parses rules", () => {
    write("codebase-intelligence.json", { rules: { "no-comments": "error" } });
    const { config, configPath } = loadConfig(dir);
    expect(configPath).toBe(path.join(dir, "codebase-intelligence.json"));
    expect(config.rules?.["no-comments"]).toBe("error");
  });

  it("returns empty config + null path when nothing is found", () => {
    const { config, configPath } = loadConfig(dir);
    expect(configPath).toBeNull();
    expect(config.rules).toBeUndefined();
  });

  it("reads the codebaseIntelligence key from package.json", () => {
    write("package.json", { name: "x", codebaseIntelligence: { rules: { "no-comments": 2 } } });
    const { config, configPath } = loadConfig(dir);
    expect(configPath).toBe(path.join(dir, "package.json"));
    expect(config.rules?.["no-comments"]).toBe(2);
  });

  it("walks up to find a parent config", () => {
    write("codebase-intelligence.json", { rules: {} });
    const nested = path.join(dir, "a", "b");
    fs.mkdirSync(nested, { recursive: true });
    expect(findConfigFile(nested)).toBe(path.join(dir, "codebase-intelligence.json"));
  });

  it("throws ConfigError on invalid JSON", () => {
    write("codebase-intelligence.json", "{ not json ");
    expect(() => loadConfig(dir)).toThrow(ConfigError);
  });

  it("throws ConfigError on an unknown top-level key (strict schema)", () => {
    write("codebase-intelligence.json", { bogusKey: 1 });
    expect(() => loadConfig(dir)).toThrow(ConfigError);
  });

  it("allows a $schema reference", () => {
    write("codebase-intelligence.json", { $schema: "./schema.json", rules: {} });
    expect(() => loadConfig(dir)).not.toThrow();
  });

  it("applies CLI overrides over file values", () => {
    write("codebase-intelligence.json", { ci: { failOn: "error" }, output: { format: "text" } });
    const { config } = loadConfig(dir, { failOn: "warn", format: "json" });
    expect(config.ci?.failOn).toBe("warn");
    expect(config.output?.format).toBe("json");
  });

  it("uses an explicit configPath override", () => {
    const custom = path.join(dir, "my.json");
    fs.writeFileSync(custom, JSON.stringify({ rules: { "no-circular-deps": "off" } }));
    const { config, configPath } = loadConfig(dir, { configPath: custom });
    expect(configPath).toBe(custom);
    expect(config.rules?.["no-circular-deps"]).toBe("off");
  });

  it("keeps valid gate values, including fractions and explicit zeros", () => {
    write("codebase-intelligence.json", {
      thresholds: { health: { minScore: 72.5 } },
      baseline: "known.json",
      ci: { minScore: 0, maxNew: 0 },
    });
    const { config } = loadConfig(dir);
    expect(config.thresholds?.health?.minScore).toBe(72.5);
    expect(config.baseline).toBe("known.json");
    expect(config.ci?.minScore).toBe(0);
    expect(config.ci?.maxNew).toBe(0);
  });

  it.each([
    ["thresholds.health.minScore", { thresholds: { health: { minScore: 100.1 } } }],
    ["thresholds.health.minScore", { thresholds: { health: { minScore: -1 } } }],
    ["ci.minScore", { ci: { minScore: 101 } }],
    ["ci.maxNew", { ci: { maxNew: -1 } }],
    ["ci.maxNew", { ci: { maxNew: 2.5 } }],
    ["ci.maxNew", { ci: { maxNew: 2 ** 60 } }],
    ["baseline", { baseline: "" }],
  ])("rejects an out-of-range value and names %s", (field, content) => {
    write("codebase-intelligence.json", content);
    expect(() => loadConfig(dir)).toThrow(ConfigError);
    expect(() => loadConfig(dir)).toThrow(field);
  });

  const SCORE_MESSAGE = "expected a number from 0 to 100";
  const COUNT_MESSAGE = "expected a non-negative integer";

  it.each([
    ["thresholds.health.minScore", { thresholds: { health: { minScore: 150 } } }, SCORE_MESSAGE, "150"],
    ["thresholds.health.minScore", { thresholds: { health: { minScore: -5 } } }, SCORE_MESSAGE, "-5"],
    ["thresholds.health.minScore", { thresholds: { health: { minScore: "high" } } }, SCORE_MESSAGE, "high"],
    ["ci.minScore", { ci: { minScore: 100.5 } }, SCORE_MESSAGE, "100.5"],
    ["ci.maxNew", { ci: { maxNew: 1.5 } }, COUNT_MESSAGE, "1.5"],
    ["ci.maxNew", { ci: { maxNew: -1 } }, COUNT_MESSAGE, "-1"],
    ["ci.maxNew", { ci: { maxNew: "three" } }, COUNT_MESSAGE, "three"],
    ["baseline", { baseline: "" }, "expected a non-empty path", '""'],
    ["baseline", { baseline: 42 }, "expected a non-empty path", "42"],
    ["ci.tolerance", { ci: { tolerance: -1 } }, "expected a non-negative number", "-1"],
    ["ci.tolerance", { ci: { tolerance: "5" } }, "expected a non-negative number", '"5"'],
  ])("says what %s may be, in words, and never repeats the value", (field, content, expected, rejected) => {
    write("codebase-intelligence.json", content);
    let message = "";
    try {
      loadConfig(dir);
    } catch (error) {
      message = error instanceof ConfigError ? error.message : "";
    }
    expect(message).toContain(`${field} — ${expected}`);
    expect(message).not.toContain(rejected);
  });

  it.each([0, 5])("accepts the deprecated ci.tolerance %s and keeps its value", (value) => {
    write("codebase-intelligence.json", { ci: { tolerance: value } });
    expect(loadConfig(dir).config.ci?.tolerance).toBe(value);
  });

  it.each([-1, "5"])("rejects ci.tolerance %j and names the field", (value) => {
    write("codebase-intelligence.json", { ci: { tolerance: value } });
    expect(() => loadConfig(dir)).toThrow(ConfigError);
    expect(() => loadConfig(dir)).toThrow("ci.tolerance");
  });

  it("warns about ci.tolerance once per config file however often it is loaded", () => {
    write("codebase-intelligence.json", { ci: { tolerance: 5 } });
    const written: string[] = [];
    const original = process.stderr.write.bind(process.stderr);
    process.stderr.write = (chunk: string | Uint8Array): boolean => {
      written.push(String(chunk));
      return true;
    };
    try {
      loadConfig(dir);
      loadConfig(dir);
      loadConfig(dir, { format: "json" });
    } finally {
      process.stderr.write = original;
    }
    expect(written).toHaveLength(1);
    expect(written[0]).toContain("ci.tolerance in codebase-intelligence.json is deprecated and has no effect.");
  });
});
