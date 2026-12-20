import ts from "typescript";

/**
 * Syntactic scope resolution for one variable. It needs no type checker, so the answer is
 * the same in full-program and AST-only analysis. It models parameters, `var` hoisting,
 * block-scoped declarations, `for` heads, `catch` variables, module-level declarations and
 * the names of function and class expressions. A function's names are visible in its parameters,
 * return type and body only, not in its computed name or decorators. It does not model `eval` or `with`.
 */

type ForLoop = ts.ForStatement | ts.ForInStatement | ts.ForOfStatement;

const scopeNamesCache = new WeakMap<ts.Node, ReadonlySet<string>>();
const hoistedNamesCache = new WeakMap<ts.Node, ReadonlySet<string>>();

function memoized(
  cache: WeakMap<ts.Node, ReadonlySet<string>>,
  node: ts.Node,
  collect: (into: Set<string>) => void,
): ReadonlySet<string> {
  const cached = cache.get(node);
  if (cached !== undefined) return cached;
  const names = new Set<string>();
  collect(names);
  cache.set(node, names);
  return names;
}

function collectBindingNames(name: ts.BindingName, into: Set<string>): void {
  if (ts.isIdentifier(name)) {
    into.add(name.text);
    return;
  }
  for (const element of name.elements) {
    if (ts.isBindingElement(element)) collectBindingNames(element.name, into);
  }
}

function isBlockScoped(list: ts.VariableDeclarationList): boolean {
  return (list.flags & ts.NodeFlags.BlockScoped) !== 0;
}

function isForLoop(node: ts.Node): node is ForLoop {
  return ts.isForStatement(node) || ts.isForInStatement(node) || ts.isForOfStatement(node);
}

function collectLexicalNames(statements: readonly ts.Statement[], into: Set<string>): void {
  for (const statement of statements) {
    if (ts.isVariableStatement(statement) && isBlockScoped(statement.declarationList)) {
      for (const declaration of statement.declarationList.declarations) collectBindingNames(declaration.name, into);
    } else if (
      (ts.isFunctionDeclaration(statement) ||
        ts.isClassDeclaration(statement) ||
        ts.isEnumDeclaration(statement) ||
        ts.isModuleDeclaration(statement)) &&
      statement.name !== undefined &&
      ts.isIdentifier(statement.name)
    ) {
      into.add(statement.name.text);
    }
  }
}

function collectImportNames(statements: readonly ts.Statement[], into: Set<string>): void {
  for (const statement of statements) {
    if (ts.isImportEqualsDeclaration(statement)) {
      into.add(statement.name.text);
    } else if (ts.isImportDeclaration(statement) && statement.importClause !== undefined) {
      const { name, namedBindings } = statement.importClause;
      if (name !== undefined) into.add(name.text);
      if (namedBindings === undefined) continue;
      if (ts.isNamespaceImport(namedBindings)) into.add(namedBindings.name.text);
      else for (const specifier of namedBindings.elements) into.add(specifier.name.text);
    }
  }
}

function isVarScope(node: ts.Node): boolean {
  return ts.isFunctionLike(node) || ts.isClassStaticBlockDeclaration(node);
}

function collectVarNames(root: ts.Node, into: Set<string>): void {
  ts.forEachChild(root, (child) => {
    if (isVarScope(child)) return;
    if (ts.isVariableDeclarationList(child) && !isBlockScoped(child)) {
      for (const declaration of child.declarations) collectBindingNames(declaration.name, into);
    }
    collectVarNames(child, into);
  });
}

/** Names a scope node declares for everything inside it. For a function this is its parameter scope. */
function scopeNames(scope: ts.Node): ReadonlySet<string> {
  return memoized(scopeNamesCache, scope, (names) => {
    if (ts.isSourceFile(scope)) {
      collectLexicalNames(scope.statements, names);
      collectImportNames(scope.statements, names);
      collectVarNames(scope, names);
    } else if (ts.isBlock(scope) || ts.isModuleBlock(scope)) {
      collectLexicalNames(scope.statements, names);
    } else if (ts.isCaseBlock(scope)) {
      for (const clause of scope.clauses) collectLexicalNames(clause.statements, names);
    } else if (ts.isFunctionLike(scope)) {
      for (const parameter of scope.parameters) collectBindingNames(parameter.name, names);
      if (ts.isFunctionExpression(scope) && scope.name !== undefined) names.add(scope.name.text);
    } else if (ts.isClassStaticBlockDeclaration(scope)) {
      collectVarNames(scope, names);
    } else if (ts.isClassExpression(scope) && scope.name !== undefined) {
      names.add(scope.name.text);
    } else if (ts.isCatchClause(scope) && scope.variableDeclaration !== undefined) {
      collectBindingNames(scope.variableDeclaration.name, names);
    } else if (
      isForLoop(scope) &&
      scope.initializer !== undefined &&
      ts.isVariableDeclarationList(scope.initializer) &&
      isBlockScoped(scope.initializer)
    ) {
      for (const declaration of scope.initializer.declarations) collectBindingNames(declaration.name, names);
    }
  });
}

/** `var` names hoisted to a function body. Parameter defaults are evaluated in the parameter scope and do not see them. */
function hoistedNames(fn: ts.Node): ReadonlySet<string> {
  return memoized(hoistedNamesCache, fn, (names) => {
    collectVarNames(fn, names);
  });
}

