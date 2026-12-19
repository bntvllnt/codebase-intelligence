import { addEvidence } from "./evidence.js";
import type { ContentDriftKind, EvidenceRegistry, FileProfile, FindingDraft } from "./types.js";
import {
  dirname,
  firstWords,
  hasOverlap,
  SIDE_EFFECT_TOKENS,
  splitWords,
  uniqueSorted,
} from "./tokens.js";

type Detector = (profile: FileProfile, evidence: EvidenceRegistry) => FindingDraft | undefined;

interface DraftFields {
  kind: ContentDriftKind;
  score: number;
  title: string;
  recommendation: string;
  evidenceId: string;
}

function draftFor(profile: FileProfile, fields: DraftFields): FindingDraft {
  return {
    kind: fields.kind,
    file: profile.file,
    scope: profile.scope,
    score: fields.score,
    title: fields.title,
    recommendation: fields.recommendation,
    declaredIntent: profile.declared,
    actualBehavior: profile.behavior,
    evidenceIds: [fields.evidenceId],
  };
}

const nameDrift: Detector = (profile, evidence) => {
  if (profile.isTestFile) return undefined;
  const fileTokens = splitWords(profile.fileName);
  if (fileTokens.length === 0) return undefined;
  const behaviorTokens = profile.behavior.tokens;
  if (behaviorTokens.length === 0) return undefined;
  if (hasOverlap(fileTokens, behaviorTokens)) return undefined;

  const shownBehavior = firstWords(behaviorTokens, 4).join(", ");
  const evidenceId = addEvidence(
    evidence,
    "name",
    `File name tokens [${fileTokens.join(", ")}] do not match dominant behavior tokens [${shownBehavior}]`,
    profile.file,
  );
  return draftFor(profile, {
    kind: "name-drift",
    score: 62 + Math.min(18, behaviorTokens.length * 3),
    title: `${profile.file} name does not describe its dominant behavior`,
    recommendation: `Rename ${profile.fileName} or split behavior around ${shownBehavior}.`,
    evidenceId,
  });
};

const scopeDrift: Detector = (profile, evidence) => {
  if (profile.isTestFile) return undefined;
  const scopeTokens = splitWords(profile.scope);
  if (scopeTokens.length === 0) return undefined;
  const behaviorTokens = profile.behavior.tokens;
  if (behaviorTokens.length === 0 || hasOverlap(scopeTokens, behaviorTokens)) return undefined;
  const tension = profile.metrics?.tension ?? 0;
  if (profile.importEdges.length < 2 && tension < 0.3) return undefined;

  const evidenceId = addEvidence(
    evidence,
    "scope",
    `Scope [${scopeTokens.join(", ")}] differs from behavior [${firstWords(behaviorTokens, 5).join(", ")}]`,
    profile.file,
  );
  return draftFor(profile, {
    kind: "scope-drift",
    score: 55 + Math.min(25, Math.round(tension * 50) + profile.importEdges.length * 3),
    title: `${profile.file} behaves outside its folder scope`,
    recommendation: `Move ${profile.file} closer to ${behaviorTokens[0] ?? "its dominant behavior"} or extract the cross-scope behavior.`,
    evidenceId,
  });
};

const mixedResponsibility: Detector = (profile, evidence) => {
  if (profile.isTestFile) return undefined;
  const domains = profile.behavior.tokens.filter((token) => !profile.declared.tokens.includes(token));
  const uniqueDomains = firstWords(uniqueSorted(domains), 5);
  const fanOut = profile.metrics?.fanOut ?? profile.importEdges.length;
  const tension = profile.metrics?.tension ?? 0;
  const sideEffectCount = profile.behavior.sideEffects.length;
  if (uniqueDomains.length < 3 || (fanOut < 4 && tension < 0.4 && sideEffectCount === 0)) return undefined;

  const evidenceId = addEvidence(
    evidence,
    "metric",
    `Behavior spans ${uniqueDomains.length} outside-domain tokens, fan-out ${fanOut}, tension ${tension.toFixed(2)}, and ${sideEffectCount} side-effect signals`,
    profile.file,
  );
  return draftFor(profile, {
    kind: "mixed-responsibility",
    score: 50 + Math.min(30, uniqueDomains.length * 5 + fanOut * 2),
    title: `${profile.file} mixes multiple responsibilities`,
    recommendation: `Split ${profile.file} by dominant behavior tokens: ${uniqueDomains.join(", ")}.`,
    evidenceId,
  });
};

