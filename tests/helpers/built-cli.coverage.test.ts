import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { builtCliPath } from "./built-cli.js";

const created: string[] = [];

function project(files: Record<string, string>): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "cbi-built-cli-")));
  created.push(dir);
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
  return dir;
}

const BUILD_MARKER = "built.marker";

function buildingPackage(): string {
  const script = `node -e "require('fs').mkdirSync('dist',{recursive:true});require('fs').writeFileSync('dist/cli.js','');require('fs').writeFileSync('${BUILD_MARKER}','')"`;
  return JSON.stringify({ name: "built-cli-fixture", scripts: { build: script } });
}

afterEach(() => {
  for (const dir of created.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("builtCliPath", () => {
  it("returns the CLI of a project that is already built without building again", () => {
    const root = project({ "package.json": buildingPackage(), "dist/cli.js": "" });

    expect(builtCliPath(root)).toBe(path.join(root, "dist", "cli.js"));
    expect(fs.existsSync(path.join(root, BUILD_MARKER))).toBe(false);
  });

  it("runs the project build when dist is missing", () => {
    const root = project({ "package.json": buildingPackage() });

    const cli = builtCliPath(root);

    expect(cli).toBe(path.join(root, "dist", "cli.js"));
    expect(fs.existsSync(cli)).toBe(true);
    expect(fs.existsSync(path.join(root, BUILD_MARKER))).toBe(true);
  });
});