function functionBody(fn: ts.SignatureDeclaration): ts.Node | undefined {
  return "body" in fn ? fn.body : undefined;
}

/**
 * Whether `scope` declares `name` for a use that reaches it through the child `from`, which the use
 * reached through `via`. A function declares its parameters and body names only for its parameters,
 * return type and body. Its own name (a computed method name), the decorators of the function and of
 * its parameters, and its type parameters are evaluated in the enclosing scope.
 */
function declares(scope: ts.Node, from: ts.Node, via: ts.Node, name: string): boolean {
  if (!ts.isFunctionLike(scope)) return scopeNames(scope).has(name);
  if ((ts.isParameter(from) && !ts.isDecorator(via)) || from === scope.type) return scopeNames(scope).has(name);
  return from === functionBody(scope) && (scopeNames(scope).has(name) || hoistedNames(scope).has(name));
}

/** The parts of `scope` in which `binding` is visible, so reads in a computed name or a parameter default are not attributed to a body `var`. */
function visibleRoots(binding: ts.Identifier, scope: ts.Node): ts.Node[] {
  if (!ts.isFunctionLike(scope)) return [scope];
  const body = functionBody(scope);
  const bodyRoots = body === undefined ? [] : [body];
  if (!ts.isParameter(binding.parent)) return bodyRoots;
  return [...scope.parameters, ...(scope.type === undefined ? [] : [scope.type]), ...bodyRoots];
}

/** Whether some scope between `use` and `boundary` (exclusive; the whole chain when undefined) declares its name. */
function isDeclaredInside(use: ts.Identifier, boundary: ts.Node | undefined): boolean {
  let via: ts.Node = use;
  let from: ts.Node = use;
  let scope: ts.Node | undefined = use.parent;
  while (scope !== undefined && scope !== boundary) {
    if (declares(scope, from, via, use.text)) return true;
    via = from;
    from = scope;
    scope = ts.isSourceFile(scope) ? undefined : scope.parent;
  }
  return false;
}

/**
 * Whether an identifier reads a variable. Declaration names, property and member names,
 * labels and type names are only spelled like a variable, so they are not reads.
 *
 * @param identifier Any identifier in a parsed source file.
 * @returns False for names that merely share their spelling with a variable.
 */
export function isReference(identifier: ts.Identifier): boolean {
  const parent = identifier.parent;
  if (ts.isShorthandPropertyAssignment(parent)) return true;
  if (ts.isExportSpecifier(parent)) return (parent.propertyName ?? parent.name) === identifier;
  if (ts.isQualifiedName(parent)) return parent.left === identifier;
  if (ts.isBindingElement(parent) && parent.propertyName === identifier) return false;
  if (ts.isLabeledStatement(parent) || ts.isBreakOrContinueStatement(parent)) return false;
  if (ts.isTypeReferenceNode(parent)) return false;
  return !("name" in parent && parent.name === identifier);
}

/**
 * Whether a read names an ambient global such as `undefined`: no enclosing scope up to
 * the source file declares the name. A name that is declared, or cannot be resolved, is not the global.
 *
 * @param identifier A read of a variable.
 * @returns True only when nothing in the file shadows the global of that name.
 */
export function isUnshadowedGlobal(identifier: ts.Identifier): boolean {
  return !isDeclaredInside(identifier, undefined);
}

/**
 * The node that bounds a variable declaration: the nearest function or source file for `var`,
 * the nearest block for `let` and `const`, and the loop itself for a `for` head.
 *
 * @param declaration A variable declaration whose name is an identifier.
 * @returns The scope node in which the declared name is visible.
 */
export function declarationScope(declaration: ts.VariableDeclaration): ts.Node {
  const list = declaration.parent;
  const blockScoped = ts.isVariableDeclarationList(list) && isBlockScoped(list);
  const loop = list.parent;
  if (blockScoped && isForLoop(loop) && loop.initializer === list) return loop;

  let scope: ts.Node = list;
  while (!ts.isSourceFile(scope)) {
    scope = scope.parent;
    if (ts.isFunctionLike(scope)) return scope;
    if (blockScoped && (ts.isBlock(scope) || ts.isModuleBlock(scope) || ts.isCaseBlock(scope))) return scope;
  }
  return scope;
}

/**
 * Every read of the variable declared by `binding`. A nested declaration of the same name
 * shadows it, so reads inside that declaration's scope belong to the nested variable.
 *
 * @param binding The declaring identifier.
 * @param scope The node that bounds the variable, from {@link declarationScope} or a function that owns the parameter.
 * @returns Identifiers inside `scope` that resolve to `binding`.
 */
export function referencesTo(binding: ts.Identifier, scope: ts.Node): ts.Identifier[] {
  const references: ts.Identifier[] = [];

  function visit(node: ts.Node): void {
    if (
      ts.isIdentifier(node) &&
      node !== binding &&
      node.text === binding.text &&
      isReference(node) &&
      !isDeclaredInside(node, scope)
    ) {
      references.push(node);
    }
    ts.forEachChild(node, visit);
  }

  for (const root of visibleRoots(binding, scope)) visit(root);
  return references;
}
