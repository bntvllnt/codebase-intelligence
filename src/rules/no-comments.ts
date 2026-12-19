import ts from "typescript";
import type { ReportedFinding, Rule, RuleContext } from "./engine.js";

interface NoCommentsOptions {
  style: "line" | "block" | "all";
  allowJSDoc: boolean;
  allowDirectives: boolean;
  allowLicenseHeader: boolean;
  allow: string[];
}

interface CommentToken {
  text: string;
  start: number;
  isLine: boolean;
}

/** Directive comments worth keeping even when comments are forbidden. */
const DIRECTIVE_RE = /^\/\/\/?\s*(@ts-|eslint-|ci-ignore|prettier-|biome-|<reference|c8 |v8 |istanbul )/;

function normalize(raw: Record<string, unknown> | undefined): NoCommentsOptions {
  const o = raw ?? {};
  const style = o.style === "block" || o.style === "all" ? o.style : "line";
  const allow = Array.isArray(o.allow) ? o.allow.filter((x): x is string => typeof x === "string") : [];
  return {
    style,
    allowJSDoc: o.allowJSDoc !== false,
    allowDirectives: o.allowDirectives !== false,
    allowLicenseHeader: o.allowLicenseHeader !== false,
    allow,
  };
}

/** Comment text with delimiters stripped, e.g. "// TODO x" -> "TODO x". */
function commentBody(text: string): string {
  return text.replace(/^\/\*+|^\/\/+/, "").replace(/\*\/$/, "").trim();
}

function shouldReport(comment: CommentToken, firstNonWs: number, o: NoCommentsOptions): boolean {
  if (o.style === "line" && !comment.isLine) return false;
  if (o.style === "block" && comment.isLine) return false;

  const isJsDoc = !comment.isLine && comment.text.startsWith("/**");
  if (o.allowJSDoc && isJsDoc) return false;
  if (o.allowDirectives && DIRECTIVE_RE.test(comment.text)) return false;
  if (o.allowLicenseHeader && comment.start === firstNonWs) return false;
  const body = commentBody(comment.text);
  return !o.allow.some((p) => body.startsWith(p));
}

function scanComments(source: string): CommentToken[] {
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, false, ts.LanguageVariant.Standard, source);
  const comments: CommentToken[] = [];
  let token = scanner.scan();
  while (token !== ts.SyntaxKind.EndOfFileToken) {
    const isLine = token === ts.SyntaxKind.SingleLineCommentTrivia;
    if (isLine || token === ts.SyntaxKind.MultiLineCommentTrivia) {
      comments.push({ text: scanner.getTokenText(), start: scanner.getTokenStart(), isLine });
    }
    token = scanner.scan();
  }
  return comments;
}

function findingsForFile(rel: string, source: string, options: NoCommentsOptions): ReportedFinding[] {
  const sf = ts.createSourceFile(rel, source, ts.ScriptTarget.Latest, false);
  const firstNonWs = source.search(/\S/);

  return scanComments(source)
    .filter((comment) => shouldReport(comment, firstNonWs, options))
    .map((comment) => {
      const lc = sf.getLineAndCharacterOfPosition(comment.start);
      return {
        file: rel,
        line: lc.line + 1,
        column: lc.character + 1,
        message: "Comments are not allowed (no-comments)",
        actions: [{ kind: "remove-comment", auto_fixable: true, range: { start: comment.start, end: comment.start + comment.text.length } }],
      };
    });
}

/**
 * Forbid comments. Defaults forbid `//` line comments while keeping JSDoc,
 * tool/compiler directives, and a file-leading license header. `style: "all"`
 * forbids every comment.
 */
export const noComments: Rule = {
  id: "no-comments",
  meta: { description: "Forbid comments (configurable: keeps JSDoc/directives/header by default).", category: "style", fixable: true },
  defaultSeverity: "off",
  run(ctx: RuleContext, rawOptions): ReportedFinding[] {
    const options = normalize(rawOptions);
    return ctx.fileRelPaths.flatMap((rel) => {
      const source = ctx.sourceOf(rel);
      return source ? findingsForFile(rel, source, options) : [];
    });
  },
};
