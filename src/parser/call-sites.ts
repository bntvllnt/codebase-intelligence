import ts from "typescript";
import path from "path";
import type { CallSite } from "../types/index.js";

interface CallSiteContext {
  checker: ts.TypeChecker;
  rootDir: string;
  callerFile: string;
  seen: Set<string>;
  callSites: CallSite[];
}

interface Callee {
  file: string;
  symbol: string;
}

function qualifiedMemberName(container: ts.Node, memberName: string): string | undefined {
  return ts.isClassDeclaration(container) && container.name ? `${container.name.text}.${memberName}` : undefined;
}

function enclosingSymbolName(node: ts.Node): string | undefined {
  if (ts.isFunctionDeclaration(node) && node.name) return node.name.text;
  if (ts.isMethodDeclaration(node) && ts.isIdentifier(node.name)) {
    return qualifiedMemberName(node.parent, node.name.text) ?? node.name.text;
  }
  if ((ts.isArrowFunction(node) || ts.isFunctionExpression(node)) && ts.isVariableDeclaration(node.parent) && ts.isIdentifier(node.parent.name)) {
    return node.parent.name.text;
  }
  if (ts.isConstructorDeclaration(node)) return qualifiedMemberName(node.parent, "constructor");
  return undefined;
}

function getEnclosingSymbolName(node: ts.Node): string {
  for (let current = node.parent; !ts.isSourceFile(current); current = current.parent) {
    const name = enclosingSymbolName(current);
    if (name !== undefined) return name;
  }
  return "<module>";
}

function resolveCallee(call: ts.CallExpression, checker: ts.TypeChecker, rootDir: string): Callee | undefined {
  const symbol = checker.getSymbolAtLocation(call.expression);
  if (!symbol) return undefined;

  const resolved = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  const declaration = resolved.getDeclarations()?.[0];
  if (!declaration) return undefined;

  const file = path.relative(rootDir, declaration.getSourceFile().fileName);
  if (file.startsWith("..") || path.isAbsolute(file)) return undefined;

  const methodName = ts.isMethodDeclaration(declaration) && ts.isIdentifier(declaration.name)
    ? qualifiedMemberName(declaration.parent, declaration.name.text)
    : undefined;
  return { file, symbol: methodName ?? resolved.getName() };
}

function recordCall(call: ts.CallExpression, context: CallSiteContext): void {
  const callee = resolveCallee(call, context.checker, context.rootDir);
  if (!callee?.file || !callee.symbol) return;

  const callerSymbol = getEnclosingSymbolName(call);
  const key = `${callerSymbol}->${callee.file}::${callee.symbol}`;
  if (context.seen.has(key)) return;
  context.seen.add(key);
  context.callSites.push({
    callerFile: context.callerFile,
    callerSymbol,
    calleeFile: callee.file,
    calleeSymbol: callee.symbol,
    confidence: "type-resolved",
  });
}

function visitCalls(node: ts.Node, context: CallSiteContext): void {
  if (ts.isCallExpression(node)) recordCall(node, context);
  ts.forEachChild(node, (child) => {
    visitCalls(child, context);
  });
}

/** Resolved call sites of a file: each distinct caller-to-callee pair inside the project, found through the type checker. */
export function extractCallSites(sourceFile: ts.SourceFile, checker: ts.TypeChecker, rootDir: string): CallSite[] {
  const context: CallSiteContext = {
    checker,
    rootDir,
    callerFile: path.relative(rootDir, sourceFile.fileName),
    seen: new Set<string>(),
    callSites: [],
  };
  visitCalls(sourceFile, context);
  return context.callSites;
}
