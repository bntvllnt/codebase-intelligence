import ts from "typescript";
import type {
  ParameterTypeFact,
  SymbolTypeFacts,
  TypeParameterFact,
} from "../types/index.js";
import { getVariableFunction } from "./callable.js";

type FunctionLikeWithBody =
  | ts.FunctionDeclaration
  | ts.MethodDeclaration
  | ts.ConstructorDeclaration
  | ts.ArrowFunction
  | ts.FunctionExpression;

const TYPE_REFERENCE_STOP_WORDS = new Set([
  "Array",
  "Date",
  "Error",
  "Map",
  "Promise",
  "Readonly",
  "ReadonlyArray",
  "Record",
  "Set",
  "WeakMap",
  "WeakSet",
]);

export function nodeLocation(sourceFile: ts.SourceFile, node: ts.Node): { loc: number; startLine: number; endLine: number } {
  const startLine = sourceFile.getLineAndCharacterOfPosition(node.getStart()).line;
  const endLine = sourceFile.getLineAndCharacterOfPosition(node.getEnd()).line;
  return { loc: endLine - startLine + 1, startLine, endLine };
}

function uniqueSorted(values: readonly string[]): string[] {
  return [...new Set(values)].sort((left, right) => left.localeCompare(right));
}

function typeReferencesIn(node: ts.Node | undefined, bound: ReadonlySet<string>): string[] {
  const names: string[] = [];

  function add(reference: ts.EntityName | undefined, scope: ReadonlySet<string>): void {
    if (!reference) return;
    if (ts.isIdentifier(reference) && scope.has(reference.text)) return;
    names.push(ts.isQualifiedName(reference) ? reference.right.text : reference.text);
  }

  function visit(current: ts.Node, enclosingScope: ReadonlySet<string>): void {
    if (ts.isConditionalTypeNode(current)) {
      const trueScope = new Set(enclosingScope);
      function collectInferredTypes(pattern: ts.Node): void {
        if (ts.isConditionalTypeNode(pattern)) return;
        if (ts.isInferTypeNode(pattern)) trueScope.add(pattern.typeParameter.name.text);
        ts.forEachChild(pattern, collectInferredTypes);
      }
      collectInferredTypes(current.extendsType);
      visit(current.checkType, enclosingScope);
      visit(current.extendsType, enclosingScope);
      visit(current.trueType, trueScope);
      visit(current.falseType, enclosingScope);
      return;
    }

    const parameters = declarationTypeParameters(current);
    const scope = parameters?.length
      ? new Set([...enclosingScope, ...parameters.map((parameter) => parameter.name.text)])
      : ts.isMappedTypeNode(current)
        ? new Set([...enclosingScope, current.typeParameter.name.text])
        : enclosingScope;
    if (ts.isTypeReferenceNode(current)) {
      add(current.typeName, scope);
    } else if (ts.isTypeQueryNode(current)) {
      add(current.exprName, scope);
    } else if (ts.isImportTypeNode(current)) {
      add(current.qualifier, scope);
    } else if (ts.isHeritageClause(current)) {
      for (const { expression } of current.types) {
        if (ts.isIdentifier(expression)) add(expression, scope);
        if (ts.isPropertyAccessExpression(expression) && ts.isIdentifier(expression.name)) names.push(expression.name.text);
      }
    }
    ts.forEachChild(current, (child) => {
      visit(child, scope);
    });
  }

  if (node) visit(node, bound);
  return uniqueSorted(names.filter((name) => !TYPE_REFERENCE_STOP_WORDS.has(name)));
}

function parameterName(parameter: ts.ParameterDeclaration): string {
  return ts.isIdentifier(parameter.name) ? parameter.name.text : parameter.name.getText();
}

function typeParameterFacts(typeParameters: ts.NodeArray<ts.TypeParameterDeclaration> | undefined): TypeParameterFact[] {
  if (!typeParameters) return [];
  return typeParameters.map((typeParameter) => ({
    name: typeParameter.name.text,
    constraint: typeParameter.constraint?.getText(),
    default: typeParameter.default?.getText(),
  }));
}

