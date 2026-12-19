import ts from "typescript";
import { locationOf } from "./ast-helpers.js";

export interface DependencyUse {
  packageName: string;
  specifier: string;
  file: string;
  line: number;
  isTypeOnly: boolean;
  isTestFile: boolean;
}

/** Where a node lives; fixed per file while walking its AST. */
export interface UseSite {
  sourceFile: ts.SourceFile;
  file: string;
  isTestFile: boolean;
}

function packageNameFromSpecifier(specifier: string): string | null {
  if (specifier.startsWith(".") || specifier.startsWith("/") || specifier.startsWith("#")) return null;
  if (specifier.startsWith("node:")) return specifier;
  const [first, second] = specifier.split("/");
  if (!first) return null;
  if (first.startsWith("@")) return second ? `${first}/${second}` : first;
  return first;
}

function isTypeOnlyModuleReference(node: ts.ImportDeclaration | ts.ExportDeclaration): boolean {
  if (ts.isExportDeclaration(node)) {
    if (node.isTypeOnly) return true;
    if (!node.exportClause || !ts.isNamedExports(node.exportClause)) return false;
    return node.exportClause.elements.length > 0 && node.exportClause.elements.every((element) => element.isTypeOnly);
  }
  if (!node.importClause) return false;
  if (node.importClause.phaseModifier === ts.SyntaxKind.TypeKeyword) return true;
  if (node.importClause.name) return false;
  const bindings = node.importClause.namedBindings;
  if (!bindings || !ts.isNamedImports(bindings)) return false;
  return bindings.elements.length > 0 && bindings.elements.every((element) => element.isTypeOnly);
}

function useFromLiteral(literal: ts.StringLiteralLike, site: UseSite, isTypeOnly: boolean): DependencyUse | null {
  const packageName = packageNameFromSpecifier(literal.text);
  if (!packageName) return null;
  return {
    packageName,
    specifier: literal.text,
    file: site.file,
    line: locationOf(site.sourceFile, literal).line,
    isTypeOnly,
    isTestFile: site.isTestFile,
  };
}

function useFromModuleSpecifier(node: ts.ImportDeclaration | ts.ExportDeclaration, site: UseSite): DependencyUse | null {
  if (!node.moduleSpecifier || !ts.isStringLiteralLike(node.moduleSpecifier)) return null;
  return useFromLiteral(node.moduleSpecifier, site, isTypeOnlyModuleReference(node));
}

function useFromImportEquals(node: ts.ImportEqualsDeclaration, site: UseSite): DependencyUse | null {
  if (!ts.isExternalModuleReference(node.moduleReference)) return null;
  const expression = node.moduleReference.expression;
  return ts.isStringLiteralLike(expression) ? useFromLiteral(expression, site, node.isTypeOnly) : null;
}

function useFromCall(node: ts.CallExpression, site: UseSite): DependencyUse | null {
  const isRequireCall = ts.isIdentifier(node.expression) && node.expression.text === "require";
  const isDynamicImport = node.expression.kind === ts.SyntaxKind.ImportKeyword;
  if (!isRequireCall && !isDynamicImport) return null;
  if (node.arguments.length === 0) return null;
  const firstArg = node.arguments[0];
  return ts.isStringLiteralLike(firstArg) ? useFromLiteral(firstArg, site, false) : null;
}

function useFromImportType(node: ts.ImportTypeNode, site: UseSite): DependencyUse | null {
  const argument = node.argument;
  if (!ts.isLiteralTypeNode(argument) || !ts.isStringLiteralLike(argument.literal)) return null;
  return useFromLiteral(argument.literal, site, true);
}

/**
 * The external-package use introduced by one AST node: an import/export-from, `import x = require()`,
 * `require()` / `import()` call, or `import("pkg")` type. Relative and alias specifiers are not uses.
 */
export function dependencyUseFromNode(node: ts.Node, site: UseSite): DependencyUse | null {
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return useFromModuleSpecifier(node, site);
  if (ts.isImportEqualsDeclaration(node)) return useFromImportEquals(node, site);
  if (ts.isCallExpression(node)) return useFromCall(node, site);
  if (ts.isImportTypeNode(node)) return useFromImportType(node, site);
  return null;
}
