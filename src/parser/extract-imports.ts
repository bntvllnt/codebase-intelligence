import ts from "typescript";
import type { ParsedImport } from "../types/index.js";
import { findMatchingAlias, type PathAlias } from "./path-aliases.js";

function localSpecifier(specifier: ts.Expression | undefined, aliases: PathAlias[]): string | undefined {
  if (!specifier || !ts.isStringLiteral(specifier)) return undefined;
  const from = specifier.text;
  const isRelative = from.startsWith(".") || from.startsWith("/");
  return isRelative || findMatchingAlias(from, aliases) !== undefined ? from : undefined;
}

function importedSymbols(importClause: ts.ImportClause | undefined): string[] {
  if (!importClause) return [];
  const symbols: string[] = [];
  if (importClause.name) symbols.push("default");

  const bindings = importClause.namedBindings;
  if (bindings && ts.isNamedImports(bindings)) {
    symbols.push(...bindings.elements.map((element) => element.name.text));
  } else if (bindings && ts.isNamespaceImport(bindings)) {
    symbols.push(`* as ${bindings.name.text}`);
  }
  return symbols;
}

function reExportedSymbols(exportClause: ts.NamedExportBindings | undefined): string[] {
  if (!exportClause) return ["*"];
  return ts.isNamedExports(exportClause) ? exportClause.elements.map((element) => element.name.text) : [];
}

function parseImportDeclaration(node: ts.ImportDeclaration, aliases: PathAlias[]): ParsedImport | undefined {
  const from = localSpecifier(node.moduleSpecifier, aliases);
  if (from === undefined) return undefined;

  const isTypeOnly = node.importClause !== undefined && ts.isTypeOnlyImportDeclaration(node.importClause);
  return { from, resolvedFrom: "", symbols: importedSymbols(node.importClause), isTypeOnly };
}

function parseReExport(node: ts.ExportDeclaration, aliases: PathAlias[]): ParsedImport | undefined {
  const from = localSpecifier(node.moduleSpecifier, aliases);
  if (from === undefined) return undefined;

  return { from, resolvedFrom: "", symbols: reExportedSymbols(node.exportClause), isTypeOnly: node.isTypeOnly };
}

/** Relative and alias-resolved imports and re-exports of a file; bare package imports are skipped. */
export function extractImports(sourceFile: ts.SourceFile, aliases: PathAlias[]): ParsedImport[] {
  const imports: ParsedImport[] = [];
  ts.forEachChild(sourceFile, (node) => {
    let parsed: ParsedImport | undefined;
    if (ts.isImportDeclaration(node)) parsed = parseImportDeclaration(node, aliases);
    else if (ts.isExportDeclaration(node)) parsed = parseReExport(node, aliases);
    if (parsed) imports.push(parsed);
  });
  return imports;
}
