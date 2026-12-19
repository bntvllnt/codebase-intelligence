import Graph from "graphology";
import path from "path";
import type { GraphEdge, GraphNode, ParsedFile } from "../types/index.js";

export interface FileGraph {
  graph: Graph;
  nodes: GraphNode[];
  edges: GraphEdge[];
}

interface EdgeBook {
  graph: Graph;
  edges: GraphEdge[];
  bySourceTarget: Map<string, GraphEdge>;
}

function getModule(relativePath: string): string {
  const parts = relativePath.split(path.sep);
  if (parts.length <= 1) return ".";
  return parts.slice(0, -1).join(path.sep) + path.sep;
}

function addFileNodes(graph: Graph, files: ParsedFile[]): GraphNode[] {
  const nodes: GraphNode[] = [];
  for (const file of files) {
    const module = getModule(file.relativePath);
    const label = path.basename(file.relativePath);
    graph.addNode(file.relativePath, { type: "file", label, loc: file.loc, module, exportCount: file.exports.length });
    nodes.push({ id: file.relativePath, type: "file", path: file.relativePath, label, loc: file.loc, module });

    for (const exp of file.exports) {
      if (exp.type !== "function" && exp.type !== "class") continue;
      nodes.push({
        id: `${file.relativePath}::${exp.name}`,
        type: exp.type,
        path: file.relativePath,
        label: exp.name,
        loc: exp.loc,
        module,
        parentFile: file.relativePath,
      });
    }
  }
  return nodes;
}

function edgeKey(source: string, target: string): string {
  return `${source}\0${target}`;
}

function addNewEdge(book: EdgeBook, source: string, target: string, symbols: string[], isTypeOnly: boolean): void {
  const weight = symbols.length || 1;
  book.graph.addEdge(source, target, { symbols, isTypeOnly, weight });
  const edge: GraphEdge = { source, target, symbols, isTypeOnly, weight };
  book.edges.push(edge);
  book.bySourceTarget.set(edgeKey(source, target), edge);
}

function mergeIntoEdge(book: EdgeBook, source: string, target: string, symbols: string[], isTypeOnly: boolean): void {
  const existing = book.bySourceTarget.get(edgeKey(source, target));
  if (!existing) {
    throw new Error(`Invariant violation: edge ${source} → ${target} exists in graph but missing from edges[]`);
  }
  const merged = [...new Set([...existing.symbols, ...symbols])];
  existing.symbols = merged;
  existing.weight = merged.length || 1;
  existing.isTypeOnly = existing.isTypeOnly && isTypeOnly;
  book.graph.setEdgeAttribute(source, target, "symbols", existing.symbols);
  book.graph.setEdgeAttribute(source, target, "weight", existing.weight);
  book.graph.setEdgeAttribute(source, target, "isTypeOnly", existing.isTypeOnly);
}

function addImportEdges(book: EdgeBook, files: ParsedFile[], known: ReadonlySet<string>): void {
  for (const file of files) {
    for (const imp of file.imports) {
      const target = imp.resolvedFrom;
      if (!target || !known.has(target) || file.relativePath === target) continue;

      if (book.graph.hasEdge(file.relativePath, target)) {
        mergeIntoEdge(book, file.relativePath, target, imp.symbols, imp.isTypeOnly);
      } else {
        addNewEdge(book, file.relativePath, target, imp.symbols, imp.isTypeOnly);
      }
    }
  }
}

function addTestEdges(book: EdgeBook, files: ParsedFile[], known: ReadonlySet<string>): void {
  for (const file of files) {
    const testPath = file.testFile;
    if (!testPath || !known.has(testPath)) continue;
    if (book.graph.hasNode(testPath) && !book.graph.hasEdge(testPath, file.relativePath)) {
      addNewEdge(book, testPath, file.relativePath, ["tests"], false);
    }
  }
}

/** File-level dependency graph: one node per file, an edge per resolved import, and test-to-implementation edges. */
export function buildFileGraph(files: ParsedFile[]): FileGraph {
  const graph = new Graph({ multi: false, type: "directed" });
  const nodes = addFileNodes(graph, files);

  const book: EdgeBook = { graph, edges: [], bySourceTarget: new Map<string, GraphEdge>() };
  const known = new Set(files.map((file) => file.relativePath));
  addImportEdges(book, files, known);
  addTestEdges(book, files, known);

  return { graph, nodes, edges: book.edges };
}
