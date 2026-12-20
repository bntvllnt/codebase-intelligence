import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// End-to-end tests for literal dynamic imports. Spawn the real compiled binary
// against a real temp git repo that loads a module lazily, and assert the JSON
// every affected command prints. No mocking.

const here = path.dirname(fileURLToPath(import.meta.url));
const cli = path.join(here, "..", "dist", "cli.js");
const pexec = promisify(execFile);

interface DeadExportsOutput {
  files: Array<{ path: string; deadExports: string[] }>;
}

interface FileOutput {
  imports: Array<{ from: string; symbols: string[]; isDynamic?: boolean }>;
  dependents: Array<{ path: string; symbols: string[]; isDynamic?: boolean }>;
}

interface DependentsOutput {
  directDependents: Array<{ path: string; symbols: string[] }>;
  transitiveDependents: Array<{ path: string; throughPath: string[]; depth: number }>;
}

interface ImpactOutput {
  levels: Array<{ depth: number; affected: Array<{ file: string; symbol: string }> }>;
}

interface OverviewOutput {
  totalFiles: number;
  totalDependencies: number;
}

let repo = "";

async function runJson<T>(args: readonly string[]): Promise<T> {
  const { stdout } = await pexec("node", [cli, ...args, "--json", "--force"], {
    cwd: repo,
    encoding: "utf-8",
    maxBuffer: 10 * 1024 * 1024,
  });
  return JSON.parse(stdout);
}

async function runText(args: readonly string[]): Promise<string> {
  const { stdout } = await pexec("node", [cli, ...args, "--force"], {
    cwd: repo,
    encoding: "utf-8",
    maxBuffer: 10 * 1024 * 1024,
  });
  return stdout;
}

function write(relative: string, content: string): void {
  const full = path.join(repo, relative);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
}

describe("literal dynamic imports through the real CLI", () => {
  beforeAll(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), "ci-dynamic-e2e-"));
    write("src/bin.ts", `await import("./cli.js");\n`);
    write(
      "src/cli.ts",
      `export async function main(): Promise<string> {
  const { startServer } = await import("./server.js");
  return startServer();
}
`,
    );
    write(
      "src/server.ts",
      `export function startServer(): string { return "up"; }
export function extraTools(): string[] { return []; }
`,
    );
    write(
      "src/unresolved.ts",
      `export async function load(name: string) { return import(name); }\n`,
    );
    const git = (...args: string[]): void => {
      execFileSync("git", ["-c", "core.hooksPath=/dev/null", "-c", "user.email=e2e@example.invalid", "-c", "user.name=e2e", ...args], {
        cwd: repo,
        stdio: "ignore",
      });
    };
    git("init", "-q");
    git("add", "-A");
    git("commit", "-q", "-m", "init");
  });

  afterAll(() => {
    fs.rmSync(repo, { recursive: true, force: true });
  });

  it("dead-exports keeps the destructured export out and the unused one in", async () => {
    const output = await runJson<DeadExportsOutput>(["dead-exports", repo, "--limit", "1000"]);
    const byPath = Object.fromEntries(output.files.map((file) => [file.path, file.deadExports]));

    expect(byPath["src/server.ts"]).toEqual(["extraTools"]);
    expect(byPath["src/cli.ts"]).toEqual(["main"]);
  });

  it("dependents lists the dynamic importer directly and the entry point transitively", async () => {
    const output = await runJson<DependentsOutput>(["dependents", repo, "src/server.ts"]);

    expect(output.directDependents).toEqual([{ path: "src/cli.ts", symbols: ["startServer"] }]);
    expect(output.transitiveDependents).toEqual([
      { path: "src/bin.ts", throughPath: ["src/server.ts", "src/cli.ts"], depth: 2 },
    ]);
  });

  it("file shows both dynamic edges, including the one from a module with no exports", async () => {
    const cliFile = await runJson<FileOutput>(["file", repo, "src/cli.ts"]);
    const binFile = await runJson<FileOutput>(["file", repo, "src/bin.ts"]);

    expect(cliFile.imports).toEqual([expect.objectContaining({ from: "src/server.ts", symbols: ["startServer"], isDynamic: true })]);
    expect(cliFile.dependents).toEqual([expect.objectContaining({ path: "src/bin.ts", isDynamic: true })]);
    expect(binFile.imports).toEqual([expect.objectContaining({ from: "src/cli.ts", isDynamic: true })]);
  });

  it("file prints dynamic edges with a [dynamic] tag in text mode", async () => {
    const text = await runText(["file", repo, "src/cli.ts"]);

    expect(text).toContain("src/server.ts → {startServer} [dynamic]");
    expect(text).toContain("src/bin.ts → {");
  });

  it("overview counts both dynamic edges and nothing for the non-literal import", async () => {
    const output = await runJson<OverviewOutput>(["overview", repo]);

    expect(output.totalFiles).toBe(4);
    expect(output.totalDependencies).toBe(2);
  });

  it("impact reaches the caller through the lazily loaded symbol", async () => {
    const output = await runJson<ImpactOutput>(["impact", repo, "startServer"]);

    expect(output.levels[0]?.affected).toEqual([expect.objectContaining({ file: "src/cli.ts", symbol: "main" })]);
  });
});

