import ts from "typescript";
import type { SymbolTypeFacts } from "../types/index.js";
import { functionLikeOf } from "./declarations.js";
import {
  functionTypeFactsFromChecker,
  functionTypeFactsFromSyntax,
  typeParameterFacts,
} from "./function-type-facts.js";
import { extractTypeReferences } from "./type-references.js";

function declarationTypeParameters(declaration: ts.Declaration): ts.NodeArray<ts.TypeParameterDeclaration> | undefined {
  if (
    ts.isClassDeclaration(declaration) ||
    ts.isInterfaceDeclaration(declaration) ||
    ts.isTypeAliasDeclaration(declaration) ||
    ts.isFunctionDeclaration(declaration) ||
    ts.isMethodDeclaration(declaration) ||
    ts.isArrowFunction(declaration) ||
    ts.isFunctionExpression(declaration)
  ) {
    return declaration.typeParameters;
  }
  return undefined;
}

function declarationConsumes(name: string, declaration: ts.Declaration): string[] {
  const typeParameterNames = (declarationTypeParameters(declaration) ?? []).map((typeParameter) => typeParameter.name.text);
  const excluded = new Set([name, ...typeParameterNames]);
  return extractTypeReferences(declaration.getText()).filter((typeName) => !excluded.has(typeName));
}

function isShapeDeclaration(declaration: ts.Declaration): boolean {
  return ts.isInterfaceDeclaration(declaration)
    || ts.isTypeAliasDeclaration(declaration)
    || ts.isClassDeclaration(declaration)
    || ts.isEnumDeclaration(declaration);
}

function shapeTypeFactsFromChecker(name: string, declaration: ts.Declaration, checker: ts.TypeChecker): SymbolTypeFacts {
  const typeText = checker.typeToString(checker.getTypeAtLocation(declaration), declaration, ts.TypeFormatFlags.NoTruncation);
  const hasGenerics = ts.isInterfaceDeclaration(declaration) || ts.isTypeAliasDeclaration(declaration);
  return {
    signature: `${name}: ${typeText}`,
    parameters: [],
    returnType: typeText,
    typeParameters: hasGenerics ? typeParameterFacts(declaration.typeParameters) : [],
    consumes: declarationConsumes(name, declaration),
    produces: isShapeDeclaration(declaration) ? [name] : extractTypeReferences(typeText),
    confidence: "resolved",
  };
}

function typeAliasFactsFromSyntax(name: string, declaration: ts.TypeAliasDeclaration): SymbolTypeFacts {
  const typeText = declaration.type.getText();
  return {
    signature: `type ${name} = ${typeText}`,
    parameters: [],
    returnType: typeText,
    typeParameters: typeParameterFacts(declaration.typeParameters),
    consumes: declarationConsumes(name, declaration),
    produces: [name],
    confidence: "syntax",
  };
}

function namedShapeFactsFromSyntax(
  name: string,
  declaration: ts.InterfaceDeclaration | ts.ClassDeclaration | ts.EnumDeclaration,
  keyword: string,
): SymbolTypeFacts {
  const hasGenerics = !ts.isEnumDeclaration(declaration);
  return {
    signature: `${keyword} ${name}`,
    parameters: [],
    typeParameters: hasGenerics ? typeParameterFacts(declaration.typeParameters) : [],
    consumes: declarationConsumes(name, declaration),
    produces: [name],
    confidence: "syntax",
  };
}

function shapeTypeFactsFromSyntax(name: string, declaration: ts.Declaration): SymbolTypeFacts | undefined {
  if (ts.isTypeAliasDeclaration(declaration)) return typeAliasFactsFromSyntax(name, declaration);
  if (ts.isInterfaceDeclaration(declaration)) return namedShapeFactsFromSyntax(name, declaration, "interface");
  if (ts.isClassDeclaration(declaration)) return namedShapeFactsFromSyntax(name, declaration, "class");
  if (ts.isEnumDeclaration(declaration)) return namedShapeFactsFromSyntax(name, declaration, "enum");
  return undefined;
}

/** Type facts for a declaration, resolved through the type checker. */
export function declarationTypeFactsFromChecker(
  name: string,
  declaration: ts.Declaration,
  checker: ts.TypeChecker,
): SymbolTypeFacts | undefined {
  const functionLike = functionLikeOf(declaration);
  if (functionLike) return functionTypeFactsFromChecker(name, functionLike, checker);
  return shapeTypeFactsFromChecker(name, declaration, checker);
}

/** Type facts for a declaration, read from annotations only (no type checker). */
export function declarationTypeFactsFromSyntax(name: string, declaration: ts.Declaration): SymbolTypeFacts | undefined {
  const functionLike = functionLikeOf(declaration);
  if (functionLike) return functionTypeFactsFromSyntax(name, functionLike);
  return shapeTypeFactsFromSyntax(name, declaration);
}

/** True for node kinds that carry type facts (functions, classes, interfaces, aliases, enums, variables, members). */
export function canHaveDeclarationTypeFacts(node: ts.Node): node is ts.Declaration {
  return ts.isFunctionDeclaration(node)
    || ts.isClassDeclaration(node)
    || ts.isInterfaceDeclaration(node)
    || ts.isTypeAliasDeclaration(node)
    || ts.isEnumDeclaration(node)
    || ts.isVariableDeclaration(node)
    || ts.isMethodDeclaration(node)
    || ts.isConstructorDeclaration(node);
}
