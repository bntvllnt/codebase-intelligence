import { parseCodebase } from "../../src/parser/index.js";
import { buildGraph, type BuiltGraph } from "../../src/graph/index.js";
import { analyzeGraph } from "../../src/analyzer/index.js";
import type { ParsedFile, CodebaseGraph } from "../../src/types/index.js";
import { getFixtureSrcPath } from "./fixture-paths.js";


export interface PipelineResult {
  parsedFiles: ParsedFile[];
  builtGraph: BuiltGraph;
  codebaseGraph: CodebaseGraph;
  fixtureSrcPath: string;
}

let cached: PipelineResult | undefined;

export function getFixturePipeline(): PipelineResult {
  if (cached) return cached;

  const parsedFiles = parseCodebase(getFixtureSrcPath());
  const builtGraph = buildGraph(parsedFiles);
  const codebaseGraph = analyzeGraph(builtGraph, parsedFiles);

  cached = { parsedFiles, builtGraph, codebaseGraph, fixtureSrcPath: getFixtureSrcPath() };
  return cached;
}

export function resetPipelineCache(): void {
  cached = undefined;
}
