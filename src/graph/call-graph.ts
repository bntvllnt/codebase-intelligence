import Graph from "graphology";
import type { CallEdge, CallSite, ParsedFile, ParsedSymbol, SymbolNode } from "../types/index.js";

export interface CallGraph {
  callGraph: Graph;
  callEdges: CallEdge[];
  symbolNodes: SymbolNode[];
}

interface CallBook {
  callGraph: Graph;
  callEdges: CallEdge[];
  symbolNodes: SymbolNode[];
  symbolNodeIds: Set<string>;
}

const SYMBOL_TYPES: ReadonlySet<string> = new Set(["function", "class", "interface", "type", "enum"]);

function symbolsForGraph(file: ParsedFile): ParsedSymbol[] {
  const symbols = [...(file.symbols ?? [])];
  const seen = new Set(symbols.map((symbol) => `${symbol.name}\0${symbol.type}`));

  for (const fileExport of file.exports) {
    const key = `${fileExport.name}\0${fileExport.type}`;
    if (seen.has(key)) continue;
    seen.add(key);
    symbols.push({ ...fileExport, isExported: true });
  }

  return symbols;
}

function toSymbolNode(file: ParsedFile, symbol: ParsedSymbol): SymbolNode {
  return {
    id: `${file.relativePath}::${symbol.name}`,
    name: symbol.name,
    type: symbol.type,
    file: file.relativePath,
    loc: symbol.loc,
    isDefault: symbol.isDefault,
    complexity: symbol.complexity,
    cognitiveComplexity: symbol.cognitiveComplexity,
    isExported: symbol.isExported,
    typeFacts: symbol.typeFacts,
    duplication: symbol.duplication,
  };
}

function toPlaceholderNode(id: string, name: string, file: string): SymbolNode {
  return { id, name, type: "function", file, loc: 0, isDefault: false, complexity: 0, cognitiveComplexity: 0, isExported: false };
}

function addCallGraphNode(book: CallBook, id: string, name: string, type: string, file: string): void {
  if (book.callGraph.hasNode(id)) return;
  book.callGraph.addNode(id, { name, type, file });
}

function addDeclaredSymbols(book: CallBook, files: ParsedFile[]): void {
  for (const file of files) {
    for (const symbol of symbolsForGraph(file)) {
      if (!SYMBOL_TYPES.has(symbol.type)) continue;
      const node = toSymbolNode(file, symbol);
      book.symbolNodes.push(node);
      book.symbolNodeIds.add(node.id);
      addCallGraphNode(book, node.id, symbol.name, symbol.type, file.relativePath);
    }
  }
}

function ensureSymbolNode(book: CallBook, id: string, name: string, file: string): void {
  if (book.symbolNodeIds.has(id)) return;
  book.symbolNodes.push(toPlaceholderNode(id, name, file));
  book.symbolNodeIds.add(id);
}

function isOutsideProject(site: CallSite, known: ReadonlySet<string>): boolean {
  if (site.calleeFile.includes("node_modules") || site.callerFile.includes("node_modules")) return true;
  return !known.has(site.calleeFile);
}

function addCallSite(book: CallBook, site: CallSite, known: ReadonlySet<string>): void {
  if (isOutsideProject(site, known)) return;

  const sourceId = `${site.callerFile}::${site.callerSymbol}`;
  const targetId = `${site.calleeFile}::${site.calleeSymbol}`;

  if (known.has(site.callerFile)) ensureSymbolNode(book, sourceId, site.callerSymbol, site.callerFile);
  ensureSymbolNode(book, targetId, site.calleeSymbol, site.calleeFile);
  addCallGraphNode(book, sourceId, site.callerSymbol, "function", site.callerFile);
  addCallGraphNode(book, targetId, site.calleeSymbol, "function", site.calleeFile);

  if (book.callGraph.hasEdge(sourceId, targetId)) return;
  book.callGraph.addEdge(sourceId, targetId, { confidence: site.confidence });
  book.callEdges.push({
    source: sourceId,
    target: targetId,
    callerSymbol: site.callerSymbol,
    calleeSymbol: site.calleeSymbol,
    confidence: site.confidence,
  });
}

/** Symbol-level call graph: declared symbols first, then caller and callee placeholders for every in-project call site. */
export function buildCallGraph(files: ParsedFile[]): CallGraph {
  const book: CallBook = {
    callGraph: new Graph({ multi: false, type: "directed" }),
    callEdges: [],
    symbolNodes: [],
    symbolNodeIds: new Set<string>(),
  };
  addDeclaredSymbols(book, files);

  const known = new Set(files.map((file) => file.relativePath));
  for (const file of files) {
    for (const site of file.callSites) addCallSite(book, site, known);
  }

  return { callGraph: book.callGraph, callEdges: book.callEdges, symbolNodes: book.symbolNodes };
}
