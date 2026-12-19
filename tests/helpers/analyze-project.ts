import { analyzeGraph } from "../../src/analyzer/index.js";
import { buildGraph } from "../../src/graph/index.js";
import { loadCodebaseGraph } from "../../src/graph-loader/index.js";
import { parseCodebase } from "../../src/parser/index.js";
import type { CodebaseGraph } from "../../src/types/index.js";

/** Run the real parse, build and analyze pipeline over a project directory. */
export function analyzeProject(root: string): CodebaseGraph {
  const parsed = parseCodebase(root);
  return analyzeGraph(buildGraph(parsed), parsed);
}

/** Run the real load pipeline (config, parse, graph, analyze) on a directory, without touching the cache. */
export function buildRepoGraph(dir: string): CodebaseGraph {
  return loadCodebaseGraph({ targetPath: dir, persist: false, cliVersion: "test" }).graph;
}
