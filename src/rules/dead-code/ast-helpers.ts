import ts from "typescript";

export interface SourceLocation {
  line: number;
  column: number;
}

export function locationOf(sourceFile: ts.SourceFile, node: ts.Node): SourceLocation {
  const position = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
  return { line: position.line + 1, column: position.character + 1 };
}

function hasModifier(node: ts.Node, kind: ts.SyntaxKind): boolean {
  return ts.canHaveModifiers(node) && (ts.getModifiers(node)?.some((modifier) => modifier.kind === kind) ?? false);
}

export function isExported(node: ts.Node): boolean {
  return hasModifier(node, ts.SyntaxKind.ExportKeyword);
}

export function jsDocTagNames(node: ts.Node): Set<string> {
  return new Set(ts.getJSDocTags(node).map((tag) => tag.tagName.getText().replace(/^@/, "")));
}

export function propertyNameText(name: ts.PropertyName | ts.MemberName, sourceFile: ts.SourceFile): string | null {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) return name.text;
  if (ts.isPrivateIdentifier(name)) return name.getText(sourceFile).replace(/^#/, "");
  return null;
}

export function isPrivateClassMember(member: ts.ClassElement): member is ts.PropertyDeclaration | ts.MethodDeclaration | ts.GetAccessorDeclaration | ts.SetAccessorDeclaration {
  if (!("name" in member) || !member.name) return false;
  if (ts.isPrivateIdentifier(member.name)) return true;
  return hasModifier(member, ts.SyntaxKind.PrivateKeyword);
}

export function classMemberName(member: ts.ClassElement, sourceFile: ts.SourceFile): string | null {
  if (!("name" in member) || !member.name) return null;
  return propertyNameText(member.name, sourceFile);
}

/** The textual owner of a property access: `this`, a bare identifier, or the last property of a chain. */
export function propertyAccessOwner(expression: ts.Expression, sourceFile: ts.SourceFile): string | null {
  if (expression.kind === ts.SyntaxKind.ThisKeyword) return "this";
  if (ts.isIdentifier(expression)) return expression.text;
  if (ts.isPropertyAccessExpression(expression)) return propertyNameText(expression.name, sourceFile);
  return null;
}
