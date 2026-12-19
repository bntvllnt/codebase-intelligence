import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { analyzeGraph } from "../../src/analyzer/index.js";
import { buildGraph } from "../../src/graph/index.js";
import { parseOperationInput, runOperation } from "../../src/operations/run.js";
import type { Operation, OperationContext } from "../../src/operations/types.js";
import { exportGraph, importGraph } from "../../src/persistence/index.js";
import type { CodebaseGraph } from "../../src/types/index.js";
import { buildRepoGraph } from "../helpers/repo-graph.js";
import { createTempRepo, type TempRepo, type TempRepoOptions } from "../helpers/temp-repo.js";

/**
 * Small real projects, written to disk by `createTempRepo`, that each exercise one
 * analysis shape the shared fixture codebase does not: a bridge between two layers,
 * a package entry point with an untested hub, duplicated routes that bypass a
 * canonical service, and a project with nothing noteworthy at all.
 */

const pad = (n: number): string => String(n).padStart(2, "0");

const USER_TYPES = [
  "export interface UserDraft { email: string; name: string; }",
  "export interface User { id: string; email: string; name: string; }",
  "",
].join("\n");

const NORMALIZE =
  "import type { UserDraft } from './types.js';\nexport function normalizeUserDraft(draft: UserDraft): UserDraft { return { ...draft, email: draft.email.trim().toLowerCase() }; }\n";

const VALIDATE =
  "import type { UserDraft } from './types.js';\nexport function validateUserDraft(draft: UserDraft): UserDraft { if (!draft.email) throw new Error('email required'); return draft; }\n";

const INSERT =
  "import type { User, UserDraft } from './types.js';\nexport function insertUser(draft: UserDraft): User { return { id: 'u_1', email: draft.email, name: draft.name }; }\n";

function userRoute(symbol: string): string {
  return [
    "import type { User, UserDraft } from './types.js';",
    "import { normalizeUserDraft } from './normalize.js';",
    "import { validateUserDraft } from './validation.js';",
    "import { insertUser } from './repository.js';",
    `export function ${symbol}(draft: UserDraft): User {`,
    "  const normalized = normalizeUserDraft(draft);",
    "  const valid = validateUserDraft(normalized);",
    "  return insertUser(valid);",
    "}",
    "",
  ].join("\n");
}

/** One exported constant and nothing else: every ranked list in the analysis is empty. */
export function tinyProject(): Record<string, string> {
  return { "src/a.ts": "export const a = 1;\n" };
}

/** A file with no exports and no imports. */
export function silentProject(): Record<string, string> {
  return { "src/quiet.ts": "const hidden = 1;\nconsole.log(hidden);\n" };
}

/** Six entry files reach six leaves only through `mid/hub.ts`, so the hub is the bridge. */
export function bridgeProject(): Record<string, string> {
  const files: Record<string, string> = {
    "mid/hub.ts":
      `${Array.from({ length: 6 }, (_, i) => `import { l${pad(i + 1)} } from "../leaf/l${pad(i + 1)}.js";`).join("\n")}\n`
      + "export function route(input: number): number {\n  return input + l01 + l02 + l03 + l04 + l05 + l06;\n}\n",
    "engine/core.ts":
      `${Array.from({ length: 30 }, (_, i) => `const step${i} = ${i};`).join("\n")}\nexport function run(): number {\n  return step1 + step2;\n}\n`,
  };
  for (let i = 1; i <= 6; i++) {
    files[`ent/e${pad(i)}.ts`] = `import { route } from "../mid/hub.js";\nimport { run } from "../engine/core.js";\nexport const e${pad(i)} = route(${i}) + run();\n`;
    files[`leaf/l${pad(i)}.ts`] = `export const l${pad(i)} = ${i};\n`;
  }
  return files;
}

