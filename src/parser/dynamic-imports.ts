import ts from "typescript";
import type { ParsedImport } from "../types/index.js";

/** Which exports of the imported module one `import()` expression uses. */
interface Consumption {
  symbols: Set<string>;
  importedSymbols: Set<string>;
  all: boolean;
  allLabel: string;
}

type TransparentWrapper =
  | ts.AwaitExpression
  | ts.ParenthesizedExpression
  | ts.NonNullExpression
  | ts.AsExpression
  | ts.SatisfiesExpression
  | ts.TypeAssertion;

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

function isTransparentWrapper(node: ts.Node): node is TransparentWrapper {
  return (
    ts.isAwaitExpression(node) ||
    ts.isParenthesizedExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isTypeAssertionExpression(node)
  );
}

function literalText(node: ts.Node): string | undefined {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isNumericLiteral(node)) {
    return node.text;
  }
  return undefined;
}

function literalSpecifier(node: ts.Expression): string | undefined {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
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

function isDeclarationName(identifier: ts.Identifier): boolean {
  const parent = identifier.parent;
  return (
    (ts.isVariableDeclaration(parent) ||
      ts.isParameter(parent) ||
      ts.isBindingElement(parent) ||
      ts.isFunctionDeclaration(parent) ||
      ts.isFunctionExpression(parent) ||
      ts.isClassDeclaration(parent) ||
      ts.isClassExpression(parent)) &&
    parent.name === identifier
  );
}

function isPropertyNameOnly(identifier: ts.Identifier): boolean {
  const parent = identifier.parent;
  return (
    (ts.isPropertyAccessExpression(parent) && parent.name === identifier) ||
    (ts.isQualifiedName(parent) && parent.right === identifier) ||
    (ts.isPropertyAssignment(parent) && parent.name === identifier) ||
    (ts.isBindingElement(parent) && parent.propertyName === identifier)
  );
}

function consumeNamespaceUse(identifier: ts.Identifier, consumption: Consumption): void {
  const parent = identifier.parent;
  if (ts.isPropertyAccessExpression(parent) && parent.expression === identifier) {
    consumeName(consumption, parent.name.text);
  } else if (ts.isQualifiedName(parent) && parent.left === identifier) {
    consumeName(consumption, parent.right.text);
  } else if (ts.isElementAccessExpression(parent) && parent.expression === identifier) {
    const key = literalText(parent.argumentExpression);
    if (key === undefined) consumeEverything(consumption);
    else consumeName(consumption, key);
  } else if (ts.isVariableDeclaration(parent) && parent.initializer === identifier && ts.isObjectBindingPattern(parent.name)) {
    consumeObjectPattern(parent.name, consumption);
  } else {
    consumeEverything(consumption);
  }
}

/**
 * Collects how a namespace binding is used inside `scope`. Any use that is not a
 * member access on the binding means the namespace escapes, so every export counts.
 * Same-named identifiers in nested scopes are attributed to this binding, which can
 * only consume more, never less.
 */
function consumeNamespaceBinding(binding: ts.Identifier, scope: ts.Node): Consumption {
  const consumption = createConsumption(`* as ${binding.text}`);

  function visit(node: ts.Node): void {
    if (
      ts.isIdentifier(node) &&
      node !== binding &&
      node.text === binding.text &&
      !isDeclarationName(node) &&
      !isPropertyNameOnly(node)
    ) {
      consumeNamespaceUse(node, consumption);
    }
    ts.forEachChild(node, visit);
  }

  visit(scope);
  return consumption;
}

function declarationScope(declaration: ts.VariableDeclaration): ts.Node {
  const list = declaration.parent;
  const isBlockScoped = ts.isVariableDeclarationList(list) && (list.flags & ts.NodeFlags.BlockScoped) !== 0;
  let scope: ts.Node = list;
  while (!ts.isSourceFile(scope)) {
    scope = scope.parent;
    if (ts.isFunctionLike(scope)) return scope;
    if (isBlockScoped && (ts.isBlock(scope) || ts.isModuleBlock(scope) || ts.isCaseBlock(scope))) return scope;
  }
  return scope;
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

function consumeThenCallback(call: ts.CallExpression): Consumption {
  const callback = call.arguments.at(0);
  if (callback === undefined) return createConsumption();
  if (!ts.isArrowFunction(callback) && !ts.isFunctionExpression(callback)) {
    return consumeEverything(createConsumption());
  }

  const parameter = callback.parameters.at(0);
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

/** Classifies what the surrounding code does with the module that `import()` produces. */
function consumptionOfImportCall(call: ts.CallExpression): Consumption {
  let outer: ts.Expression = call;
  let awaited = false;
  while (isTransparentWrapper(outer.parent)) {
    if (ts.isAwaitExpression(outer.parent)) awaited = true;
    outer = outer.parent;
  }

  const parent = outer.parent;
  if (ts.isExpressionStatement(parent) || ts.isVoidExpression(parent)) return createConsumption();

  if (ts.isPropertyAccessExpression(parent) && parent.expression === outer) {
    if (awaited) {
      const consumption = createConsumption();
      consumeName(consumption, parent.name.text);
      return consumption;
    }
    const thenCall = parent.name.text === "then" ? parent.parent : undefined;
    if (thenCall !== undefined && ts.isCallExpression(thenCall) && thenCall.expression === parent) {
      return consumeThenCallback(thenCall);
    }
  }

  if (awaited && ts.isElementAccessExpression(parent) && parent.expression === outer) {
    const key = literalText(parent.argumentExpression);
    if (key !== undefined) {
      const consumption = createConsumption();
      consumeName(consumption, key);
      return consumption;
    }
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
 *
 * @param isResolvableSpecifier Same filter the static import path applies (relative, absolute or aliased).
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
        const consumption = consumptionOfImportCall(node);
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
