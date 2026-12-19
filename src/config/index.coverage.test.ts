import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ConfigError, loadConfig } from "./index.js";

const created: string[] = [];

function writeConfig(name: string, contents: string): { dir: string; file: string } {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "cbi-config-")));
  created.push(dir);
  fs.mkdirSync(path.join(dir, ".git"));
  const file = path.join(dir, name);
  fs.writeFileSync(file, contents);
  return { dir, file };
}

afterEach(() => {
  for (const dir of created.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("loadConfig with an explicit config path", () => {
  it("uses the defaults for a package.json whose content is not an object", () => {
    const { dir, file } = writeConfig("package.json", "5");
    const emptyConfig = path.join(dir, "empty.json");
    fs.writeFileSync(emptyConfig, "{}");

    const loaded = loadConfig(dir, { configPath: file });

    expect(loaded.configPath).toBe(file);
    expect(loaded.config).toEqual(loadConfig(dir, { configPath: emptyConfig }).config);
  });

  it("names the root of the document when the whole config has the wrong type", () => {
    const { dir, file } = writeConfig("custom.json", "5");

    const failure = ((): unknown => {
      try {
        return loadConfig(dir, { configPath: file });
      } catch (err) {
        return err;
      }
    })();

    expect(failure).toBeInstanceOf(ConfigError);
    expect(failure instanceof ConfigError ? failure.message : "").toMatch(/^Invalid config \(custom\.json\): <root> — /);
    expect(failure instanceof ConfigError ? failure.configPath : undefined).toBe(file);
  });
});
