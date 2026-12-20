import ts from "typescript";
import type { ParsedImport } from "../types/index.js";
import { declarationScope, isReference, isUnshadowedGlobal, referencesTo } from "./binding-scope.js";

/** Which exports of the imported module one `import()` expression uses. */
interface Consumption {
  symbols: Set<string>;
  importedSymbols: Set<string>;
  all: boolean;
  allLabel: string;
}

type TypeOnlyWrapper =
  | ts.ParenthesizedExpression
  | ts.NonNullExpression
  | ts.AsExpression
  | ts.SatisfiesExpression
  | ts.TypeAssertion;

type TransparentWrapper = ts.AwaitExpression | TypeOnlyWrapper;

interface PromiseMethodCall {
  call: ts.CallExpression;
  name: "then" | "catch" | "finally";
}

function createConsumption(allLabel = "*"): Consumption {
  return { symbols: new Set(), importedSymbols: new Set(), all: false, allLabel };
}

function consumeName(consumption: Consumption, imported: string, local = imported): void {
  consumption.importedSymbols.add(imported);
  consumption.symbols.add(local);
}

function consumeEverything(consumption: Consumption): Consumption {
  consumption.all = true;
  return consumption;
}

function consumeOnly(name: string): Consumption {
  const consumption = createConsumption();
  consumeName(consumption, name);
  return consumption;
}

/** Parentheses and type assertions change no runtime value, so they never change what a use of a namespace does. */
function isTypeOnlyWrapper(node: ts.Node): node is TypeOnlyWrapper {
  return (
    ts.isParenthesizedExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isTypeAssertionExpression(node)
  );
}

function isTransparentWrapper(node: ts.Node): node is TransparentWrapper {
  return ts.isAwaitExpression(node) || isTypeOnlyWrapper(node);
}

function unwrap(expression: ts.Expression): ts.Expression {
  let current = expression;
  while (isTransparentWrapper(current)) current = current.expression;
  return current;
}

function literalText(node: ts.Node): string | undefined {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isNumericLiteral(node)) {
    return node.text;
  }
  return undefined;
}

function literalSpecifier(node: ts.Expression): string | undefined {
  const value = unwrap(node);
  if (ts.isStringLiteral(value) || ts.isNoSubstitutionTemplateLiteral(value)) return value.text;
  return undefined;
}

function propertyKey(name: ts.PropertyName): string | undefined {
  if (ts.isIdentifier(name)) return name.text;
  if (ts.isComputedPropertyName(name)) return literalText(name.expression);
  return literalText(name);
}

function consumeObjectPattern(pattern: ts.ObjectBindingPattern, consumption: Consumption): void {
  for (const element of pattern.elements) {
    const key = element.propertyName
      ? propertyKey(element.propertyName)
      : ts.isIdentifier(element.name)
        ? element.name.text
        : undefined;
    if (element.dotDotDotToken || key === undefined) {
      consumeEverything(consumption);
      continue;
    }
    consumeName(consumption, key, ts.isIdentifier(element.name) ? element.name.text : key);
  }
}

function consumeNamespaceUse(identifier: ts.Identifier, consumption: Consumption): void {
  let use: ts.Expression = identifier;
  while (isTypeOnlyWrapper(use.parent) && use.parent.expression === use) use = use.parent;
  const parent = use.parent;
  if (ts.isPropertyAccessExpression(parent) && parent.expression === use) {
    consumeName(consumption, parent.name.text);
  } else if (ts.isQualifiedName(parent) && parent.left === use) {
    consumeName(consumption, parent.right.text);
  } else if (ts.isElementAccessExpression(parent) && parent.expression === use) {
    const key = literalText(parent.argumentExpression);
    if (key === undefined) consumeEverything(consumption);
    else consumeName(consumption, key);
  } else if (ts.isVariableDeclaration(parent) && parent.initializer === use && ts.isObjectBindingPattern(parent.name)) {
    consumeObjectPattern(parent.name, consumption);
  } else {
    consumeEverything(consumption);
  }
}

