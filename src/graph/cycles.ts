import type Graph from "graphology";

const MAX_CYCLES = 100;

interface Frame {
  node: string;
  neighbors: string[];
  nextIndex: number;
}

interface Walk {
  stack: Frame[];
  path: string[];
  onStack: Set<string>;
}

function fileNeighbors(graph: Graph, node: string): string[] {
  return graph.outNeighbors(node).filter((neighbor: string) => graph.getNodeAttribute(neighbor, "type") === "file");
}

function enter(graph: Graph, walk: Walk, node: string, visited: Set<string>): void {
  visited.add(node);
  walk.onStack.add(node);
  walk.path.push(node);
  walk.stack.push({ node, neighbors: fileNeighbors(graph, node), nextIndex: 0 });
}

function leave(walk: Walk, frame: Frame): void {
  walk.stack.pop();
  walk.path.pop();
  walk.onStack.delete(frame.node);
}

function step(graph: Graph, walk: Walk, visited: Set<string>, cycles: string[][]): void {
  const frame = walk.stack[walk.stack.length - 1];
  if (frame.nextIndex >= frame.neighbors.length) {
    leave(walk, frame);
    return;
  }

  const neighbor = frame.neighbors[frame.nextIndex];
  frame.nextIndex += 1;

  if (walk.onStack.has(neighbor)) {
    cycles.push([...walk.path.slice(walk.path.indexOf(neighbor)), neighbor]);
  } else if (!visited.has(neighbor)) {
    enter(graph, walk, neighbor, visited);
  }
}

function collectCycles(graph: Graph): string[][] {
  const cycles: string[][] = [];
  const visited = new Set<string>();
  const fileNodes = graph.filterNodes((_node: string, attrs: Record<string, unknown>) => attrs.type === "file");

  for (const startNode of fileNodes) {
    if (cycles.length >= MAX_CYCLES) break;
    if (visited.has(startNode)) continue;

    const walk: Walk = { stack: [], path: [], onStack: new Set<string>() };
    enter(graph, walk, startNode, visited);
    while (walk.stack.length > 0 && cycles.length < MAX_CYCLES) {
      step(graph, walk, visited, cycles);
    }
  }
  return cycles;
}

function normalizeCycle(cycle: string[]): string {
  const withoutLast = cycle.slice(0, -1);
  const minIdx = withoutLast.indexOf(withoutLast.reduce((min, val) => (val < min ? val : min)));
  const rotated = [...withoutLast.slice(minIdx), ...withoutLast.slice(0, minIdx)];
  return rotated.join(" -> ");
}

/**
 * Finds circular import chains between file nodes with an iterative DFS (no recursion, so deep graphs cannot overflow the stack).
 * Stops after 100 raw cycles and drops rotations of the same cycle.
 * @param graph - File dependency graph from `buildGraph`.
 * @returns Each cycle as a path whose last entry repeats the first.
 */
export function detectCircularDeps(graph: Graph): string[][] {
  const seen = new Set<string>();
  return collectCycles(graph).filter((cycle) => {
    const normalized = normalizeCycle(cycle);
    if (seen.has(normalized)) return false;
    seen.add(normalized);
    return true;
  });
}
