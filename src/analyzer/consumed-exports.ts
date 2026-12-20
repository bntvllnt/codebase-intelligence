import type { BuiltGraph } from "../graph/index.js";
import type { ParsedFile } from "../types/index.js";

function addToSet<K, V>(map: Map<K, Set<V>>, key: K, value: V): void {
  let entries = map.get(key);
  if (!entries) {
    entries = new Set<V>();
    map.set(key, entries);
  }
  entries.add(value);
}

export function collectConsumedExports(
  { graph, edges, callEdges }: BuiltGraph,
  parsedFiles: ReadonlyMap<string, ParsedFile>,
): Map<string, Set<string>> {
  const consumed = new Map<string, Set<string>>();
  const importedFiles = new Map<string, Set<string>>();
  const starReExports = new Map<string, Set<string>>();
  const explicitExports = new Map<string, Set<string>>();
  const fullyConsumed = new Set<string>();

  for (const [file, parsed] of parsedFiles) {
    explicitExports.set(file, new Set(parsed.exports.filter((item) => !item.isReExportedByStar).map((item) => item.name)));
    for (const entry of parsed.imports) {
      const target = entry.resolvedFrom;
      if (!graph.hasEdge(file, target)) continue;

      addToSet(importedFiles, file, target);
      if (entry.consumesAllExports) fullyConsumed.add(target);
      if (entry.isStarReExport) {
        addToSet(starReExports, file, target);
      } else {
        for (const name of entry.importedSymbols ?? entry.symbols) addToSet(consumed, target, name);
      }
    }
  }

  for (const edge of edges) {
    if (importedFiles.get(edge.source)?.has(edge.target)) continue;
    for (const name of edge.symbols) addToSet(consumed, edge.target, name);
  }

  for (const edge of callEdges) {
    const separator = edge.target.indexOf("::");
    if (separator === -1) continue;
    // Class method calls consume the class export.
    addToSet(consumed, edge.target.slice(0, separator), edge.calleeSymbol.split(".")[0]);
  }

  const barrelReferences = [...consumed].flatMap(([file, names]) =>
    starReExports.has(file) ? [[file, [...names]] as const] : [],
  );
  for (const [file, names] of barrelReferences) {
    for (const name of names) {
      if (name === "default" || name === "*") continue;
      propagateThroughStarExports(file, name, starReExports, explicitExports, consumed);
    }
  }

  for (const target of fullyConsumed) consumeAllExports(target, parsedFiles, starReExports, consumed);

  return consumed;
}

/** A namespace that escapes analysis consumes every export of its module and of whatever the module re-exports with `export *`. */
function consumeAllExports(
  target: string,
  parsedFiles: ReadonlyMap<string, ParsedFile>,
  starReExports: ReadonlyMap<string, ReadonlySet<string>>,
  consumed: Map<string, Set<string>>,
): void {
  const visited = new Set([target]);
  const pending = [target];
  for (const file of pending) {
    for (const exported of parsedFiles.get(file)?.exports ?? []) addToSet(consumed, file, exported.name);
    for (const source of starReExports.get(file) ?? []) {
      if (visited.has(source)) continue;
      visited.add(source);
      pending.push(source);
    }
  }
}

function propagateThroughStarExports(
  start: string,
  name: string,
  starReExports: ReadonlyMap<string, ReadonlySet<string>>,
  explicitExports: ReadonlyMap<string, ReadonlySet<string>>,
  consumed: Map<string, Set<string>>,
): void {
  if (explicitExports.get(start)?.has(name)) return;

  const visited = new Set([start]);
  const pending = [start];
  const barrels = new Map<string, Set<string>>();
  let provider: string | undefined;

  for (const file of pending) {
    if (explicitExports.get(file)?.has(name)) {
      // Conflicting wildcard exports cannot identify a unique provider.
      if (provider !== undefined) return;
      provider = file;
      continue;
    }

    for (const source of starReExports.get(file) ?? []) {
      addToSet(barrels, source, file);
      if (visited.has(source)) continue;
      visited.add(source);
      pending.push(source);
    }
  }

  if (provider === undefined) return;

  const used = new Set([provider]);
  // Walk back to the importing barrel so unrelated branches stay unconsumed.
  for (const file of used) {
    addToSet(consumed, file, name);
    for (const barrel of barrels.get(file) ?? []) used.add(barrel);
  }
}
