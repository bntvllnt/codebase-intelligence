import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { installGitignoreEntry, installGlobalSkill } from "./index.js";

const created: string[] = [];

function tempDir(): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "cbi-install-")));
  created.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of created.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("installGitignoreEntry", () => {
  it("starts a new line when the existing .gitignore does not end with one", () => {
    const repoRoot = tempDir();
    fs.writeFileSync(path.join(repoRoot, ".gitignore"), "node_modules");

    const result = installGitignoreEntry(repoRoot);

    expect(result).toEqual({ path: ".gitignore", action: "updated" });
    expect(fs.readFileSync(path.join(repoRoot, ".gitignore"), "utf-8")).toBe("node_modules\n.codebase-intelligence/\n");
  });
});

describe("installGlobalSkill", () => {
  it("replaces a skill file whose content differs and reports it as updated", () => {
    const home = tempDir();
    const first = installGlobalSkill(home);
    const skillFile = first.path;
    const current = fs.readFileSync(skillFile, "utf-8");
    fs.writeFileSync(skillFile, "an outdated skill\n");

    const result = installGlobalSkill(home);

    expect(first.action).toBe("created");
    expect(result).toEqual({ path: skillFile, action: "updated" });
    expect(fs.readFileSync(skillFile, "utf-8")).toBe(current);
  });
});
