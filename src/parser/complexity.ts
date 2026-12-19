import ts from "typescript";

function isBranchNode(node: ts.Node): boolean {
  return ts.isIfStatement(node)
    || ts.isConditionalExpression(node)
    || ts.isCaseClause(node)
    || ts.isCatchClause(node)
    || ts.isForStatement(node)
    || ts.isForInStatement(node)
    || ts.isForOfStatement(node)
    || ts.isWhileStatement(node)
    || ts.isDoStatement(node);
}

function isShortCircuitOperator(node: ts.Node): boolean {
  if (!ts.isBinaryExpression(node)) return false;
  const kind = node.operatorToken.kind;
  return kind === ts.SyntaxKind.AmpersandAmpersandToken
    || kind === ts.SyntaxKind.BarBarToken
    || kind === ts.SyntaxKind.QuestionQuestionToken;
}

/** Cyclomatic complexity of a node's body: 1 plus every branch and short-circuit operator below it. */
export function computeComplexity(node: ts.Node): number {
  let branches = 1;
  const visit = (child: ts.Node): void => {
    if (isBranchNode(child) || isShortCircuitOperator(child)) branches++;
    ts.forEachChild(child, visit);
  };
  ts.forEachChild(node, visit);
  return branches;
}

/** Cognitive complexity of a node's body: each branch costs 1 plus its nesting depth, each short-circuit costs 1. */
export function computeCognitiveComplexity(node: ts.Node): number {
  let score = 0;
  const visit = (child: ts.Node, nesting: number): void => {
    const nested = isBranchNode(child);
    if (nested) score += 1 + nesting;
    if (isShortCircuitOperator(child)) score += 1;
    const childNesting = nested ? nesting + 1 : nesting;
    ts.forEachChild(child, (grandchild) => {
      visit(grandchild, childNesting);
    });
  };
  ts.forEachChild(node, (child) => {
    visit(child, 0);
  });
  return score;
}
