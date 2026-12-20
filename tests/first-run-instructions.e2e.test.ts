import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { snapshotRealHome, type HomeSnapshot } from "./helpers/home-guard.js";
import { cli, mkTemp, repoRoot, run } from "./helpers/skills-cli.js";
import { renderBlock } from "../src/install/index.js";

/**
 * Stable npm (2.5.0) has no `skills` command and 3.0.0 is published on the
 * `canary` tag only, so any first-run instruction that resolves the package
 * through `latest` installs a CLI that cannot do what the instruction says.
 * These tests scan every instruction the package ships, and every one the CLI
 * writes or prints, and fail on a run, install or MCP command that does not
 * name `codebase-intelligence@canary`.
 */

const PACKAGE = "codebase-intelligence";
const PINNED = /^(canary|\d+\.\d+\.\d+-canary[\w.]*)$/;
const RUNNERS = String.raw`(?:\b(?:npx|bunx)|\b(?:pnpm|yarn) dlx|\b(?:npm|pnpm|yarn|bun) (?:i|install|add))`;
const RUNNER_FLAGS = String.raw`(?:(?:-y|--yes|-g|--global|-D|--save-dev)\s+)*`;
const UNPINNED_COMMAND = new RegExp(`${RUNNERS}\\s+${RUNNER_FLAGS}${PACKAGE}(?![@\\w/.-])`, "g");
const UNPINNED_MCP_ARGS = new RegExp(String.raw`"args"\s*:\s*\[[^\]]*"${PACKAGE}"`, "g");
const TAGGED_PACKAGE = new RegExp(`${PACKAGE}@([A-Za-z0-9._-]+)`, "g");

/**
 * Every place `text` tells the reader to run or install the package without
 * `@canary`: a `@latest` or other tag, an unpinned runner command, or an
 * unpinned MCP `args` entry.
 */
function firstRunViolations(text: string): string[] {
  const found: string[] = [];
  for (const match of text.matchAll(TAGGED_PACKAGE)) {
    if (!PINNED.test(match[1])) found.push(match[0]);
  }
  for (const match of text.matchAll(UNPINNED_COMMAND)) found.push(match[0]);
  for (const match of text.matchAll(UNPINNED_MCP_ARGS)) found.push(match[0]);
  return found;
}

function textFilesUnder(dir: string, extensions: readonly string[]): string[] {
  const files: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...textFilesUnder(full, extensions));
    else if (extensions.includes(path.extname(entry.name))) files.push(full);
  }
  return files;
}

describe("first-run instruction scanner", () => {
  it.each([
    ["npx codebase-intelligence overview ./src", ["npx codebase-intelligence"]],
    ["npx -y codebase-intelligence@latest .", ["codebase-intelligence@latest"]],
    ["pnpm dlx codebase-intelligence health .", ["pnpm dlx codebase-intelligence"]],
    ["use npm install -g codebase-intelligence first", ["npm install -g codebase-intelligence"]],
    ['"args": ["-y", "codebase-intelligence", "./src"]', ['"args": ["-y", "codebase-intelligence"']],
    ["npx codebase-intelligence@2.5.0 overview", ["codebase-intelligence@2.5.0"]],
  ])("flags %s", (text, expected) => {
    expect(firstRunViolations(text)).toEqual(expected);
  });

  it.each([
    "npx codebase-intelligence@canary overview ./src",
    "npx -y codebase-intelligence@canary .",
    "npm install -g codebase-intelligence@canary",
    '"args": ["-y", "codebase-intelligence@canary", "./src"]',
    "npx codebase-intelligence@3.0.0-canary.abc1234 --version",
    "codebase-intelligence overview ./src",
    "npx skills add bntvllnt/codebase-intelligence --skill codebase-intelligence",
    "claude mcp add -s user -t stdio codebase-intelligence -- npx -y codebase-intelligence@canary .",
  ])("accepts %s", (text) => {
    expect(firstRunViolations(text)).toEqual([]);
  });
});

describe("shipped instructions", () => {
  const shippedDocs = [
    "README.md",
    "AGENTS.md",
    "llms.txt",
    "llms-full.txt",
    ...textFilesUnder(path.join(repoRoot, "docs"), [".md"]).map((file) => path.relative(repoRoot, file)),
    ...textFilesUnder(path.join(repoRoot, "skills"), [".md"]).map((file) => path.relative(repoRoot, file)),
  ];

  it.each(shippedDocs)("%s names only codebase-intelligence@canary", (file) => {
    expect(firstRunViolations(fs.readFileSync(path.join(repoRoot, file), "utf-8"))).toEqual([]);
  });

  it("package.json ships every file this test scans", () => {
    const pkg: { files: string[] } = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf-8"));
    for (const entry of ["docs", "skills", "AGENTS.md", "llms.txt", "llms-full.txt"]) expect(pkg.files).toContain(entry);
  });
});

describe("generated instructions", () => {
  let homeBefore: HomeSnapshot;
  let project: string;
  let home: string;

  beforeAll(() => {
    homeBefore = snapshotRealHome();
    expect(fs.existsSync(cli)).toBe(true);
  });
  afterAll(() => {
    expect(snapshotRealHome()).toEqual(homeBefore);
  });
  beforeEach(() => {
    project = mkTemp("ci-first-run-proj-");
    home = mkTemp("ci-first-run-home-");
    execFileSync("git", ["init", "-q", project]);
    fs.mkdirSync(path.join(project, "src"));
    fs.writeFileSync(path.join(project, "src", "index.ts"), "export const answer = 42;\n");
  });
  afterEach(() => {
    for (const dir of [project, home]) fs.rmSync(dir, { recursive: true, force: true });
  });

  it("the managed block", () => {
    expect(firstRunViolations(renderBlock())).toEqual([]);
  });

  it("every file and line `init --all --skill` writes", () => {
    const res = run(["init", "--all", "--skill", project], project, home);
    expect(res.status, res.stderr).toBe(0);
    const written = [...textFilesUnder(project, [".md", ".mdc"]), ...textFilesUnder(home, [".md"])].filter((file) => !file.includes(`${path.sep}.git${path.sep}`));
    expect(written.length).toBeGreaterThanOrEqual(7);
    for (const file of written) expect(firstRunViolations(fs.readFileSync(file, "utf-8")), file).toEqual([]);
    expect(firstRunViolations(`${res.stdout}\n${res.stderr}`)).toEqual([]);
  });

  it("every copy `skills install` writes", () => {
    expect(run(["skills", "install", "--scope", "project", project], project, home).status).toBe(0);
    for (const file of textFilesUnder(project, [".md"])) expect(firstRunViolations(fs.readFileSync(file, "utf-8")), file).toEqual([]);
  });

  const printed: ReadonlyArray<readonly string[]> = [
    ["--help"],
    ["init", "--help"],
    ["skills", "--help"],
    ["doctor", "--help"],
    ["skills", "status"],
    ["skills", "status", "--scope", "user"],
    ["doctor"],
  ];

  it.each(printed.map((args) => [args.join(" "), args] as const))("`%s` prints only pinned commands", (_label, args) => {
    const res = run(args, project, home);
    expect(firstRunViolations(`${res.stdout}\n${res.stderr}`)).toEqual([]);
  });
});
