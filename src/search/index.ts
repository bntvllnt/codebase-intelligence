import type { CodebaseGraph, SymbolTypeFacts } from "../types/index.js";

interface SearchDocument {
  file: string;
  symbols: Array<{ name: string; type: string; loc: number; typeFacts?: SymbolTypeFacts }>;
  terms: string[];
}

interface SearchResult {
  file: string;
  score: number;
  symbols: Array<{ name: string; type: string; loc: number; score: number; typeFacts?: SymbolTypeFacts }>;
}

export interface SearchIndex {
  documents: SearchDocument[];
  idf: Map<string, number>;
  avgDl: number;
  terms: Set<string>;
}

/** Split camelCase/PascalCase/snake_case into lowercase tokens */
export function tokenize(text: string): string[] {
  const parts = text
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .replace(/[_\-./\\]/g, " ")
    .split(/\s+/)
    .filter((s) => s.length > 0)
    .map((s) => s.toLowerCase());
  return parts;
}

function typeFactTerms(typeFacts: SymbolTypeFacts | undefined): string[] {
  if (!typeFacts) return [];
  return [
    ...tokenize(typeFacts.signature),
    ...typeFacts.parameters.flatMap((parameter) => tokenize(parameter.type)),
    ...typeFacts.consumes.flatMap((shape) => tokenize(shape)),
    ...typeFacts.produces.flatMap((shape) => tokenize(shape)),
    ...(typeFacts.returnType ? tokenize(typeFacts.returnType) : []),
  ];
}

type SymbolEntry = SearchDocument["symbols"][number];

/** Group graph symbols by file, merging call-graph symbols and their type facts into the node symbols. */
function groupSymbolsByFile(graph: CodebaseGraph): Map<string, SymbolEntry[]> {
  const fileSymbols = new Map<string, SymbolEntry[]>();
  for (const node of graph.nodes) {
    if (node.type === "file" || node.parentFile === undefined) continue;
    const existing = fileSymbols.get(node.parentFile) ?? [];
    existing.push({ name: node.label, type: node.type, loc: node.loc });
    fileSymbols.set(node.parentFile, existing);
  }

  for (const sym of graph.symbolNodes) {
    const existing = fileSymbols.get(sym.file) ?? [];
    const existingSymbol = existing.find((s) => s.name === sym.name);
    if (existingSymbol) {
      existingSymbol.typeFacts = existingSymbol.typeFacts ?? sym.typeFacts;
    } else {
      existing.push({ name: sym.name, type: sym.type, loc: sym.loc, typeFacts: sym.typeFacts });
      fileSymbols.set(sym.file, existing);
    }
  }
  return fileSymbols;
}

/** One document per file: path, label, symbol names, and type-fact terms. */
function buildDocuments(graph: CodebaseGraph): SearchDocument[] {
  const fileSymbols = groupSymbolsByFile(graph);
  return graph.nodes
    .filter((node) => node.type === "file")
    .map((node) => {
      const symbols = fileSymbols.get(node.id) ?? [];
      const terms = [
        ...tokenize(node.id),
        ...tokenize(node.label),
        ...symbols.flatMap((s) => tokenize(s.name)),
        ...symbols.flatMap((s) => typeFactTerms(s.typeFacts)),
      ];
      return { file: node.id, symbols, terms };
    });
}

/** Compute IDF: log((N - n + 0.5) / (n + 0.5) + 1) */
function computeIdf(documents: readonly SearchDocument[]): Pick<SearchIndex, "idf" | "terms"> {
  const df = new Map<string, number>();
  for (const doc of documents) {
    for (const term of new Set(doc.terms)) {
      df.set(term, (df.get(term) ?? 0) + 1);
    }
  }

  const idf = new Map<string, number>();
  const terms = new Set<string>();
  for (const [term, count] of df) {
    idf.set(term, Math.log((documents.length - count + 0.5) / (count + 0.5) + 1));
    terms.add(term);
  }
  return { idf, terms };
}

/** Build BM25 search index from a CodebaseGraph */
export function createSearchIndex(graph: CodebaseGraph): SearchIndex {
  const documents = buildDocuments(graph);
  const { idf, terms } = computeIdf(documents);
  const avgDl = documents.reduce((sum, d) => sum + d.terms.length, 0) / Math.max(documents.length, 1);
  return { documents, idf, avgDl, terms };
}

const BM25_K1 = 1.5;
const BM25_B = 0.75;

function termFrequencies(terms: readonly string[]): Map<string, number> {
  const tf = new Map<string, number>();
  for (const term of terms) {
    tf.set(term, (tf.get(term) ?? 0) + 1);
  }
  return tf;
}

function scoreDocument(index: SearchIndex, doc: SearchDocument, queryTerms: readonly string[]): number {
  const tf = termFrequencies(doc.terms);
  const dl = doc.terms.length;
  let docScore = 0;

  for (const qt of queryTerms) {
    const termIdf = index.idf.get(qt) ?? 0;
    const termTf = tf.get(qt) ?? 0;
    if (termTf === 0) continue;

    const numerator = termTf * (BM25_K1 + 1);
    const denominator = termTf + BM25_K1 * (1 - BM25_B + BM25_B * (dl / index.avgDl));
    docScore += termIdf * (numerator / denominator);
  }
  return docScore;
}

function scoreSymbols(doc: SearchDocument, queryTerms: readonly string[]): SearchResult["symbols"] {
  const matched = doc.symbols.map((sym) => {
    const symTerms = [...tokenize(sym.name), ...typeFactTerms(sym.typeFacts)];
    return { ...sym, score: queryTerms.filter((qt) => symTerms.includes(qt)).length };
  }).filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score);

  return matched.length > 0 ? matched : doc.symbols.map((s) => ({ ...s, score: 0 }));
}

/** BM25 search. Returns results sorted by relevance, grouped by file. */
export function search(index: SearchIndex, query: string, limit = 20): SearchResult[] {
  const queryTerms = tokenize(query);
  if (queryTerms.length === 0) return [];

  const results: SearchResult[] = [];
  for (const doc of index.documents) {
    const docScore = scoreDocument(index, doc, queryTerms);
    if (docScore > 0) {
      results.push({
        file: doc.file,
        score: Math.round(docScore * 1000) / 1000,
        symbols: scoreSymbols(doc, queryTerms),
      });
    }
  }

  return results.sort((a, b) => b.score - a.score).slice(0, limit);
}

function prefixSimilarity(indexTerm: string, queryTerms: readonly string[]): number {
  let best = 0;
  for (const qt of queryTerms) {
    if (indexTerm.startsWith(qt) || qt.startsWith(indexTerm)) {
      best = Math.max(best, Math.min(qt.length, indexTerm.length) / Math.max(qt.length, indexTerm.length));
    }
  }
  return best;
}

/** Get suggestion alternatives when search returns no results */
export function getSuggestions(index: SearchIndex, query: string, maxSuggestions = 5): string[] {
  const queryTerms = tokenize(query);
  if (queryTerms.length === 0) return [];

  const scored: Array<{ term: string; score: number }> = [];
  for (const indexTerm of index.terms) {
    const score = prefixSimilarity(indexTerm, queryTerms);
    if (score > 0.3) scored.push({ term: indexTerm, score });
  }

  return scored
    .sort((a, b) => b.score - a.score)
    .slice(0, maxSuggestions)
    .map((s) => s.term);
}
