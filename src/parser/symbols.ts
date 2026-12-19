import ts from "typescript";
import type { ParsedExport, ParsedSymbol } from "../types/index.js";
import { computeCognitiveComplexity, computeComplexity } from "./complexity.js";
import { getExportType, hasModifier, nodeLocation } from "./declarations.js";
import { extractDuplicationFacts } from "./duplication.js";
import { declarationTypeFactsFromChecker, declarationTypeFactsFromSyntax } from "./type-facts.js";

interface SymbolCandidate {
  name: string;
  type: ParsedExport["type"];
  node: ts.Declaration;
  isDefault: boolean;
  isExported: boolean;
}

function toParsedSymbol(
  candidate: SymbolCandidate,
  sourceFile: ts.SourceFile,
  checker: ts.TypeChecker | undefined,
): ParsedSymbol {
  const { name, type, node, isDefault, isExported } = candidate;
  const typeFacts = checker
    ? declarationTypeFactsFromChecker(name, node, checker)
    : declarationTypeFactsFromSyntax(name, node);
  return {
    name,
    type,
    loc: nodeLocation(sourceFile, node).loc,
    isDefault,
    complexity: computeComplexity(node),
    cognitiveComplexity: computeCognitiveComplexity(node),
    isExported,
    typeFacts,
    duplication: extractDuplicationFacts(node, sourceFile),
  };
}

function memberCandidates(node: ts.ClassDeclaration, className: string): SymbolCandidate[] {
  const candidates: SymbolCandidate[] = [];
  for (const member of node.members) {
    if (ts.isMethodDeclaration(member) && ts.isIdentifier(member.name)) {
      candidates.push({ name: `${className}.${member.name.text}`, type: "function", node: member, isDefault: false, isExported: false });
    } else if (ts.isConstructorDeclaration(member)) {
      candidates.push({ name: `${className}.constructor`, type: "function", node: member, isDefault: false, isExported: false });
    }
  }
  return candidates;
}

function variableCandidates(node: ts.VariableStatement, isExported: boolean): SymbolCandidate[] {
  const candidates: SymbolCandidate[] = [];
  for (const declaration of node.declarationList.declarations) {
    if (!ts.isIdentifier(declaration.name)) continue;
    const type = getExportType(declaration);
    if (type === "function" || isExported) {
      candidates.push({ name: declaration.name.text, type, node: declaration, isDefault: false, isExported });
    }
  }
  return candidates;
}

function typeDeclarationCandidate(node: ts.Node, isExported: boolean): SymbolCandidate | undefined {
  if (ts.isInterfaceDeclaration(node)) return { name: node.name.text, type: "interface", node, isDefault: false, isExported };
  if (ts.isTypeAliasDeclaration(node)) return { name: node.name.text, type: "type", node, isDefault: false, isExported };
  if (ts.isEnumDeclaration(node)) return { name: node.name.text, type: "enum", node, isDefault: false, isExported };
  return undefined;
}

function symbolCandidates(node: ts.Node): SymbolCandidate[] {
  const isExported = hasModifier(node, ts.SyntaxKind.ExportKeyword);
  const isDefault = hasModifier(node, ts.SyntaxKind.DefaultKeyword);

  if (ts.isFunctionDeclaration(node) && node.name) {
    return [{ name: isDefault ? "default" : node.name.text, type: "function", node, isDefault, isExported }];
  }
  if (ts.isClassDeclaration(node) && node.name) {
    const classSymbol: SymbolCandidate = { name: isDefault ? "default" : node.name.text, type: "class", node, isDefault, isExported };
    return [classSymbol, ...memberCandidates(node, node.name.text)];
  }
  if (ts.isVariableStatement(node)) return variableCandidates(node, isExported);
  const typeDeclaration = typeDeclarationCandidate(node, isExported);
  return typeDeclaration ? [typeDeclaration] : [];
}

function collectSymbols(sourceFile: ts.SourceFile, checker: ts.TypeChecker | undefined): ParsedSymbol[] {
  const symbols = new Map<string, ParsedSymbol>();
  const visit = (node: ts.Node): void => {
    for (const candidate of symbolCandidates(node)) {
      const key = `${candidate.name}\0${candidate.type}`;
      if (!symbols.has(key)) symbols.set(key, toParsedSymbol(candidate, sourceFile, checker));
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return [...symbols.values()];
}

/** Every function, class, method, interface, type, enum and exported variable of a file, with type-checker facts. */
export function extractSymbols(sourceFile: ts.SourceFile, checker: ts.TypeChecker): ParsedSymbol[] {
  return collectSymbols(sourceFile, checker);
}

/** Same symbols as `extractSymbols`, read from syntax only (used above the full-program file limit). */
export function extractSymbolsSyntax(sourceFile: ts.SourceFile): ParsedSymbol[] {
  return collectSymbols(sourceFile, undefined);
}
