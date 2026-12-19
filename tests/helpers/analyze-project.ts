import { analyzeGraph } from "../../src/analyzer/index.js";
import { buildGraph } from "../../src/graph/index.js";
import { parseCodebase } from "../../src/parser/index.js";
import type { CodebaseGraph } from "../../src/types/index.js";

/** Run the real parse, build and analyze pipeline over a project directory. */
export function analyzeProject(root: string): CodebaseGraph {
  const parsed = parseCodebase(root);
  return analyzeGraph(buildGraph(parsed), parsed);
}

