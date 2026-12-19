import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTempRepo, removeTempRepos } from "../../tests/helpers/temp-repo.js";
import { runDoctor, type DoctorResult } from "./index.js";

const SOURCE = {
  "tsconfig.json": JSON.stringify({ compilerOptions: { target: "ES2022", module: "ES2022" } }),
  "src/a.ts": "export function a(): number { return 1; }\n",
};

const originalArgv = [...process.argv];
const originalNodeVersion = Object.getOwnPropertyDescriptor(process.versions, "node");

function find(result: DoctorResult, id: string): DoctorResult["checks"][number] {
  const found = result.checks.find((item) => item.id === id);
  if (!found) throw new Error(`missing doctor check ${id}`);
  return found;
}

afterEach(() => {
  vi.restoreAllMocks();
  process.argv.splice(0, process.argv.length, ...originalArgv);
  if (originalNodeVersion) Object.defineProperty(process.versions, "node", originalNodeVersion);
  removeTempRepos();
});

describe("runDoctor runtime and environment checks", () => {
  it("fails the runtime check on a Node.js release older than 18", () => {
    const repo = createTempRepo(SOURCE, { git: false });
    Object.defineProperty(process.versions, "node", { value: "16.20.2", configurable: true });

    const result = runDoctor(repo.dir);

    expect(find(result, "runtime.node")).toMatchObject({ level: "fail", evidence: ["node=16.20.2"] });
    expect(result.status).toBe("fail");
  });

  it("warns about the CLI help when the process has no script path", () => {
    const repo = createTempRepo(SOURCE, { git: false });
    process.argv.splice(1);

    const result = runDoctor(repo.dir);

    expect(find(result, "cli.help").level).toBe("warn");
  });

  it("reports the config file it found", () => {
    const repo = createTempRepo(SOURCE, { git: false, config: { rules: {} } });

    const result = runDoctor(repo.dir);

    expect(find(result, "config.schema")).toMatchObject({
      level: "pass",
      evidence: [`config=${path.join(repo.dir, "codebase-intelligence.json")}`],
    });
  });

  it("warns about a legacy cache directory that sits next to the active one", () => {
    const repo = createTempRepo(SOURCE, { git: false });
    fs.mkdirSync(path.join(repo.dir, ".codebase-intelligence"));
    fs.mkdirSync(path.join(repo.dir, ".code-visualizer"));

    const cache = find(runDoctor(repo.dir), "cache.path");

    expect(cache.level).toBe("warn");
    expect(cache.evidence.join("\n")).toContain("Legacy cache directory exists");
    expect(cache.fix).toBe("Run codebase-intelligence init --gitignore .");
  });
});

describe("runDoctor when the file system fails with something that is not an Error", () => {
  it("reports the config failure by the text of what was thrown", () => {
    const repo = createTempRepo(SOURCE, { git: false });
    const reason: unknown = "disk vanished";
    const realExists = fs.existsSync.bind(fs);
    vi.spyOn(fs, "existsSync").mockImplementation((target) => {
      if (String(target).endsWith("codebase-intelligence.json")) throw reason;
      return realExists(target);
    });

    const result = runDoctor(repo.dir);

    expect(find(result, "config.schema")).toMatchObject({ level: "fail", evidence: ["disk vanished"] });
    expect(result.status).toBe("fail");
  });
});