/** A package entry point, a tested hub, large untested files, and a Next.js page. */
export function packageProject(): Record<string, string> {
  const files: Record<string, string> = {
    "package.json": JSON.stringify({ name: "rich", main: "index.js" }),
    "index.ts": "export const alpha = 1;\nexport const beta = 2;\n",
    "app/page.tsx":
      "export const metadata = { title: 'x' };\nexport const revalidate = 60;\nexport default function Page(): number {\n  return 1;\n}\n",
    "hub/shared.ts": "export const shared = 1;\n",
    "hub/shared.test.ts": "import { shared } from './shared.js';\nexport const t = shared;\n",
    "hub/other.ts": "export const other = 1;\nexport const spare = 2;\n",
    "big/engine.ts": `${Array.from({ length: 320 }, (_, i) => `export const v${i} = ${i};`).join("\n")}\n`,
    "big/engine.test.ts": "import { v1 } from './engine.js';\nexport const t = v1;\n",
    "big/untested.ts": `${Array.from({ length: 310 }, (_, i) => `export const w${i} = ${i};`).join("\n")}\n`,
  };
  for (let i = 1; i <= 10; i++) {
    files[`consumers/c${pad(i)}.ts`] = `import { shared } from "../hub/shared.js";\nimport { other } from "../hub/other.js";\nexport const c${pad(i)} = shared + other;\n`;
  }
  for (let i = 1; i <= 3; i++) {
    files[`readers/r${i}.ts`] = `import { w1 } from "../big/untested.js";\nexport const r${i} = w1;\n`;
  }
  return files;
}

/** Three routes create a user: one through the canonical service, two that bypass it. */
export function bypassRoutesProject(): Record<string, string> {
  return {
    "src/types.ts": USER_TYPES,
    "src/normalize.ts": NORMALIZE,
    "src/validation.ts": VALIDATE,
    "src/repository.ts": INSERT,
    "src/service.ts": [
      "import type { User, UserDraft } from './types.js';",
      "import { normalizeUserDraft } from './normalize.js';",
      "import { validateUserDraft } from './validation.js';",
      "import { insertUser } from './repository.js';",
      "export function createUser(draft: UserDraft): User {",
      "  const normalized = normalizeUserDraft(draft);",
      "  const valid = validateUserDraft(normalized);",
      "  return insertUser(valid);",
      "}",
      "",
    ].join("\n"),
    "src/routes.ts": [
      "import type { User, UserDraft } from './types.js';",
      "import { normalizeUserDraft } from './normalize.js';",
      "import { validateUserDraft } from './validation.js';",
      "import { insertUser } from './repository.js';",
      "import { createUser } from './service.js';",
      "export function createUserFromRest(draft: UserDraft): User {",
      "  return createUser(draft);",
      "}",
      "export function createUserFromWebhook(draft: UserDraft): User {",
      "  const normalized = normalizeUserDraft(draft);",
      "  const valid = validateUserDraft(normalized);",
      "  return insertUser(valid);",
      "}",
      "export function createUserFromAdmin(draft: UserDraft): User {",
      "  const normalized = normalizeUserDraft(draft);",
      "  const valid = validateUserDraft(normalized);",
      "  return insertUser(valid);",
      "}",
      "",
    ].join("\n"),
  };
}

/** Three routes repeat the same three steps and no canonical service exists yet. */
export function repeatedRoutesProject(): Record<string, string> {
  return {
    "src/types.ts": USER_TYPES,
    "src/normalize.ts": NORMALIZE,
    "src/validation.ts": VALIDATE,
    "src/repository.ts": INSERT,
    "src/rest.ts": userRoute("createUserFromRest"),
    "src/webhook.ts": userRoute("createUserFromWebhook"),
    "src/admin.ts": userRoute("createUserFromAdmin"),
  };
}

/** `length` files that import each other in a ring, so the project has one import cycle of that length. */
export function cycleProject(length: number): Record<string, string> {
  const files: Record<string, string> = {};
  for (let i = 0; i < length; i++) {
    const next = (i + 1) % length;
    files[`ring/f${i}.ts`] = `import { v${next} } from "./f${next}.js";\nexport const v${i} = (): unknown => v${next};\n`;
  }
  return files;
}

