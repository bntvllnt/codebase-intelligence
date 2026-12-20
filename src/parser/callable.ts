import ts from "typescript";

export function getVariableFunction(declaration: ts.VariableDeclaration): ts.ArrowFunction | ts.FunctionExpression | undefined {
  let expression = declaration.initializer;
  while (expression && (
    ts.isParenthesizedExpression(expression) ||
    ts.isAsExpression(expression) ||
    ts.isTypeAssertionExpression(expression) ||
    ts.isSatisfiesExpression(expression) ||
    ts.isNonNullExpression(expression)
  )) {
    expression = expression.expression;
  }
  if (expression && (ts.isArrowFunction(expression) || ts.isFunctionExpression(expression))) return expression;
}
