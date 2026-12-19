import { createHash } from "node:crypto";
import type { BoundaryRule, BoundaryViolation, GraphEdge } from "../types/index.js";

type ViolationKind = BoundaryViolation["kind"];

function violationKind(rule: BoundaryRule, toZone: string, symbols: readonly string[]): ViolationKind | null {
  if (toZone === rule.from) return null;
  const violatesForbid = (rule.forbid?.includes("*") ?? false) || (rule.forbid?.includes(toZone) ?? false);
  const violatesAllow = rule.allow !== undefined && !rule.allow.includes(toZone);
  if (!violatesForbid && !violatesAllow) return null;
  if (symbols.includes("*")) return "risky-re-export-chain";
  return violatesForbid ? "forbidden-edge" : "disallowed-edge";
}

function stableViolationId(source: string, target: string, fromZone: string, toZone: string): string {
  const hash = createHash("sha1").update(`${source}|${target}|${fromZone}|${toZone}`).digest("hex").slice(0, 10);
  return `boundary:${hash}`;
}

function ruleIdFor(rule: BoundaryRule): string {
  if (rule.forbid && rule.forbid.length > 0) return `${rule.from}:forbid:${rule.forbid.join(",")}`;
  if (rule.allow) return `${rule.from}:allow:${rule.allow.join(",")}`;
  return `${rule.from}:allow:*`;
}

function violationMessage(kind: ViolationKind, fromZone: string, toZone: string): string {
  if (kind === "risky-re-export-chain") return `Boundary violation: ${fromZone} re-exports ${toZone} across a forbidden boundary`;
  if (kind === "forbidden-edge") return `Boundary violation: ${fromZone} must not import ${toZone}`;
  return `Boundary violation: ${fromZone} is not allowed to import ${toZone}`;
}

function toViolation(edge: GraphEdge, rule: BoundaryRule, fromZone: string, toZone: string, kind: ViolationKind): BoundaryViolation {
  return {
    id: stableViolationId(edge.source, edge.target, fromZone, toZone),
    kind,
    ruleId: ruleIdFor(rule),
    source: edge.source,
    target: edge.target,
    fromZone,
    toZone,
    symbols: [...edge.symbols].sort((left, right) => left.localeCompare(right)),
    isTypeOnly: edge.isTypeOnly,
    message: violationMessage(kind, fromZone, toZone),
    evidence: [
      `edge=${edge.source}->${edge.target}`,
      `fromZone=${fromZone}`,
      `toZone=${toZone}`,
      `symbols=${edge.symbols.length > 0 ? edge.symbols.join(",") : "*"}`,
      `typeOnly=${String(edge.isTypeOnly)}`,
    ],
    actions: [
      {
        command: `codebase-intelligence dependents . ${edge.target} --json`,
        reason: "Inspect blast radius before moving imports behind an allowed boundary.",
      },
      {
        command: "codebase-intelligence boundaries . --list --json",
        reason: "List resolved zones and rules before changing architecture config.",
      },
    ],
  };
}

/** Every import edge that crosses from a zone into one its rule forbids or does not allow, sorted by source, target and rule. */
export function findViolations(
  edges: readonly GraphEdge[],
  zoneByFile: ReadonlyMap<string, string | null>,
  ruleBySource: ReadonlyMap<string, BoundaryRule>,
): BoundaryViolation[] {
  const violations: BoundaryViolation[] = [];
  for (const edge of edges) {
    const fromZone = zoneByFile.get(edge.source);
    const toZone = zoneByFile.get(edge.target);
    if (!fromZone || !toZone) continue;
    const rule = ruleBySource.get(fromZone);
    if (!rule) continue;
    const kind = violationKind(rule, toZone, edge.symbols);
    if (kind) violations.push(toViolation(edge, rule, fromZone, toZone, kind));
  }

  return violations.sort((left, right) =>
    left.source.localeCompare(right.source) || left.target.localeCompare(right.target) || left.ruleId.localeCompare(right.ruleId),
  );
}