function declarationTypeParameters(declaration: ts.Node): ts.NodeArray<ts.TypeParameterDeclaration> | undefined {
  if (
    ts.isClassLike(declaration) ||
    ts.isInterfaceDeclaration(declaration) ||
    ts.isTypeAliasDeclaration(declaration) ||
    ts.isFunctionLike(declaration)
  ) {
    return declaration.typeParameters;
  }
  return undefined;
}

function declarationConsumes(name: string, declaration: ts.Declaration): string[] {
  return typeReferencesIn(declaration, new Set([name]));
}

function parameterFactsFromSyntax(parameters: ts.NodeArray<ts.ParameterDeclaration>): ParameterTypeFact[] {
  return parameters.map((parameter) => ({
    name: parameterName(parameter),
    type: parameter.type?.getText() ?? "unknown",
    optional: parameter.questionToken !== undefined || parameter.initializer !== undefined,
    rest: parameter.dotDotDotToken !== undefined,
  }));
}

function parameterFactsFromChecker(
  parameters: ts.NodeArray<ts.ParameterDeclaration>,
  signature: ts.Signature,
  checker: ts.TypeChecker,
  bound: ReadonlySet<string>,
): Array<{ fact: ParameterTypeFact; references: string[] }> {
  const signatureParameters = signature.getParameters();
  return parameters.map((parameter, index) => {
    const symbol = signatureParameters.at(index);
    const type = symbol !== undefined
      ? checker.getTypeOfSymbolAtLocation(symbol, parameter)
      : checker.getTypeAtLocation(parameter);
    const typeNode = parameter.type ?? checker.typeToTypeNode(type, parameter, ts.NodeBuilderFlags.NoTruncation);
    return {
      fact: {
        name: parameterName(parameter),
        type: checker.typeToString(type, parameter, ts.TypeFormatFlags.NoTruncation),
        optional: parameter.questionToken !== undefined || parameter.initializer !== undefined,
        rest: parameter.dotDotDotToken !== undefined,
      },
      references: typeReferencesIn(typeNode, bound),
    };
  });
}

function functionSignatureText(
  name: string,
  parameters: readonly ParameterTypeFact[],
  returnType: string | undefined,
  typeParameters: readonly TypeParameterFact[],
): string {
  const typeParameterText = typeParameters.length > 0
    ? `<${typeParameters.map((typeParameter) => {
      const constraint = typeParameter.constraint ? ` extends ${typeParameter.constraint}` : "";
      const defaultType = typeParameter.default ? ` = ${typeParameter.default}` : "";
      return `${typeParameter.name}${constraint}${defaultType}`;
    }).join(", ")}>`
    : "";
  const parameterText = parameters.map((parameter) => {
    const rest = parameter.rest ? "..." : "";
    const optional = parameter.optional && !parameter.rest ? "?" : "";
    return `${rest}${parameter.name}${optional}: ${parameter.type}`;
  }).join(", ");
  return `${name}${typeParameterText}(${parameterText}): ${returnType ?? "unknown"}`;
}

function functionTypeFactsFromChecker(
  name: string,
  declaration: FunctionLikeWithBody,
  checker: ts.TypeChecker,
): SymbolTypeFacts | undefined {
  const signature = checker.getSignatureFromDeclaration(declaration);
  if (!signature) return undefined;
  const typeParameters = typeParameterFacts(declaration.typeParameters);
  const bound = new Set(typeParameters.map((parameter) => parameter.name));
  const parameterDetails = parameterFactsFromChecker(declaration.parameters, signature, checker, bound);
  const parameters = parameterDetails.map(({ fact }) => fact);
  const result = checker.getReturnTypeOfSignature(signature);
  const returnType = checker.typeToString(result, declaration, ts.TypeFormatFlags.NoTruncation);
  const returnNode = declaration.type ?? checker.typeToTypeNode(result, declaration, ts.NodeBuilderFlags.NoTruncation);
  return {
    signature: functionSignatureText(name, parameters, returnType, typeParameters),
    parameters,
    returnType,
    typeParameters,
    consumes: uniqueSorted(parameterDetails.flatMap(({ references }) => references)),
    produces: typeReferencesIn(returnNode, bound),
    confidence: "resolved",
  };
}

