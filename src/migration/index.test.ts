import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createTempRepo, removeTempRepos } from "../../tests/helpers/temp-repo.js";
import { loadConfig } from "../config/index.js";
import { formatConfigMigrationText, migrateConfig } from "./index.js";

const DEFAULTS = {
  $schema: "./schema.json",
  rules: {},
  ci: { gate: "new-only", failOn: "error" },
};

afterEach(() => {
  removeTempRepos();
});

describe("migrateConfig", () => {
  it("previews the generated config on a dry run without writing anything", () => {
    const repo = createTempRepo({ "src/a.ts": "export const a = 1;\n" }, { git: false });
    const target = path.join(repo.dir, "codebase-intelligence.json");

    const result = migrateConfig(repo.dir);

    expect(result).toEqual({
      source: "auto",
      dryRun: true,
      target,
      generated: DEFAULTS,
      warnings: [],
      changed: false,
      summary: `Dry-run config migration to ${target}`,
    });
    expect(fs.existsSync(target)).toBe(false);
  });

  it("writes a config that the real loader accepts", () => {
    const repo = createTempRepo({ "src/a.ts": "export const a = 1;\n" }, { git: false });
    const target = path.join(repo.dir, "codebase-intelligence.json");

    const result = migrateConfig(repo.dir, { write: true });

    expect(result).toMatchObject({ dryRun: false, changed: true, summary: `Wrote ${target}` });
    expect(fs.readFileSync(target, "utf-8")).toBe(`${JSON.stringify(DEFAULTS, null, 2)}\n`);
    const loaded = loadConfig(repo.dir);
    expect(loaded.configPath).toBe(target);
    expect(loaded.config.ci).toEqual({ gate: "new-only", failOn: "error" });
  });

  it("keeps existing settings over the defaults, warns, and is idempotent when written twice", () => {
    const existing = { rules: { "no-comments": "error" }, ci: { gate: "all" } };
    const repo = createTempRepo({ "src/a.ts": "export const a = 1;\n" }, { git: false, config: existing });
    const target = path.join(repo.dir, "codebase-intelligence.json");
    const original = fs.readFileSync(target, "utf-8");

    const preview = migrateConfig(repo.dir);
    expect(preview.generated).toEqual({ $schema: "./schema.json", rules: { "no-comments": "error" }, ci: { gate: "all" } });
    expect(preview.warnings).toEqual(["codebase-intelligence.json already exists; dry-run output leaves it unchanged."]);
    expect(fs.readFileSync(target, "utf-8")).toBe(original);

    migrateConfig(repo.dir, { write: true });
    const afterFirst = fs.readFileSync(target, "utf-8");
    migrateConfig(repo.dir, { write: true });
    expect(fs.readFileSync(target, "utf-8")).toBe(afterFirst);
    expect(JSON.parse(afterFirst)).toEqual(preview.generated);
  });

  it("warns about config embedded in package.json and ignores unreadable JSON", () => {
    const embedded = createTempRepo({ "package.json": JSON.stringify({ name: "x", codebaseIntelligence: { rules: {} } }) }, { git: false });
    expect(migrateConfig(embedded.dir).warnings).toEqual([
      "package.json already contains codebaseIntelligence config; prefer dedicated codebase-intelligence.json for agent workflows.",
    ]);

    const broken = createTempRepo({ "package.json": "{ nope", "codebase-intelligence.json": "{ also nope" }, { git: false });
    const result = migrateConfig(broken.dir);
    expect(result.warnings).toEqual([]);
    expect(result.generated).toEqual(DEFAULTS);
  });

  it("echoes the requested source and formats a readable report", () => {
    const repo = createTempRepo({ "package.json": JSON.stringify({ codebaseIntelligence: {} }) }, { git: false });
    const target = path.join(repo.dir, "codebase-intelligence.json");

    const text = formatConfigMigrationText(migrateConfig(repo.dir, { source: "eslint" }));

    expect(text.split("\n")).toEqual([
      `Dry-run config migration to ${target}`,
      "source=eslint",
      "dryRun=true",
      "warning: package.json already contains codebaseIntelligence config; prefer dedicated codebase-intelligence.json for agent workflows.",
    ]);
  });
});