const PAIR = "export const used = 42;\nexport const sibling = 12;\n";

// Every case is a module that exports `used` and `sibling` and a loader that really uses
// `used` at runtime. `dead` is what the CLI must report for the module afterwards.
const ACCURACY_CASES: Array<{ id: string; name: string; source: string; dead: string[] }> = [
  { id: "c0", name: "case 0: then() without a callback forwards the namespace", source: `const { used } = await import("./lib.js").then(); console.log(used);`, dead: ["sibling"] },
  { id: "c1", name: "case 1: the erased this parameter is not the namespace", source: `const n = await import("./lib.js").then(function (this: void, m) { return m.used; }); console.log(n);`, dead: ["sibling"] },
  { id: "c2", name: "case 2: implicit arguments consume every export", source: `const n = await import("./lib.js").then(function () { return arguments[0].used; }); console.log(n);`, dead: [] },
  { id: "c3", name: "case 3: a shadowing parameter does not hide a dead export", source: `const m = await import("./lib.js"); console.log(m.used);\nfunction other(m: { sibling: number }) { return m.sibling; }\nconsole.log(other({ sibling: 10 }));`, dead: ["sibling"] },
  { id: "c4", name: "case 4: a parenthesized specifier still creates the edge", source: `const { used } = await import(("./lib.js")); console.log(used);`, dead: ["sibling"] },
  { id: "c5", name: "case 5 (control): plain destructuring", source: `const { used } = await import("./lib.js"); console.log(used);`, dead: ["sibling"] },
  { id: "c6", name: "catch() forwards the namespace", source: `const { used } = await import("./lib.js").catch((error: unknown) => { throw error; }); console.log(used);`, dead: ["sibling"] },
  { id: "c7", name: "finally() forwards the namespace", source: `const { used } = await import("./lib.js").finally(() => undefined); console.log(used);`, dead: ["sibling"] },
  { id: "c8", name: "then(undefined, onRejected) forwards the namespace", source: `const { used } = await import("./lib.js").then(undefined, (error: unknown) => { throw error; }); console.log(used);`, dead: ["sibling"] },
  { id: "c9", name: "a shadowing block const does not hide a dead export", source: `const m = await import("./lib.js"); console.log(m.used);\n{ const m = { sibling: 10 }; console.log(m.sibling); }`, dead: ["sibling"] },
  { id: "c10", name: "case b0: a const in a for head is not shadowed by its own loop", source: `for (const m = await import("./lib.js");;) { console.log(m.used); break; }`, dead: ["sibling"] },
  { id: "c11", name: "case b9: a let in a for head is not shadowed by its own loop", source: `let i = 0;\nfor (let ns = await import("./lib.js"); i < 1; ++i) { console.log(ns.used); }`, dead: ["sibling"] },
  { id: "c12", name: "case b6: a body var is not visible in a parameter default", source: `const m = await import("./lib.js");\nfunction read(f = () => m.used) { var m = { sibling: 0 }; return f(); }\nconsole.log(read());`, dead: ["sibling"] },
  { id: "c13", name: "case b1: a local undefined used as the then() handler consumes every export", source: `async function consume(undefined: (m: { used: number }) => void) { await import("./lib.js").then(undefined); }\nawait consume((m) => console.log(m.used));`, dead: [] },
  { id: "c14", name: "case b5 (control): an unrelated for-of loop still shadows", source: `const m = await import("./lib.js");\nfor (const m of [{ sibling: 0 }]) { console.log(m.sibling); }\nconsole.log(m.used);`, dead: ["sibling"] },
  { id: "c15", name: "case b7 (control): a body const still shadows in the body", source: `const m = await import("./lib.js"); console.log(m.used);\nfunction read() { const m = { sibling: 0 }; return m.sibling; }\nconsole.log(read());`, dead: ["sibling"] },
  { id: "c16", name: "case b8 (control): a namespace passed to a function consumes every export", source: `const m = await import("./lib.js");\nfunction use(arg: { used: number }) { console.log(arg.used); }\nuse(m);`, dead: [] },
  { id: "c17", name: "a global undefined as the rejection-only handler stays precise", source: `const { used } = await import("./lib.js").then(undefined, (error: unknown) => { throw error; }); console.log(used);`, dead: ["sibling"] },
  { id: "c18", name: "case m0: a computed method name is not shadowed by the method parameter", source: `const m = await import("./lib.js"); const obj = { [m.used](m: number) { return m; } }; console.log(Object.keys(obj)[0]);`, dead: ["sibling"] },
  { id: "c19", name: "case m1: a computed class method name is not shadowed by the method parameter", source: `const m = await import("./lib.js"); class C { [m.used](m: number) { return m; } } console.log(Object.getOwnPropertyNames(C.prototype)[1]);`, dead: ["sibling"] },
  { id: "c20", name: "case m2: a computed method name is not shadowed by a body var", source: `const m = await import("./lib.js"); const obj = { [m.used]() { var m = 0; return m; } }; console.log(Object.keys(obj)[0]);`, dead: ["sibling"] },
  { id: "c21", name: "case m5: a parameter that is read in the body does not hide the computed name", source: `const m = await import("./lib.js"); const obj = { [m.used](m: { sibling: number }) { return m.sibling; } }; console.log(Object.keys(obj)[0]);`, dead: ["sibling"] },
  { id: "c22", name: "case m3 (control): a differently named method parameter", source: `const m = await import("./lib.js"); const obj = { [m.used](n: number) { return n; } }; console.log(Object.keys(obj)[0]);`, dead: ["sibling"] },
  { id: "c23", name: "case m4 (control): a method parameter shadows only inside the method", source: `const m = await import("./lib.js"); const obj = { method(m: { sibling: number }) { return m.sibling; } }; console.log(m.used, obj);`, dead: ["sibling"] },
  { id: "c24", name: "case m6 (control): a parameter default reads the namespace", source: `const m = await import("./lib.js"); const obj = { [m.used](arg = m.sibling) { return arg; } }; console.log(Object.keys(obj)[0]);`, dead: [] },
  { id: "c25", name: "a computed getter name is not shadowed by a body var", source: `const m = await import("./lib.js"); class C { get [m.used]() { var m = 0; return m; } } console.log(Object.getOwnPropertyNames(C.prototype)[1]);`, dead: ["sibling"] },
  { id: "c26", name: "case m7: a body var is not credited with a read in its method's computed name", source: `const m = { sibling: 10 }; class K { async [m.sibling]() { var m = await import("./lib.js"); return m.used; } } console.log(new K());`, dead: ["sibling"] },
  { id: "c28", name: "case a0: implicit arguments in an object method computed name", source: `await import("./lib.js").then(function () { const obj = { [arguments[0].used]() {} }; console.log(Object.keys(obj)[0]); });`, dead: [] },
  { id: "c29", name: "case a1: implicit arguments in a class method computed name", source: `await import("./lib.js").then(function () { class Obj { [arguments[0].used]() {} } console.log(Object.getOwnPropertyNames(Obj.prototype)[1]); });`, dead: [] },
  { id: "c30", name: "case a2: implicit arguments in a getter computed name", source: `await import("./lib.js").then(function () { const obj = { get [arguments[0].used]() { return 0; } }; console.log(Object.keys(obj)[0]); });`, dead: [] },
  { id: "c31", name: "case a3 (control): a nested method body reads its own arguments", source: `await import("./lib.js").then(function (m) { const obj = { fn() { return arguments[0].sibling; } }; console.log(m.used, obj); });`, dead: ["sibling"] },
  { id: "c32", name: "case a4 (control): an ordinary computed name", source: `await import("./lib.js").then(function (m) { const obj = { [m.used]() {} }; console.log(Object.keys(obj)[0]); });`, dead: ["sibling"] },
  { id: "c33", name: "case a5: implicit arguments in an arrow inside a computed name", source: `await import("./lib.js").then(function () { const obj = { [(() => arguments[0].used)()]() {} }; console.log(Object.keys(obj)[0]); });`, dead: [] },
  { id: "c34", name: "case a6: implicit arguments next to a named callback parameter", source: `await import("./lib.js").then(function (m) { const obj = { [arguments[0].used]() {} }; console.log(Object.keys(obj)[0]); });`, dead: [] },
  { id: "c35", name: "case h06: a non-null assertion after catch() is looked through", source: `const used = await import("./lib.js").catch(() => null).then((m) => m!.used); console.log(used);`, dead: ["sibling"] },
  { id: "c36", name: "case h28: a false then() handler passes the module on", source: `const used = await import("./lib.js").then(false as never).then((m) => m.used); console.log(used);`, dead: ["sibling"] },
  { id: "c37", name: "an as assertion around the namespace is looked through", source: `const m = await import("./lib.js"); console.log((m as { used: number }).used);`, dead: ["sibling"] },
  { id: "c38", name: "a decorator on a nested method reads the implicit arguments", source: `declare function tag(value: unknown): MethodDecorator;\nawait import("./lib.js").then(function () { class K { @tag(arguments[0].used) read() { return 1; } } return K; });`, dead: [] },
  { id: "c39", name: "a nested constructor body keeps its own arguments (control)", source: `await import("./lib.js").then(function (m) { class K { constructor() { console.log(arguments.length); } } console.log(m.used, K); });`, dead: ["sibling"] },
  { id: "c27", name: "case m8: a body var is not credited with a read in a parameter default", source: `const m = { sibling: 10 }; async function read(arg = m.sibling) { var m = await import("./lib.js"); return arg + m.used; } console.log(read());`, dead: ["sibling"] },
];