/** One `hub.ts` that `count` other files import. */
export function fanInProject(count: number): Record<string, string> {
  const files: Record<string, string> = { "hub.ts": "export const hub = 1;\n" };
  for (let i = 0; i < count; i++) {
    files[`users/u${pad(i)}.ts`] = `import { hub } from "../hub.js";\nexport const u${pad(i)} = hub;\n`;
  }
  return files;
}

/** Two self-contained libraries that other modules import: one used by four modules, one by three. */
export function extractionProject(): Record<string, string> {
  const files: Record<string, string> = {
    "lib-a/core.ts": "export const coreA = 1;\n",
    "lib-b/core.ts": "export const coreB = 2;\n",
  };
  for (const [index, name] of ["a", "b", "c", "d"].entries()) {
    const imports = index < 3
      ? 'import { coreA } from "../lib-a/core.js";\nimport { coreB } from "../lib-b/core.js";\n'
      : 'import { coreA } from "../lib-a/core.js";\n';
    files[`app-${name}/main.ts`] = `${imports}export const main${name} = coreA${index < 3 ? " + coreB" : ""};\n`;
  }
  return files;
}

/** One library exposing sixty constants that two other modules import: a seam that outweighs its own extraction. */
export function wideLibraryProject(): Record<string, string> {
  return {
    "lib/api.ts": `${Array.from({ length: 60 }, (_, i) => `export const c${i} = ${i};`).join("\n")}\n`,
    "app-a/main.ts": 'import { c0 } from "../lib/api.js";\nexport const mainA = c0;\n',
    "app-b/main.ts": 'import { c1 } from "../lib/api.js";\nexport const mainB = c1;\n',
  };
}

/** A module whose only file imports one sibling and one file of another module: cohesion one half. */
export function halfCohesiveProject(): Record<string, string> {
  return {
    "mixed/a.ts": 'import { b } from "./b.js";\nimport { x } from "../other/x.js";\nexport const a = b + x;\n',
    "mixed/b.ts": "export const b = 1;\n",
    "other/x.ts": "export const x = 2;\n",
  };
}

/** A symbol that `helper` and two callers in another file call, a file that only passes it along, and a type. */
export function renameProject(): Record<string, string> {
  return {
    "src/lib.ts":
      "export function target(): number { return 1; }\nexport function helper(): number { return target(); }\nexport interface Shape { a: number }\n",
    "src/caller.ts":
      "import { target } from './lib.js';\nexport function go(): number { return target(); }\nexport function go2(): number { return target(); }\n",
    "src/user.ts": "import { target } from './lib.js';\nexport const ref = target;\n",
  };
}

/** Two files that share a basename in different folders, plus one unrelated file. */
export function lookalikeProject(): Record<string, string> {
  return {
    "src/models/user.ts": "export const model = 1;\n",
    "src/legacy/user.ts": "export const legacy = 2;\n",
    "src/other.ts": "export const other = 3;\n",
  };
}

/** Three routes whose bodies are long enough for the duplication trace to cut their token lists. */
export function longRoutesProject(): Record<string, string> {
  const body = Array.from({ length: 40 }, (_, i) => `  total = total + ${i};`).join("\n");
  const files: Record<string, string> = {};
  for (const name of ["alpha", "beta", "gamma"]) {
    files[`src/${name}.ts`] = `export function ${name}Total(seed: number): number {\n  let total = seed;\n${body}\n  return total;\n}\n`;
  }
  return files;
}

/** The analysis of a project with no files at all. */
export function emptyGraph(): CodebaseGraph {
  return analyzeGraph(buildGraph([]), []);
}

