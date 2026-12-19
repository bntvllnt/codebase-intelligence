import ts from "typescript";
import type { ParsedExport } from "../types/index.js";
import { computeCognitiveComplexity, computeComplexity } from "./complexity.js";
import { getExportType, hasModifier, nodeLocation } from "./declarations.js";
import { canHaveDeclarationTypeFacts, declarationTypeFactsFromChecker, declarationTypeFactsFromSyntax } from "./type-facts.js";

interface ExportCandidate {
  name: string;
  type: ParsedExport["type"];
  node: ts.Node;
  isDefault: boolean;
}

function parseExportSymbol(
  exportSymbol: ts.Symbol,
  sourceFile: ts.SourceFile,
  checker: ts.TypeChecker,
): ParsedExport | undefined {
  const exportName = exportSymbol.getName();
  const resolved = exportSymbol.flags & ts.SymbolFlags.Alias
    ? checker.getAliasedSymbol(exportSymbol)
    : exportSymbol;

  const declaration = resolved.getDeclarations()?.[0];
  if (!declaration) return undefined;

  const declSourceFile = declaration.getSourceFile();
  const isLocal = declSourceFile.fileName === sourceFile.fileName;

  return {
    name: exportName,
    type: getExportType(declaration),
    loc: isLocal ? nodeLocation(declSourceFile, declaration).loc : 1,
    isDefault: exportName === "default",
    complexity: isLocal ? computeComplexity(declaration) : 0,
    cognitiveComplexity: isLocal ? computeCognitiveComplexity(declaration) : 0,
    typeFacts: declarationTypeFactsFromChecker(exportName, declaration, checker),
  };
}

/** Exports of a file as the type checker sees them, following re-export aliases to their declarations. */
export function extractExports(sourceFile: ts.SourceFile, checker: ts.TypeChecker): ParsedExport[] {
  const moduleSymbol = checker.getSymbolAtLocation(sourceFile);
  if (!moduleSymbol) return [];

  const exports: ParsedExport[] = [];
  const seen = new Set<string>();
  for (const exportSymbol of checker.getExportsOfModule(moduleSymbol)) {
    const exportName = exportSymbol.getName();
    if (seen.has(exportName)) continue;
    seen.add(exportName);

    const parsed = parseExportSymbol(exportSymbol, sourceFile, checker);
    if (parsed) exports.push(parsed);
  }
  return exports;
}

function declaredExportCandidate(node: ts.Node, isDefault: boolean): ExportCandidate | undefined {
  if (ts.isFunctionDeclaration(node)) {
    return { name: isDefault ? "default" : (node.name?.text ?? "default"), type: "function", node, isDefault };
  }
  if (ts.isClassDeclaration(node)) {
    return { name: isDefault ? "default" : (node.name?.text ?? "default"), type: "class", node, isDefault };
  }
  if (ts.isInterfaceDeclaration(node)) return { name: node.name.text, type: "interface", node, isDefault: false };
  if (ts.isTypeAliasDeclaration(node)) return { name: node.name.text, type: "type", node, isDefault: false };
  if (ts.isEnumDeclaration(node)) return { name: node.name.text, type: "enum", node, isDefault: false };
  return undefined;
}

function variableExportCandidates(node: ts.VariableStatement): ExportCandidate[] {
  const candidates: ExportCandidate[] = [];
  for (const declaration of node.declarationList.declarations) {
    if (!ts.isIdentifier(declaration.name)) continue;
    candidates.push({ name: declaration.name.text, type: getExportType(declaration), node: declaration, isDefault: false });
  }
  return candidates;
}

function reExportCandidates(node: ts.ExportDeclaration): ExportCandidate[] {
  if (node.exportClause && ts.isNamedExports(node.exportClause)) {
    return node.exportClause.elements.map((element) => ({
      name: element.name.text,
      type: "variable",
      node: element,
      isDefault: false,
    }));
  }
  return node.exportClause ? [] : [{ name: "*", type: "variable", node, isDefault: false }];
}

function syntaxExportCandidates(node: ts.Node): ExportCandidate[] {
  if (ts.isExportAssignment(node)) return [{ name: "default", type: "variable", node, isDefault: true }];
  if (ts.isExportDeclaration(node)) return reExportCandidates(node);
  if (!hasModifier(node, ts.SyntaxKind.ExportKeyword)) return [];
  if (ts.isVariableStatement(node)) return variableExportCandidates(node);

  const declared = declaredExportCandidate(node, hasModifier(node, ts.SyntaxKind.DefaultKeyword));
  return declared ? [declared] : [];
}

function toParsedExport(candidate: ExportCandidate, sourceFile: ts.SourceFile): ParsedExport {
  const { name, type, node, isDefault } = candidate;
  return {
    name,
    type,
    loc: nodeLocation(sourceFile, node).loc,
    isDefault,
    complexity: computeComplexity(node),
    cognitiveComplexity: computeCognitiveComplexity(node),
    typeFacts: canHaveDeclarationTypeFacts(node) ? declarationTypeFactsFromSyntax(name, node) : undefined,
  };
}

/** Top-level exports of a file read from syntax only (used above the full-program file limit). */
export function extractExportsSyntax(sourceFile: ts.SourceFile): ParsedExport[] {
  const exports = new Map<string, ParsedExport>();
  ts.forEachChild(sourceFile, (node) => {
    for (const candidate of syntaxExportCandidates(node)) {
      if (!exports.has(candidate.name)) exports.set(candidate.name, toParsedExport(candidate, sourceFile));
    }
  });
  return [...exports.values()];
}