describe("dynamic import accuracy through the real CLI", () => {
  let deadByPath: Record<string, string[]> = {};

  beforeAll(async () => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), "ci-dynamic-accuracy-e2e-"));
    for (const accuracyCase of ACCURACY_CASES) {
      write(`src/${accuracyCase.id}/lib.ts`, PAIR);
      write(`src/${accuracyCase.id}/app.ts`, `export {};\n${accuracyCase.source}\n`);
    }
    const git = (...args: string[]): void => {
      execFileSync("git", ["-c", "core.hooksPath=/dev/null", "-c", "user.email=e2e@example.invalid", "-c", "user.name=e2e", ...args], {
        cwd: repo,
        stdio: "ignore",
      });
    };
    git("init", "-q");
    git("add", "-A");
    git("commit", "-q", "-m", "init");
    const output = await runJson<DeadExportsOutput>(["dead-exports", repo, "--limit", "1000"]);
    deadByPath = Object.fromEntries(output.files.map((file) => [file.path, file.deadExports]));
  });

  afterAll(() => {
    fs.rmSync(repo, { recursive: true, force: true });
  });

  it.each(ACCURACY_CASES)("dead-exports: $name", ({ id, dead }) => {
    expect(deadByPath[`src/${id}/lib.ts`] ?? []).toEqual(dead);
  });

  it("file shows the edge of a parenthesized specifier", async () => {
    const output = await runJson<FileOutput>(["file", repo, "src/c4/app.ts"]);

    expect(output.imports).toEqual([expect.objectContaining({ from: "src/c4/lib.ts", symbols: ["used"], isDynamic: true })]);
  });
});
