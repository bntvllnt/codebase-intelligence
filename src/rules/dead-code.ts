import type { FileMetrics } from "../types/index.js";
import type { ReportedFinding, Rule, RuleContext } from "./engine.js";
import { entrypointReason } from "./dead-code/entrypoints.js";
import { collectSourceFacts, type TypeDeclarationFact } from "./dead-code/source-facts.js";
import { collectDependencyFindings } from "./dead-code/unused-deps.js";

function collectDeadFileFindings(ctx: RuleContext): ReportedFinding[] {
  const findings: ReportedFinding[] = [];
  const files = [...ctx.graph.fileMetrics.entries()].sort(([left], [right]) => left.localeCompare(right));

  for (const [file, metrics] of files) {
    if (metrics.fanIn > 0) continue;
    if (entrypointReason(ctx, file, metrics)) continue;

    findings.push({
      file,
      line: 1,
      column: 1,
      kind: "unused-file",
      confidence: metrics.fanOut === 0 ? "high" : "medium",
      message: `Unused file: ${file}`,
      evidence: [
        "fanIn=0",
        `fanOut=${String(metrics.fanOut)}`,
        `exports=${String(metrics.totalExports)}`,
        "entrypoint=false",
      ],
    });
  }

  return findings;
}

function exportedTypeFinding(ctx: RuleContext, typeFact: TypeDeclarationFact, metrics: FileMetrics | undefined): ReportedFinding | null {
  if (typeFact.jsDocTags.has("public")) return null;
  if (!metrics?.deadExports.includes(typeFact.name)) return null;
  if (entrypointReason(ctx, typeFact.file, metrics)) return null;
  return {
    file: typeFact.file,
    line: typeFact.line,
    column: typeFact.column,
    kind: "unused-exported-type",
    confidence: "medium",
    message: `Unused exported ${typeFact.kind}: ${typeFact.name}`,
    evidence: ["deadExport=true", "entrypoint=false"],
  };
}

function localTypeFinding(typeFact: TypeDeclarationFact, metrics: FileMetrics | undefined): ReportedFinding {
  return {
    file: typeFact.file,
    line: typeFact.line,
    column: typeFact.column,
    kind: `unused-${typeFact.kind}`,
    confidence: metrics?.isPackageEntrypoint === true ? "medium" : "high",
    message: `Unused ${typeFact.kind}: ${typeFact.name}`,
    evidence: ["localDeclaration=true", "references=0"],
  };
}

function collectUnusedTypeFindings(ctx: RuleContext): ReportedFinding[] {
  const findings: ReportedFinding[] = [];

  for (const facts of collectSourceFacts(ctx)) {
    for (const typeFact of facts.types) {
      const metrics = ctx.graph.fileMetrics.get(typeFact.file);
      const finding = typeFact.exported ? exportedTypeFinding(ctx, typeFact, metrics) : localTypeFinding(typeFact, metrics);
      if (finding) findings.push(finding);
    }
  }

  return findings;
}

function collectUnusedMemberFindings(ctx: RuleContext): ReportedFinding[] {
  const findings: ReportedFinding[] = [];

  for (const facts of collectSourceFacts(ctx)) {
    for (const member of facts.members) {
      if (member.used) continue;
      findings.push({
        file: member.file,
        line: member.line,
        column: member.column,
        kind: member.kind,
        confidence: "high",
        message: `Unused ${member.kind === "enum-member" ? "enum member" : "private class member"}: ${member.owner}.${member.name}`,
        evidence: ["localMember=true", "references=0"],
      });
    }
  }

  return findings;
}

export const noDeadFiles: Rule = {
  id: "no-dead-files",
  meta: { description: "Report files that are not imported and are not recognized entrypoints.", category: "cleanup", fixable: false },
  defaultSeverity: "off",
  run: collectDeadFileFindings,
};

export const noUnusedTypes: Rule = {
  id: "no-unused-types",
  meta: { description: "Report local type and interface declarations with no references.", category: "cleanup", fixable: false },
  defaultSeverity: "off",
  run: collectUnusedTypeFindings,
};

export const noUnusedMembers: Rule = {
  id: "no-unused-members",
  meta: { description: "Report unused private class members and non-exported enum members.", category: "cleanup", fixable: false },
  defaultSeverity: "off",
  run: collectUnusedMemberFindings,
};

export const noUnusedDeps: Rule = {
  id: "no-unused-deps",
  meta: { description: "Report unused, unlisted, type-only, and test-only package dependencies.", category: "cleanup", fixable: false },
  defaultSeverity: "off",
  run: collectDependencyFindings,
};
