import type { ReportedFinding, RuleContext } from "../engine.js";
import type { DependencyUse } from "./dependency-uses.js";
import {
  BUILTIN_PACKAGES,
  collectPackageManifests,
  groupUsesByManifest,
  type DependencyDeclaration,
  type PackageManifest,
} from "./manifests.js";
import { collectSourceFacts } from "./source-facts.js";

type UsesByPackage = Map<string, DependencyUse[]>;

function sampleUseEvidence(uses: DependencyUse[]): string[] {
  return uses
    .slice(0, 3)
    .map((use) => `usedIn=${use.file}:${String(use.line)}:${use.isTypeOnly ? "type" : "runtime"}`);
}

function byName<T>(entries: Map<string, T>): Array<[string, T]> {
  return [...entries.entries()].sort(([left], [right]) => left.localeCompare(right));
}

function declarationFinding(
  manifest: PackageManifest,
  packageName: string,
  declaration: DependencyDeclaration,
  uses: DependencyUse[],
): ReportedFinding | null {
  const head = [`package=${manifest.dir || "."}`, `declaredIn=${declaration.section}`];
  const finding = (
    kind: string,
    confidence: ReportedFinding["confidence"],
    message: string,
    evidenceTail: string[],
  ): ReportedFinding => ({
    file: manifest.relPath,
    line: declaration.line,
    column: 1,
    kind,
    confidence,
    message,
    evidence: [...head, ...evidenceTail],
  });

  if (declaration.section === "devDependencies") {
    if (!uses.some((use) => !use.isTestFile && !use.isTypeOnly)) return null;
    return finding("runtime-dev-dependency", "high", `Runtime import is declared in devDependencies: ${packageName}`, sampleUseEvidence(uses));
  }
  if (declaration.section !== "dependencies" && declaration.section !== "optionalDependencies") return null;

  if (uses.length === 0) {
    return finding("unused-dependency", "medium", `Unused dependency: ${packageName}`, ["imports=0"]);
  }
  if (uses.every((use) => use.isTestFile)) {
    return finding("test-only-dependency", "medium", `Dependency is only used from tests: ${packageName}`, sampleUseEvidence(uses));
  }
  if (uses.every((use) => use.isTypeOnly)) {
    return finding("type-only-dependency", "medium", `Dependency is only used as types: ${packageName}`, sampleUseEvidence(uses));
  }
  return null;
}

function declarationFindings(manifest: PackageManifest, usesByPackage: UsesByPackage, ignored: Set<string>): ReportedFinding[] {
  const findings: ReportedFinding[] = [];
  for (const [packageName, declaration] of byName(manifest.declarations)) {
    if (ignored.has(packageName)) continue;
    const finding = declarationFinding(manifest, packageName, declaration, usesByPackage.get(packageName) ?? []);
    if (finding) findings.push(finding);
  }
  return findings;
}

function isUnlisted(manifest: PackageManifest, packageName: string, ignored: Set<string>): boolean {
  return !ignored.has(packageName)
    && !manifest.declarations.has(packageName)
    && manifest.name !== packageName
    && !BUILTIN_PACKAGES.has(packageName);
}

function unlistedFindings(manifest: PackageManifest, usesByPackage: UsesByPackage, ignored: Set<string>): ReportedFinding[] {
  const findings: ReportedFinding[] = [];
  for (const [packageName, packageUses] of byName(usesByPackage)) {
    if (!isUnlisted(manifest, packageName, ignored)) continue;
    const firstUse = packageUses[0];
    findings.push({
      file: firstUse.file,
      line: firstUse.line,
      column: 1,
      kind: "unlisted-dependency",
      confidence: "high",
      message: `Unlisted dependency import: ${packageName}`,
      evidence: [`package=${manifest.dir || "."}`, `specifier=${firstUse.specifier}`, "declared=false"],
    });
  }
  return findings;
}

/** Unused, unlisted, type-only, test-only and runtime-in-devDependencies package findings. */
export function collectDependencyFindings(ctx: RuleContext): ReportedFinding[] {
  const manifests = collectPackageManifests(ctx);
  const uses = collectSourceFacts(ctx).flatMap((facts) => facts.dependencyUses);
  const usesByManifest = groupUsesByManifest(uses, manifests);
  const ignored = new Set(ctx.config.ignore?.dependencies ?? []);

  return manifests.flatMap((manifest) => {
    const usesByPackage: UsesByPackage = usesByManifest.get(manifest) ?? new Map<string, DependencyUse[]>();
    return [
      ...declarationFindings(manifest, usesByPackage, ignored),
      ...unlistedFindings(manifest, usesByPackage, ignored),
    ];
  });
}
