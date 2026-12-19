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
});

describe("config loader edge cases", () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "ci-cfg-edge-"));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const write = (name: string, content: unknown): string => {
    const file = path.join(dir, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, typeof content === "string" ? content : JSON.stringify(content));
    return file;
  };

  function configError(run: () => unknown): ConfigError {
    try {
      run();
    } catch (err) {
      if (err instanceof ConfigError) return err;
      throw err;
    }
    throw new Error("expected a ConfigError");
  }

  it("reports a missing explicit config file with its path", () => {
    const missing = path.join(dir, "nope.json");

    const error = configError(() => loadConfig(dir, { configPath: missing }));

    expect(error.name).toBe("ConfigError");
    expect(error.message).toBe("Config file not found: nope.json");
    expect(error.configPath).toBe(missing);
  });

  it("reports an unreadable explicit config path", () => {
    const folder = path.join(dir, "folder.json");
    fs.mkdirSync(folder);

    const error = configError(() => loadConfig(dir, { configPath: folder }));

    expect(error.message).toBe("Config file is not readable: folder.json");
    expect(error.configPath).toBe(folder);
  });

  it("names the file and the path of the first schema violation", () => {
    const file = write("codebase-intelligence.json", { ci: { failOn: "sometimes" } });

    const nested = configError(() => loadConfig(dir));
    expect(nested.message).toMatch(/^Invalid config \(codebase-intelligence\.json\): ci\.failOn — Invalid enum value/);
    expect(nested.configPath).toBe(file);

    write("codebase-intelligence.json", { bogus: 1 });
    expect(configError(() => loadConfig(dir)).message).toMatch(
      /^Invalid config \(codebase-intelligence\.json\): <root> — Unrecognized key/,
    );

    write("codebase-intelligence.json", "{ nope");
    expect(configError(() => loadConfig(dir)).message).toBe("Invalid JSON in config file: codebase-intelligence.json");
  });

  it("validates rule settings: numeric levels and option tuples for enabled rules only", () => {
    write("codebase-intelligence.json", {
      rules: { "no-comments": ["error", { style: "all" }], "no-circular-deps": 0, "no-dead-exports": 1, "no-secrets": 2 },
    });
    expect(loadConfig(dir).config.rules).toEqual({
      "no-comments": ["error", { style: "all" }],
      "no-circular-deps": 0,
      "no-dead-exports": 1,
      "no-secrets": 2,
    });

    write("codebase-intelligence.json", { rules: { "no-comments": ["off", {}] } });
    expect(configError(() => loadConfig(dir)).message).toContain("rules.no-comments");

    write("codebase-intelligence.json", { rules: { "no-comments": 3 } });
    expect(configError(() => loadConfig(dir)).message).toContain("rules.no-comments");
  });

  it("accepts every documented section", () => {
    write("codebase-intelligence.json", {
      $schema: "./schema.json",
      root: "src",
      include: ["src/**"],
      exclude: ["**/*.gen.ts"],
      entry: ["src/index.ts"],
      ignore: { dependencies: ["x"], unresolvedImports: ["y"], exportsUsedInFile: true },
      boundaries: {
        preset: "layered",
        zones: [{ name: "ui", patterns: ["src/ui/**"], autoDiscover: false }],
        rules: [{ from: "ui", allow: ["core"], forbid: ["db"] }],
      },
      thresholds: { health: { minScore: 80 } },
      output: { format: "sarif", quiet: true, summary: true },
      baseline: "baseline.json",
      ci: { gate: "all", failOn: "never", maxWarnings: 5, maxNew: 2, tolerance: 1, base: "main", minScore: 70, production: true },
    });

    const { config } = loadConfig(dir);

    expect(config.thresholds).toEqual({ health: { minScore: 80 } });
    expect(config.boundaries?.zones?.[0].name).toBe("ui");
    expect(config.ci?.base).toBe("main");

    write("codebase-intelligence.json", { boundaries: { preset: "unknown-preset" } });
    expect(configError(() => loadConfig(dir)).message).toContain("boundaries.preset");
  });

  it("finds alternative file names in priority order", () => {
    write(".codebase-intelligencerc", { rules: { "no-comments": "off" } });
    expect(path.basename(loadConfig(dir).configPath ?? "")).toBe(".codebase-intelligencerc");

    write(".codebase-intelligencerc.json", { rules: { "no-comments": "warn" } });
    expect(path.basename(loadConfig(dir).configPath ?? "")).toBe(".codebase-intelligencerc.json");

    write(".codebase-intelligence.json", { rules: { "no-comments": "error" } });
    expect(path.basename(loadConfig(dir).configPath ?? "")).toBe(".codebase-intelligence.json");

    write("codebase-intelligence.json", { rules: { "no-comments": 2 } });
    expect(path.basename(loadConfig(dir).configPath ?? "")).toBe("codebase-intelligence.json");
  });

  it("skips package.json files without the key or with broken JSON while walking up", () => {
    write("package.json", { name: "no-config" });
    const nested = path.join(dir, "pkg");
    write("pkg/package.json", "{ broken");

    expect(findConfigFile(nested)).toBeNull();
    expect(loadConfig(nested).configPath).toBeNull();
  });

  it("treats an empty codebaseIntelligence key as default config", () => {
    const file = write("package.json", { name: "x", codebaseIntelligence: null });

    expect(loadConfig(dir)).toEqual({ config: {}, configPath: file });
  });

  it("does not inherit config from above the repository root", () => {
    write("codebase-intelligence.json", { rules: { "no-comments": "error" } });
    const repoRoot = path.join(dir, "repo");
    fs.mkdirSync(path.join(repoRoot, ".git"), { recursive: true });
    const nested = path.join(repoRoot, "src");
    fs.mkdirSync(nested);

    expect(findConfigFile(nested)).toBeNull();
    expect(loadConfig(nested).config.rules).toBeUndefined();
  });

  it("applies every CLI override on top of the file and keeps unrelated file values", () => {
    write("codebase-intelligence.json", {
      output: { format: "text", quiet: false },
      ci: { failOn: "warn", maxNew: 3, gate: "all", base: "develop", production: false },
    });

    const { config } = loadConfig(dir, {
      format: "markdown",
      quiet: true,
      summary: true,
      failOn: "never",
      gate: "new-only",
      base: "origin/main",
      production: true,
    });

    expect(config.output).toEqual({ format: "markdown", quiet: true, summary: true });
    expect(config.ci).toEqual({ failOn: "never", maxNew: 3, gate: "new-only", base: "origin/main", production: true });
  });

  it("leaves file values untouched when overrides are empty", () => {
    write("codebase-intelligence.json", { output: { format: "json" }, ci: { failOn: "warn" } });

    const { config } = loadConfig(dir, {});

    expect(config.output).toEqual({ format: "json" });
    expect(config.ci).toEqual({ failOn: "warn" });
  });
});