const persistedIndexSchema = z
  .object({
    fileMetrics: z.array(z.tuple([z.string(), z.record(z.string(), z.unknown())])),
    forceAnalysis: z.object({ seamCandidates: z.array(z.record(z.string(), z.unknown())) }).passthrough(),
  })
  .passthrough();

type PersistedIndex = z.infer<typeof persistedIndexSchema>;

/** A project and its graph, built through the real parse, graph and analyze pipeline. */
export function projectGraph(
  files: Record<string, string>,
  options: TempRepoOptions = { git: false },
): { graph: CodebaseGraph; repo: TempRepo } {
  const repo = createTempRepo(files, options);
  return { graph: buildRepoGraph(repo.dir), repo };
}

/** One operation run and rendered: its result, the input it ran with, and its own text rendering of any result. */
export interface Rendered<TInput extends object, TResult> {
  text: string;
  data: TResult;
  input: TInput;
  /** Render another result of the same operation for the input this one ran with. */
  format(result: TResult): string;
}

/** Run one operation through the registry against a graph and render the result as the CLI would. */
export function renderGraph<TInput extends object, TResult>(
  graph: CodebaseGraph,
  operation: Operation<TInput, TResult>,
  rawInput: unknown,
  context: OperationContext = {},
): Rendered<TInput, TResult> {
  const parsed = parseOperationInput(operation, rawInput);
  if (!parsed.ok) throw new Error(parsed.error);
  const result = runOperation(operation, graph, parsed.data, context);
  if (result.data === undefined) throw new Error(`operation produced no data: ${result.ok ? "" : result.error}`);
  const format = (data: TResult): string => operation.formatText(data, parsed.data);
  return { text: format(result.data), data: result.data, input: parsed.data, format };
}

/** Build a real project, run one operation against it, and render the result as the CLI would. */
export function renderOn<TInput extends object, TResult>(
  files: Record<string, string>,
  operation: Operation<TInput, TResult>,
  rawInput: unknown,
  options: TempRepoOptions = { git: false },
): Rendered<TInput, TResult> & { repo: TempRepo } {
  const { graph, repo } = projectGraph(files, options);
  return { ...renderGraph(graph, operation, rawInput, { rootDir: repo.dir }), repo };
}

/** The graph of a project read back from an index on disk after `rewrite` changed what the real exporter wrote. */
function rewrittenIndexGraph(files: Record<string, string>, rewrite: (persisted: PersistedIndex) => object): CodebaseGraph {
  const { graph, repo } = projectGraph(files);
  const indexDir = path.join(repo.dir, ".rewritten-index");
  exportGraph(graph, indexDir, "rewritten-head", "rewritten-key");

  const graphFile = path.join(indexDir, "graph.json");
  const persisted = persistedIndexSchema.parse(JSON.parse(fs.readFileSync(graphFile, "utf-8")));
  fs.writeFileSync(graphFile, JSON.stringify(rewrite(persisted)));

  const imported = importGraph(indexDir);
  if (!imported) throw new Error("the rewritten index could not be read back");
  return imported.graph;
}

/** The graph of a project as an index written before cognitive complexity existed. */
export function legacyIndexGraph(files: Record<string, string>): CodebaseGraph {
  return rewrittenIndexGraph(files, (persisted) => ({
    ...persisted,
    fileMetrics: persisted.fileMetrics.map(([id, metrics]) => [
      id,
      Object.fromEntries(Object.entries(metrics).filter(([field]) => field !== "cognitiveComplexity")),
    ]),
  }));
}

/** The graph of a project as an index whose every seam candidate is used by a single module. */
export function singleModuleSeamGraph(files: Record<string, string>): CodebaseGraph {
  return rewrittenIndexGraph(files, (persisted) => ({
    ...persisted,
    forceAnalysis: {
      ...persisted.forceAnalysis,
      seamCandidates: persisted.forceAnalysis.seamCandidates.map((seam) => ({ ...seam, dependentModules: 1 })),
    },
  }));
}