function functionTypeFactsFromSyntax(name: string, declaration: FunctionLikeWithBody): SymbolTypeFacts {
  const parameters = parameterFactsFromSyntax(declaration.parameters);
  const returnType = declaration.type?.getText();
  const typeParameters = typeParameterFacts(declaration.typeParameters);
  const bound = new Set(typeParameters.map((parameter) => parameter.name));
  return {
    signature: functionSignatureText(name, parameters, returnType, typeParameters),
    parameters,
    returnType,
    typeParameters,
    consumes: uniqueSorted(declaration.parameters.flatMap((parameter) => typeReferencesIn(parameter.type, bound))),
    produces: typeReferencesIn(declaration.type, bound),
    confidence: "syntax",
  };
}

export function declarationTypeFactsFromChecker(
  name: string,
  declaration: ts.Declaration,
  checker: ts.TypeChecker,
): SymbolTypeFacts | undefined {
  if (
    ts.isFunctionDeclaration(declaration) ||
    ts.isMethodDeclaration(declaration) ||
    ts.isConstructorDeclaration(declaration) ||
    ts.isArrowFunction(declaration) ||
    ts.isFunctionExpression(declaration)
  ) {
    return functionTypeFactsFromChecker(name, declaration, checker);
  }

  if (ts.isVariableDeclaration(declaration)) {
    const initializer = getVariableFunction(declaration);
    if (initializer) return functionTypeFactsFromChecker(name, initializer, checker);
  }

  const type = checker.getTypeAtLocation(declaration);
  const typeText = checker.typeToString(type, declaration, ts.TypeFormatFlags.NoTruncation);
  const shapeDeclaration = ts.isInterfaceDeclaration(declaration)
    || ts.isTypeAliasDeclaration(declaration)
    || ts.isClassDeclaration(declaration)
    || ts.isEnumDeclaration(declaration);
  return {
    signature: `${name}: ${typeText}`,
    parameters: [],
    returnType: typeText,
    typeParameters: ts.isInterfaceDeclaration(declaration) || ts.isTypeAliasDeclaration(declaration)
      ? typeParameterFacts(declaration.typeParameters)
      : [],
    consumes: declarationConsumes(name, declaration),
    produces: shapeDeclaration ? [name] : typeReferencesIn(checker.typeToTypeNode(type, declaration, ts.NodeBuilderFlags.NoTruncation), new Set()),
    confidence: "resolved",
  };
}

export function declarationTypeFactsFromSyntax(name: string, declaration: ts.Declaration): SymbolTypeFacts | undefined {
  if (
    ts.isFunctionDeclaration(declaration) ||
    ts.isMethodDeclaration(declaration) ||
    ts.isConstructorDeclaration(declaration) ||
    ts.isArrowFunction(declaration) ||
    ts.isFunctionExpression(declaration)
  ) {
    return functionTypeFactsFromSyntax(name, declaration);
  }

  if (ts.isVariableDeclaration(declaration)) {
    const initializer = getVariableFunction(declaration);
    if (initializer) return functionTypeFactsFromSyntax(name, initializer);
  }

  if (ts.isTypeAliasDeclaration(declaration)) {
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

  if (ts.isInterfaceDeclaration(declaration)) {
    return {
      signature: `interface ${name}`,
      parameters: [],
      typeParameters: typeParameterFacts(declaration.typeParameters),
      consumes: declarationConsumes(name, declaration),
      produces: [name],
      confidence: "syntax",
    };
  }

  if (ts.isClassDeclaration(declaration) || ts.isEnumDeclaration(declaration)) {
    const kind = ts.isClassDeclaration(declaration) ? "class" : "enum";
    return {
      signature: `${kind} ${name}`,
      parameters: [],
      typeParameters: ts.isClassDeclaration(declaration) ? typeParameterFacts(declaration.typeParameters) : [],
      consumes: declarationConsumes(name, declaration),
      produces: [name],
      confidence: "syntax",
    };
  }

  return undefined;
}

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
