import ts from "typescript";

/**
 * Syntactic scope resolution for one variable. It needs no type checker, so the answer is
 * the same in full-program and AST-only analysis. It models parameters, `var` hoisting,
 * block-scoped declarations, `for` heads, `catch` variables and the names of function and
 * class expressions. It does not model `eval` or `with`.
 */

const namesDeclaredByScope = new WeakMap<ts.Node, ReadonlySet<string>>();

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

function collectLexicalNames(statements: readonly ts.Statement[], into: Set<string>): void {
  for (const statement of statements) {
    if (ts.isVariableStatement(statement) && isBlockScoped(statement.declarationList)) {
      for (const declaration of statement.declarationList.declarations) collectBindingNames(declaration.name, into);
    } else if (
      (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement) || ts.isEnumDeclaration(statement)) &&
      statement.name !== undefined
    ) {
      into.add(statement.name.text);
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

function namesDeclaredIn(scope: ts.Node): ReadonlySet<string> {
  const cached = namesDeclaredByScope.get(scope);
  if (cached !== undefined) return cached;

  const names = new Set<string>();
  if (ts.isBlock(scope) || ts.isModuleBlock(scope)) {
    collectLexicalNames(scope.statements, names);
  } else if (ts.isCaseBlock(scope)) {
    for (const clause of scope.clauses) collectLexicalNames(clause.statements, names);
  } else if (ts.isFunctionLike(scope)) {
    for (const parameter of scope.parameters) collectBindingNames(parameter.name, names);
    if (ts.isFunctionExpression(scope) && scope.name !== undefined) names.add(scope.name.text);
    collectVarNames(scope, names);
  } else if (ts.isClassStaticBlockDeclaration(scope)) {
    collectVarNames(scope, names);
  } else if (ts.isClassExpression(scope) && scope.name !== undefined) {
    names.add(scope.name.text);
  } else if (ts.isCatchClause(scope) && scope.variableDeclaration !== undefined) {
    collectBindingNames(scope.variableDeclaration.name, names);
  } else if (
    (ts.isForStatement(scope) || ts.isForInStatement(scope) || ts.isForOfStatement(scope)) &&
    scope.initializer !== undefined &&
    ts.isVariableDeclarationList(scope.initializer) &&
    isBlockScoped(scope.initializer)
  ) {
    for (const declaration of scope.initializer.declarations) collectBindingNames(declaration.name, names);
  }

  namesDeclaredByScope.set(scope, names);
  return names;
}

function isShadowed(use: ts.Identifier, scope: ts.Node): boolean {
  for (let node: ts.Node = use.parent; node !== scope && !ts.isSourceFile(node); node = node.parent) {
    if (namesDeclaredIn(node).has(use.text)) return true;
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
 * The node that bounds a variable declaration: the nearest function or source file for `var`,
 * the nearest block for `let` and `const`.
 *
 * @param declaration A variable declaration whose name is an identifier.
 * @returns The scope node in which the declared name is visible.
 */
export function declarationScope(declaration: ts.VariableDeclaration): ts.Node {
  const list = declaration.parent;
  const blockScoped = ts.isVariableDeclarationList(list) && isBlockScoped(list);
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
      !isShadowed(node, scope)
    ) {
      references.push(node);
    }
    ts.forEachChild(node, visit);
  }

  visit(scope);
  return references;
}
