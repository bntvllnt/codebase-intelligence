import type { CodebaseGraph } from "../types/index.js";

function buildReverseAdjacency(graph: CodebaseGraph): Map<string, string[]> {
  const rev = new Map<string, string[]>();
  for (const e of graph.edges) {
    const existing = rev.get(e.target);
    if (existing) existing.push(e.source);
    else rev.set(e.target, [e.source]);
  }
  return rev;
}

export interface DependentsResult {
  file: string;
  directDependents: Array<{ path: string; symbols: string[] }>;
  transitiveDependents: Array<{ path: string; throughPath: string[]; depth: number }>;
  totalAffected: number;
  riskLevel: string;
}

export type DependentsError = { error: string };

export function computeDependents(
  graph: CodebaseGraph,
  filePath: string,
  depth?: number,
): DependentsResult | DependentsError {
  if (!graph.fileMetrics.has(filePath)) {
    return { error: `File not found in graph: ${filePath}` };
  }

  const maxDepth = depth ?? 2;
  const directDependents = graph.edges
    .filter((e) => e.target === filePath)
    .map((e) => ({ path: e.source, symbols: e.symbols }));

  const reverseAdj = buildReverseAdjacency(graph);
  const transitive: Array<{ path: string; throughPath: string[]; depth: number }> = [];
  const visited = new Set<string>([filePath]);
  const parentChain = new Map<string, string[]>();
  parentChain.set(filePath, []);

  let currentLevel = [filePath];
  for (let currentDepth = 1; currentDepth <= maxDepth && currentLevel.length > 0; currentDepth++) {
    const nextLevel: string[] = [];
    for (const node of currentLevel) {
      const deps = reverseAdj.get(node) ?? [];
      for (const dep of deps) {
        if (visited.has(dep)) continue;
        visited.add(dep);
        const chain = [...(parentChain.get(node) ?? []), node];
        parentChain.set(dep, chain);
        if (currentDepth > 1) {
          transitive.push({ path: dep, throughPath: chain, depth: currentDepth });
        }
        nextLevel.push(dep);
      }
    }
    currentLevel = nextLevel;
  }
  const totalAffected = visited.size - 1;
  const riskLevel = totalAffected > 20 ? "HIGH" : totalAffected > 5 ? "MEDIUM" : "LOW";

  return { file: filePath, directDependents, transitiveDependents: transitive, totalAffected, riskLevel };
}
