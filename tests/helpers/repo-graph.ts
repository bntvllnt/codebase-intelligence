import { loadCodebaseGraph } from "../../src/graph-loader/index.js";
import type { CodebaseGraph } from "../../src/types/index.js";

/** Run the real load pipeline (config, parse, graph, analyze) on a directory, without touching the cache. */
export function buildRepoGraph(dir: string): CodebaseGraph {
  return loadCodebaseGraph({ targetPath: dir, persist: false, cliVersion: "test" }).graph;
}