const hiddenSideEffect: Detector = (profile, evidence) => {
  if (profile.isTestFile || profile.behavior.sideEffects.length === 0) return undefined;
  const declaredSideEffects = profile.declared.tokens.filter((token) => SIDE_EFFECT_TOKENS.has(token));
  if (declaredSideEffects.length > 0) return undefined;

  const evidenceId = addEvidence(
    evidence,
    "calls",
    `Side-effect calls/symbols [${profile.behavior.sideEffects.join(", ")}] are not declared by path/name tokens`,
    profile.file,
  );
  return draftFor(profile, {
    kind: "hidden-side-effect",
    score: 72 + Math.min(18, profile.behavior.sideEffects.length * 3),
    title: `${profile.file} hides side-effect behavior`,
    recommendation: `Move side effects behind an explicit gateway or rename the file to declare ${profile.behavior.sideEffects[0]}.`,
    evidenceId,
  });
};

const shapeDrift: Detector = (profile, evidence) => {
  if (profile.isTestFile || profile.behavior.types.length === 0) return undefined;
  const typeTokens = uniqueSorted(profile.behavior.types.flatMap((typeName) => splitWords(typeName)));
  const outsideTypes = typeTokens.filter((token) => !profile.declared.tokens.includes(token));
  if (outsideTypes.length === 0) return undefined;
  if (typeTokens.length > 0 && outsideTypes.length < typeTokens.length) return undefined;

  const evidenceId = addEvidence(
    evidence,
    "types",
    `Type facts mention [${firstWords(profile.behavior.types, 5).join(", ")}] but declared tokens are [${profile.declared.tokens.join(", ")}]`,
    profile.file,
  );
  return draftFor(profile, {
    kind: "shape-drift",
    score: 58 + Math.min(22, outsideTypes.length * 4),
    title: `${profile.file} moves shapes its path does not declare`,
    recommendation: `Move shape handling near ${outsideTypes[0] ?? "the owning domain"} or rename the boundary.`,
    evidenceId,
  });
};

const misplacedTest: Detector = (profile, evidence) => {
  if (!profile.isTestFile) return undefined;
  const testedEdges = profile.importEdges.filter((edge) => !edge.isTypeOnly && !edge.target.includes(".spec.") && !edge.target.includes(".test."));
  const misplaced = testedEdges.find((edge) => dirname(edge.target) !== dirname(profile.file));
  if (!misplaced) return undefined;

  const evidenceId = addEvidence(
    evidence,
    "tests",
    `Test ${profile.file} imports implementation ${misplaced.target} from a different scope`,
    profile.file,
  );
  return draftFor(profile, {
    kind: "misplaced-test",
    score: 70,
    title: `${profile.file} is not close to the implementation it tests`,
    recommendation: `Move the test beside ${misplaced.target} or rename its scope to match the covered implementation.`,
    evidenceId,
  });
};

const orphanScope: Detector = (profile, evidence) => {
  if (profile.isTestFile || profile.scope === ".") return undefined;
  const metrics = profile.metrics;
  if (!metrics) return undefined;
  if (metrics.fanIn > 0 || metrics.fanOut > 0 || profile.importedBy.length > 0 || profile.importEdges.length > 0) return undefined;

  const evidenceId = addEvidence(
    evidence,
    "scope",
    `Scope ${profile.scope} has no import edges in or out for ${profile.file}`,
    profile.file,
  );
  return draftFor(profile, {
    kind: "orphan-scope",
    score: 42,
    title: `${profile.scope} appears disconnected from the codebase graph`,
    recommendation: `Keep ${profile.scope} only if it is a deliberate boundary; otherwise merge or delete it after inspection.`,
    evidenceId,
  });
};

const DETECTORS: readonly Detector[] = [
  nameDrift,
  scopeDrift,
  mixedResponsibility,
  hiddenSideEffect,
  shapeDrift,
  misplacedTest,
  orphanScope,
];

/** Run every drift detector on a profile, in a fixed order, keeping the drafts that fired. */
export function draftFindings(profile: FileProfile, evidence: EvidenceRegistry): FindingDraft[] {
  return DETECTORS
    .map((detect) => detect(profile, evidence))
    .filter((draft): draft is FindingDraft => draft !== undefined);
}