/**
 * Collects how a namespace binding is used inside `scope`. References are resolved by
 * binding, so a nested parameter, variable or catch variable of the same name is a different
 * variable and its uses are skipped. Any use that is not a member access on the binding means
 * the namespace escapes, so every export counts.
 */
function consumeNamespaceBinding(binding: ts.Identifier, scope: ts.Node): Consumption {
  const consumption = createConsumption(`* as ${binding.text}`);
  for (const reference of referencesTo(binding, scope)) consumeNamespaceUse(reference, consumption);
  return consumption;
}

function isExportedDeclaration(declaration: ts.VariableDeclaration): boolean {
  return (ts.getCombinedModifierFlags(declaration) & ts.ModifierFlags.Export) !== 0;
}

function consumeDeclaration(declaration: ts.VariableDeclaration): Consumption {
  if (ts.isObjectBindingPattern(declaration.name)) {
    const consumption = createConsumption();
    consumeObjectPattern(declaration.name, consumption);
    return consumption;
  }
  if (ts.isIdentifier(declaration.name)) {
    if (isExportedDeclaration(declaration)) return consumeEverything(createConsumption(`* as ${declaration.name.text}`));
    return consumeNamespaceBinding(declaration.name, declarationScope(declaration));
  }
  return consumeEverything(createConsumption());
}

function decoratorsOf(node: ts.Node): readonly ts.Decorator[] {
  return ts.canHaveDecorators(node) ? (ts.getDecorators(node) ?? []) : [];
}

/**
 * The parts of a nested regular function that are evaluated in the enclosing scope: a computed name and the
 * decorators of the function and of its parameters. Its parameters, defaults and body see its own `arguments`.
 */
function partsInEnclosingScope(fn: ts.SignatureDeclaration): ts.Node[] {
  return [...(fn.name === undefined ? [] : [fn.name]), ...decoratorsOf(fn), ...fn.parameters.flatMap(decoratorsOf)];
}

/** A regular function can read its arguments through the implicit `arguments` object, which no parameter name tracks. */
function readsImplicitArguments(callback: ts.FunctionExpression): boolean {
  let found = false;

  function visit(node: ts.Node): void {
    if (found) return;
    if (ts.isIdentifier(node) && node.text === "arguments" && isReference(node)) {
      found = true;
      return;
    }
    if (ts.isFunctionLike(node) && !ts.isArrowFunction(node)) {
      partsInEnclosingScope(node).forEach(visit);
      return;
    }
    ts.forEachChild(node, visit);
  }

  ts.forEachChild(callback, visit);
  return found;
}

/** The first parameter that receives a runtime argument. A leading TypeScript `this` parameter is erased. */
function firstRuntimeParameter(callback: ts.ArrowFunction | ts.FunctionExpression): ts.ParameterDeclaration | undefined {
  return callback.parameters.find((parameter) => !(ts.isIdentifier(parameter.name) && parameter.name.text === "this"));
}

function consumeThenHandler(handler: ts.Expression): Consumption {
  const callback = unwrap(handler);
  if (!ts.isArrowFunction(callback) && !ts.isFunctionExpression(callback)) {
    return consumeEverything(createConsumption());
  }
  if (ts.isFunctionExpression(callback) && readsImplicitArguments(callback)) {
    return consumeEverything(createConsumption());
  }

  const parameter = firstRuntimeParameter(callback);
  if (parameter === undefined) return createConsumption();
  if (parameter.dotDotDotToken) return consumeEverything(createConsumption());
  if (ts.isObjectBindingPattern(parameter.name)) {
    const consumption = createConsumption();
    consumeObjectPattern(parameter.name, consumption);
    return consumption;
  }
  if (ts.isIdentifier(parameter.name)) return consumeNamespaceBinding(parameter.name, callback);
  return consumeEverything(createConsumption());
}

/**
 * `then()` skips arguments that are not callable, so the module passes through to the next link of the chain.
 * The name `undefined` only counts when it is the global; a parameter or variable of that name is an unknown handler.
 */
