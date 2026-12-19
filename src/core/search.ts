import type { CodebaseGraph, SymbolTypeFacts } from "../types/index.js";
import { createSearchIndex, getSuggestions, search } from "../search/index.js";
import type { SearchIndex } from "../search/index.js";

const searchIndexCache = new WeakMap<CodebaseGraph, SearchIndex>();

function getSearchIndex(graph: CodebaseGraph): SearchIndex {
  let idx = searchIndexCache.get(graph);
  if (!idx) {
    idx = createSearchIndex(graph);
    searchIndexCache.set(graph, idx);
  }
  return idx;
}

export interface SearchResultEntry {
  file: string;
  score: number;
  symbols: Array<{ name: string; type: string; loc: number; relevance: number; typeFacts?: SymbolTypeFacts }>;
}

export interface SearchResult {
  query: string;
  results: SearchResultEntry[];
  suggestions?: string[];
}

export function computeSearch(
  graph: CodebaseGraph,
  query: string,
  limit?: number,
): SearchResult {
  const idx = getSearchIndex(graph);
  const results = search(idx, query, limit ?? 20);

  if (results.length === 0) {
    const suggestions = getSuggestions(idx, query);
    return { query, results: [], suggestions };
  }

  const mapped = results.map((r) => ({
    file: r.file,
    score: r.score,
    symbols: r.symbols.map((s) => ({
      name: s.name,
      type: s.type,
      loc: s.loc,
      relevance: s.score,
      typeFacts: s.typeFacts,
    })),
  }));

  return { query, results: mapped };
}
