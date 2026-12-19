import { draftFindings } from "./detectors.js";
import { evidenceSummaries } from "./evidence.js";
import type {
  ContentDriftAction,
  ContentDriftFinding,
  ContentDriftKind,
  ContentDriftOptions,
  EvidenceRegistry,
  FileProfile,
  FindingDraft,
} from "./types.js";
import { DEFAULT_MIN_SCORE } from "./types.js";
import { hashId, normalizePath, scoreSeverity } from "./tokens.js";

function profileActions(profile: FileProfile, kind: ContentDriftKind): ContentDriftAction[] {
  const actions: ContentDriftAction[] = [
    {
      kind: "inspect-file",
      command: `codebase-intelligence file . "${profile.file}" --json`,
      description: "Inspect dependency and metric evidence before moving or renaming.",
    },
  ];

  if (kind === "misplaced-test") {
    actions.push({
      kind: "move-test",
      command: `codebase-intelligence drift . --focus "${profile.file}" --json`,
      description: "Re-run drift after moving the test beside the covered implementation.",
    });
  } else {
    actions.push({
      kind: "rename-or-split",
      command: `codebase-intelligence map . --focus "${profile.file}" --json`,
      description: "Map the affected neighborhood before renaming or splitting responsibilities.",
    });
  }

  actions.push({
    kind: "establish-baseline",
    command: "codebase-intelligence drift . --json",
    description: "Store a baseline before turning drift into a CI gate.",
  });

  return actions;
}

function buildContentDriftFinding(
  draft: FindingDraft,
  profile: FileProfile,
  registry: EvidenceRegistry,
): ContentDriftFinding {
  const evidence = draft.evidenceIds;
  const id = `drift-${hashId([draft.kind, draft.file, draft.scope, ...evidence])}`;
  return {
    id,
    kind: draft.kind,
    severity: scoreSeverity(draft.score),
    score: Math.min(100, Math.round(draft.score)),
    file: draft.file,
    scope: draft.scope,
    title: draft.title,
    recommendation: draft.recommendation,
    declaredIntent: draft.declaredIntent,
    actualBehavior: draft.actualBehavior,
    evidenceIds: evidence,
    evidence: evidenceSummaries(registry, evidence),
    actions: profileActions(profile, draft.kind),
  };
}

function normalizeScopeFilter(scope: string | undefined): string | undefined {
  if (!scope) return undefined;
  const normalized = normalizePath(scope).replace(/\/+$/, "");
  return normalized.length === 0 ? undefined : `${normalized}/`;
}

function matchesFocus(finding: ContentDriftFinding, focus: string): boolean {
  const haystack = [
    finding.file,
    finding.scope,
    finding.title,
    ...finding.declaredIntent.exports,
    ...finding.actualBehavior.calls,
    ...finding.actualBehavior.types,
  ].join(" ").toLowerCase();
  return haystack.includes(focus);
}

/** Run every detector on a profile and turn each hit into a full finding with evidence and next actions. */
export function buildFindings(profile: FileProfile, evidence: EvidenceRegistry): ContentDriftFinding[] {
  return draftFindings(profile, evidence).map((draft) => buildContentDriftFinding(draft, profile, evidence));
}

/** Apply the focus text, scope prefix and minimum score filters. */
export function matchesFilters(finding: ContentDriftFinding, options: ContentDriftOptions): boolean {
  const focus = options.focus?.toLowerCase();
  if (focus && !matchesFocus(finding, focus)) return false;

  const scope = normalizeScopeFilter(options.scope);
  if (scope && !finding.file.startsWith(scope) && finding.scope !== scope) return false;

  return finding.score >= (options.minScore ?? DEFAULT_MIN_SCORE);
}

export function resultSummary(total: number, minScore: number): string {
  if (total === 0) return `No content drift findings at or above score ${minScore}.`;
  return `${total} content drift findings at or above score ${minScore}. Report-only until a baseline is configured.`;
}