function isIgnoredByThen(argument: ts.Expression): boolean {
  const value = unwrap(argument);
  return (
    value.kind === ts.SyntaxKind.NullKeyword ||
    value.kind === ts.SyntaxKind.TrueKeyword ||
    value.kind === ts.SyntaxKind.FalseKeyword ||
    ts.isLiteralExpression(value) ||
    ts.isVoidExpression(value) ||
    (ts.isIdentifier(value) && value.text === "undefined" && isUnshadowedGlobal(value))
  );
}

function promiseMethodCall(promise: ts.Expression): PromiseMethodCall | undefined {
  const access = promise.parent;
  if (!ts.isPropertyAccessExpression(access) || access.expression !== promise) return undefined;
  const call = access.parent;
  if (!ts.isCallExpression(call) || call.expression !== access) return undefined;
  const name = access.name.text;
  return name === "then" || name === "catch" || name === "finally" ? { call, name } : undefined;
}

/**
 * Classifies what the surrounding code does with the module that `import()` produces.
 * A promise chain that hands the module on unchanged (`then()` without a callable handler,
 * `catch()`, `finally()`) is followed to the next link; its callbacks never receive the module.
 */
function consumptionOfModule(value: ts.Expression, awaitedBefore: boolean): Consumption {
  let outer = value;
  let awaited = awaitedBefore;
  while (isTransparentWrapper(outer.parent)) {
    if (ts.isAwaitExpression(outer.parent)) awaited = true;
    outer = outer.parent;
  }

  const method = awaited ? undefined : promiseMethodCall(outer);
  if (method !== undefined) {
    const handler = method.name === "then" ? method.call.arguments.at(0) : undefined;
    if (handler === undefined || isIgnoredByThen(handler)) return consumptionOfModule(method.call, awaited);
    return consumeThenHandler(handler);
  }

  const parent = outer.parent;
  if (ts.isExpressionStatement(parent) || ts.isVoidExpression(parent)) return createConsumption();

  if (awaited && ts.isPropertyAccessExpression(parent) && parent.expression === outer) {
    return consumeOnly(parent.name.text);
  }

  if (awaited && ts.isElementAccessExpression(parent) && parent.expression === outer) {
    const key = literalText(parent.argumentExpression);
    if (key !== undefined) return consumeOnly(key);
  }

  if (awaited && ts.isVariableDeclaration(parent) && parent.initializer === outer) {
    return consumeDeclaration(parent);
  }

  return consumeEverything(createConsumption());
}

function isDynamicImportCall(node: ts.Node): node is ts.CallExpression {
  return ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword;
}

/**
 * Finds literal `import("...")` expressions at any depth and reports which exports of
 * the target each one consumes. Non-literal specifiers are skipped, like unresolvable static ones.
 * Parentheses and type-only wrappers around the specifier do not change its meaning.
 *
 * @param sourceFile Parsed source with parent pointers set.
 * @param isResolvableSpecifier Same filter the static import path applies (relative, absolute or aliased).
 * @returns One import per `import()` expression, flagged `isDynamic`, with the exports it consumes.
 */
export function extractDynamicImports(
  sourceFile: ts.SourceFile,
  isResolvableSpecifier: (specifier: string) => boolean,
): ParsedImport[] {
  const imports: ParsedImport[] = [];

  function visit(node: ts.Node): void {
    if (isDynamicImportCall(node)) {
      const argument = node.arguments.at(0);
      const specifier = argument === undefined ? undefined : literalSpecifier(argument);
      if (specifier !== undefined && isResolvableSpecifier(specifier)) {
        const consumption = consumptionOfModule(node, false);
        if (consumption.all) consumption.symbols.add(consumption.allLabel);
        imports.push({
          from: specifier,
          resolvedFrom: "",
          symbols: [...consumption.symbols],
          importedSymbols: [...consumption.importedSymbols],
          isTypeOnly: false,
          isDynamic: true,
          ...(consumption.all ? { consumesAllExports: true } : {}),
        });
      }
    }
    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
  return imports;
}
