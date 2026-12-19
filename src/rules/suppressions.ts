import type { CheckSuppression } from "../types/index.js";

export type RuleSet = "all" | Set<string>;

export interface SuppressionDirectiveState {
  directive: CheckSuppression["directive"];
  file: string;
  line: number;
  targetLine?: number;
  rules: RuleSet;
  suppressed: number;
  suppressedRuleIds: Set<string>;
}

export interface FileSuppressions {
  directives: SuppressionDirectiveState[];
  fileDirectives: SuppressionDirectiveState[];
  lineDirectives: Map<number, SuppressionDirectiveState[]>;
}

/** Matches both line comments and block comments carrying a ci-ignore directive. */
const SUPPRESS_RE = /(?:\/\/|\/\*)\s*ci-ignore-(file|next-line)\b([^\n*]*)/;
const EXPECTED_UNUSED_RULES = new Set([
  "no-dead-exports",
  "no-dead-files",
  "no-unused-types",
  "no-unused-members",
]);

export function emptySuppressions(): FileSuppressions {
  return { directives: [], fileDirectives: [], lineDirectives: new Map() };
}

function parseRuleSet(list: string): RuleSet {
  const trimmed = list.trim();
  return trimmed.length === 0 ? "all" : new Set(trimmed.split(/[\s,]+/).filter(Boolean));
}

function addLineDirective(parsed: FileSuppressions, directive: SuppressionDirectiveState): void {
  const target = directive.targetLine ?? directive.line;
  const existing = parsed.lineDirectives.get(target) ?? [];
  existing.push(directive);
  parsed.lineDirectives.set(target, existing);
  parsed.directives.push(directive);
}

function directiveFromLine(text: string, line: number, file: string): SuppressionDirectiveState | null {
  const match = SUPPRESS_RE.exec(text);
  if (!match) return null;
  const base = { file, line, rules: parseRuleSet(match[2]), suppressed: 0, suppressedRuleIds: new Set<string>() };
  if (match[1] === "file") return { ...base, directive: "ci-ignore-file" };
  return { ...base, directive: "ci-ignore-next-line", targetLine: line + 1 };
}

function jsDocBlockBounds(lines: string[], tagLineIndex: number): { start: number; end: number } | null {
  let start = tagLineIndex;
  while (start >= 0 && !lines[start].includes("/**")) {
    if (lines[start].includes("*/")) return null;
    start -= 1;
  }
  if (start < 0) return null;

  let end = start;
  while (end < lines.length && !lines[end].includes("*/")) end += 1;
  if (end >= lines.length || tagLineIndex > end) return null;
  return { start, end };
}

function isCommentOrBlank(trimmed: string): boolean {
  return trimmed.length === 0 || trimmed.startsWith("//") || trimmed.startsWith("/*") || trimmed.startsWith("*");
}

function nextCodeLine(lines: string[], startIndex: number): number | null {
  for (let idx = startIndex; idx < lines.length; idx += 1) {
    if (!isCommentOrBlank(lines[idx].trim())) return idx + 1;
  }
  return null;
}

function parseExpectedUnusedSuppressions(lines: string[], file: string): SuppressionDirectiveState[] {
  const directives: SuppressionDirectiveState[] = [];
  const seenBlocks = new Set<string>();

  lines.forEach((text, idx) => {
    if (!text.includes("@expected-unused")) return;
    const block = jsDocBlockBounds(lines, idx);
    if (!block) return;

    const key = `${String(block.start)}:${String(block.end)}`;
    if (seenBlocks.has(key)) return;
    seenBlocks.add(key);

    const targetLine = nextCodeLine(lines, block.end + 1);
    if (targetLine === null) return;
    directives.push({
      directive: "@expected-unused",
      file,
      line: idx + 1,
      targetLine,
      rules: new Set(EXPECTED_UNUSED_RULES),
      suppressed: 0,
      suppressedRuleIds: new Set(),
    });
  });

  return directives;
}

/** Parse every ci-ignore and `@expected-unused` directive in a source file. */
export function parseSuppressions(source: string, file: string): FileSuppressions {
  const lines = source.split(/\r?\n/);
  const parsed = emptySuppressions();

  lines.forEach((text, idx) => {
    const directive = directiveFromLine(text, idx + 1, file);
    if (!directive) return;
    if (directive.directive === "ci-ignore-file") {
      parsed.fileDirectives.push(directive);
      parsed.directives.push(directive);
    } else {
      addLineDirective(parsed, directive);
    }
  });

  for (const directive of parseExpectedUnusedSuppressions(lines, file)) {
    addLineDirective(parsed, directive);
  }

  return parsed;
}

function ruleSetMatches(set: RuleSet | null | undefined, ruleId: string): boolean {
  if (!set) return false;
  return set === "all" || set.has(ruleId);
}

/** The directive that hides `ruleId` at `line`: a line directive wins over a file directive. */
export function matchingDirective(supp: FileSuppressions, line: number, ruleId: string): SuppressionDirectiveState | null {
  const lineDirectives = supp.lineDirectives.get(line) ?? [];
  const lineDirective = lineDirectives.find((directive) => ruleSetMatches(directive.rules, ruleId));
  if (lineDirective) return lineDirective;
  return supp.fileDirectives.find((directive) => ruleSetMatches(directive.rules, ruleId)) ?? null;
}

export function ruleSetToIds(set: RuleSet): string[] {
  if (set === "all") return [];
  return [...set].sort((left, right) => left.localeCompare(right));
}

export function suppressionMessage(directive: SuppressionDirectiveState, status: CheckSuppression["status"]): string {
  if (status === "stale") {
    return `Stale suppression: ${directive.directive} does not suppress any finding`;
  }
  return `${directive.directive} suppressed ${String(directive.suppressed)} finding(s)`;
}

export function toCheckSuppression(
  directive: SuppressionDirectiveState,
  status: CheckSuppression["status"],
): CheckSuppression {
  return {
    directive: directive.directive,
    status,
    file: directive.file,
    line: directive.line,
    targetLine: directive.targetLine,
    ruleIds: status === "active" ? ruleSetToIds(directive.suppressedRuleIds) : ruleSetToIds(directive.rules),
    matchesAllRules: directive.rules === "all",
    suppressed: directive.suppressed,
    message: suppressionMessage(directive, status),
  };
}
