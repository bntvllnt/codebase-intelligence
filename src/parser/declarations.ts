import ts from "typescript";
import type { ParsedExport } from "../types/index.js";

export type FunctionLikeWithBody =
  | ts.FunctionDeclaration
  | ts.MethodDeclaration
  | ts.ConstructorDeclaration
  | ts.ArrowFunction
  | ts.FunctionExpression;

const EXPORT_TYPE_BY_KIND = new Map<ts.SyntaxKind, ParsedExport["type"]>([
  [ts.SyntaxKind.FunctionDeclaration, "function"],
  [ts.SyntaxKind.MethodDeclaration, "function"],
  [ts.SyntaxKind.ArrowFunction, "function"],
  [ts.SyntaxKind.ClassDeclaration, "class"],
  [ts.SyntaxKind.InterfaceDeclaration, "interface"],
  [ts.SyntaxKind.TypeAliasDeclaration, "type"],
  [ts.SyntaxKind.EnumDeclaration, "enum"],
]);

/** True when the node carries the given modifier keyword (for example `export` or `default`). */
export function hasModifier(node: ts.Node, kind: ts.SyntaxKind): boolean {
  return ts.canHaveModifiers(node) && (ts.getModifiers(node)?.some((modifier) => modifier.kind === kind) ?? false);
}

/** Line span of a node: `loc` is the inclusive line count, `startLine`/`endLine` are zero-based. */
export function nodeLocation(sourceFile: ts.SourceFile, node: ts.Node): { loc: number; startLine: number; endLine: number } {
  const startLine = sourceFile.getLineAndCharacterOfPosition(node.getStart()).line;
  const endLine = sourceFile.getLineAndCharacterOfPosition(node.getEnd()).line;
  return { loc: endLine - startLine + 1, startLine, endLine };
}

/** True for an arrow function or function expression (the initializer shapes that make a variable a function). */
export function isFunctionExpressionLike(node: ts.Node | undefined): node is ts.ArrowFunction | ts.FunctionExpression {
  return node !== undefined && (ts.isArrowFunction(node) || ts.isFunctionExpression(node));
}

/** The function-like node a declaration stands for: itself, or the function a variable is initialised with. */
export function functionLikeOf(declaration: ts.Declaration): FunctionLikeWithBody | undefined {
  if (
    ts.isFunctionDeclaration(declaration) ||
    ts.isMethodDeclaration(declaration) ||
    ts.isConstructorDeclaration(declaration) ||
    isFunctionExpressionLike(declaration)
  ) {
    return declaration;
  }
  if (ts.isVariableDeclaration(declaration) && isFunctionExpressionLike(declaration.initializer)) {
    return declaration.initializer;
  }
  return undefined;
}

/** Classify a declaration as the export type reported to consumers (function, class, interface, type, enum, variable). */
export function getExportType(node: ts.Declaration): ParsedExport["type"] {
  const byKind = EXPORT_TYPE_BY_KIND.get(node.kind);
  if (byKind) return byKind;
  if (ts.isVariableDeclaration(node) && isFunctionExpressionLike(node.initializer)) return "function";
  return "variable";
}
