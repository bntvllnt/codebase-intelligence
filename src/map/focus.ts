import type { CodebaseGraph, SymbolNode } from "../types/index.js";

/** What a `--focus` / `--scope` request resolved to. */
export type FocusMatch =
  | { kind: "symbol"; symbol: SymbolNode }
  | { kind: "file"; file: string }
  | { kind: "scope"; scope: string };

function normalizePath(value: string): string {
  return value.replace(/\\/g, "/").replace(/^(src|lib|app)\//, "");
}

function normalizeScope(value: string): string {
  const normalized = normalizePath(value).replace(/\/+$/, "");
  return normalized ? `${normalized}/` : "";
}

function findSymbol(graph: CodebaseGraph, focus: string): SymbolNode | undefined {
  const normalizedFocus = normalizePath(focus);
  return graph.symbolNodes
    .filter((symbol) =>
      symbol.id === focus
      || symbol.name === focus
      || `${symbol.file}::${symbol.name}` === normalizedFocus,
    )
    .sort((left, right) => left.file.localeCompare(right.file) || left.name.localeCompare(right.name))[0];
}

function findFile(graph: CodebaseGraph, focus: string): string | undefined {
  const normalizedFocus = normalizePath(focus);
  if (graph.fileMetrics.has(normalizedFocus)) return normalizedFocus;
  return [...graph.fileMetrics.keys()]
    .filter((file) => file.endsWith(`/${normalizedFocus}`) || file === normalizedFocus)
    .sort()[0];
}

/** Resolve focus text to a symbol, then a file, then falls back to the scope filter. Empty strings count as absent. */
export function findFocus(graph: CodebaseGraph, focus: string | undefined, scope: string | undefined): FocusMatch | undefined {
  if (focus) {
    const symbol = findSymbol(graph, focus);
    if (symbol) return { kind: "symbol", symbol };
    const file = findFile(graph, focus);
    if (file) return { kind: "file", file };
  }
  if (scope) return { kind: "scope", scope: normalizeScope(scope) };
  return undefined;
}
