import ts from "typescript";
import type {
  ParameterTypeFact,
  SymbolTypeFacts,
  TypeParameterFact,
} from "../types/index.js";
import type { FunctionLikeWithBody } from "./declarations.js";
import { extractTypeReferences, uniqueSorted } from "./type-references.js";

function parameterName(parameter: ts.ParameterDeclaration): string {
  return ts.isIdentifier(parameter.name) ? parameter.name.text : parameter.name.getText();
}

function isOptionalParameter(parameter: ts.ParameterDeclaration): boolean {
  return parameter.questionToken !== undefined || parameter.initializer !== undefined;
}

/** Generic parameters of a declaration with their constraint and default type text. */
export function typeParameterFacts(typeParameters: ts.NodeArray<ts.TypeParameterDeclaration> | undefined): TypeParameterFact[] {
  if (!typeParameters) return [];
  return typeParameters.map((typeParameter) => ({
    name: typeParameter.name.text,
    constraint: typeParameter.constraint?.getText(),
    default: typeParameter.default?.getText(),
  }));
}

function parameterFactsFromSyntax(parameters: ts.NodeArray<ts.ParameterDeclaration>): ParameterTypeFact[] {
  return parameters.map((parameter) => ({
    name: parameterName(parameter),
    type: parameter.type?.getText() ?? "unknown",
    optional: isOptionalParameter(parameter),
    rest: parameter.dotDotDotToken !== undefined,
  }));
}

function parameterFactsFromChecker(
  parameters: ts.NodeArray<ts.ParameterDeclaration>,
  signature: ts.Signature,
  checker: ts.TypeChecker,
): ParameterTypeFact[] {
  const signatureParameters = signature.getParameters();
  return parameters.map((parameter, index) => {
    const symbol = signatureParameters.at(index);
    const type = symbol !== undefined
      ? checker.getTypeOfSymbolAtLocation(symbol, parameter)
      : checker.getTypeAtLocation(parameter);
    return {
      name: parameterName(parameter),
      type: checker.typeToString(type, parameter, ts.TypeFormatFlags.NoTruncation),
      optional: isOptionalParameter(parameter),
      rest: parameter.dotDotDotToken !== undefined,
    };
  });
}

function typeParameterText(typeParameters: readonly TypeParameterFact[]): string {
  if (typeParameters.length === 0) return "";
  const entries = typeParameters.map((typeParameter) => {
    const constraint = typeParameter.constraint ? ` extends ${typeParameter.constraint}` : "";
    const defaultType = typeParameter.default ? ` = ${typeParameter.default}` : "";
    return `${typeParameter.name}${constraint}${defaultType}`;
  });
  return `<${entries.join(", ")}>`;
}

function parameterText(parameters: readonly ParameterTypeFact[]): string {
  return parameters.map((parameter) => {
    const rest = parameter.rest ? "..." : "";
    const optional = parameter.optional && !parameter.rest ? "?" : "";
    return `${rest}${parameter.name}${optional}: ${parameter.type}`;
  }).join(", ");
}

function functionSignatureText(
  name: string,
  parameters: readonly ParameterTypeFact[],
  returnType: string | undefined,
  typeParameters: readonly TypeParameterFact[],
): string {
  return `${name}${typeParameterText(typeParameters)}(${parameterText(parameters)}): ${returnType ?? "unknown"}`;
}

function functionTypeParameters(declaration: FunctionLikeWithBody): TypeParameterFact[] {
  return ts.isConstructorDeclaration(declaration) ? [] : typeParameterFacts(declaration.typeParameters);
}

function assembleFunctionFacts(
  name: string,
  parameters: ParameterTypeFact[],
  returnType: string | undefined,
  typeParameters: TypeParameterFact[],
  confidence: SymbolTypeFacts["confidence"],
): SymbolTypeFacts {
  return {
    signature: functionSignatureText(name, parameters, returnType, typeParameters),
    parameters,
    returnType,
    typeParameters,
    consumes: uniqueSorted(parameters.flatMap((parameter) => extractTypeReferences(parameter.type))),
    produces: extractTypeReferences(returnType),
    confidence,
  };
}

/** Type facts of a function-like declaration resolved through the type checker. */
export function functionTypeFactsFromChecker(
  name: string,
  declaration: FunctionLikeWithBody,
  checker: ts.TypeChecker,
): SymbolTypeFacts | undefined {
  const signature = checker.getSignatureFromDeclaration(declaration);
  if (!signature) return undefined;
  const parameters = parameterFactsFromChecker(declaration.parameters, signature, checker);
  const returnType = checker.typeToString(checker.getReturnTypeOfSignature(signature), declaration, ts.TypeFormatFlags.NoTruncation);
  return assembleFunctionFacts(name, parameters, returnType, functionTypeParameters(declaration), "resolved");
}

/** Type facts of a function-like declaration read from annotations only. */
export function functionTypeFactsFromSyntax(name: string, declaration: FunctionLikeWithBody): SymbolTypeFacts {
  const parameters = parameterFactsFromSyntax(declaration.parameters);
  const returnType = ts.isConstructorDeclaration(declaration) ? undefined : declaration.type?.getText();
  return assembleFunctionFacts(name, parameters, returnType, functionTypeParameters(declaration), "syntax");
}
