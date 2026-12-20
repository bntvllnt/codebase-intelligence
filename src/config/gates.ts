import { z } from "zod";
import type { CodebaseIntelligenceConfig } from "../types/index.js";

/**
 * The one place that decides which value a gate uses. Every command and the MCP tool call these
 * functions, so a gate cannot be configured in one place and skipped in another.
 *
 * Precedence, first one that is set wins (an explicit 0 counts as set):
 *
 * | Gate                    | 1st                  | 2nd                           | 3rd                                  | 4th            |
 * |-------------------------|----------------------|-------------------------------|--------------------------------------|----------------|
 * | `health` min score      | `--min-score`        | `thresholds.health.minScore`  |                                      | default 70     |
 * | `ci` health min score   | `--min-score`        | `ci.minScore`                 | `thresholds.health.minScore`         | default 0      |
 * | `ci` max new findings   | `--max-new`          | `ci.maxNew`                   |                                      | no gate        |
 * | `ci` baseline file      | `--baseline`         | `baseline`                    |                                      | no baseline    |
 * | `ci` mode               | `--all`/`--new-only` | `ci.gate`                     |                                      | new-only       |
 * | `ci` base ref           | `--base`             | `ci.base`                     |                                      | `origin/main`  |
 *
 * `health` defaults to 70 and `ci` to 0 on purpose: `health` is the health gate itself, while `ci`
 * only enforces a health floor once a flag or config key asks for one. Changing either default
 * would change exit codes for projects with no settings.
 */

/** Where an effective gate value came from. An MCP tool argument reports as `flag`. */
export type GateSource =
  | "flag"
  | "config:ci.minScore"
  | "config:thresholds.health.minScore"
  | "config:ci.maxNew"
  | "config:baseline"
  | "default";

/** A gate value together with the place it was read from. */
export interface ResolvedGate<TGateValue> {
  value: TGateValue;
  source: GateSource;
}

export const DEFAULT_HEALTH_MIN_SCORE = 70;
const DEFAULT_CI_MIN_SCORE = 0;
const DEFAULT_CI_BASE = "origin/main";

const SCORE_EXPECTED = "expected a number from 0 to 100";
const COUNT_EXPECTED = "expected a non-negative integer";

/**
 * A score threshold: a finite number from 0 to 100. Shared by the CLI flags and the config file.
 * The messages say what is allowed and never repeat the rejected value.
 */
export const minScoreSchema = z.number({ error: SCORE_EXPECTED }).min(0, { error: SCORE_EXPECTED }).max(100, { error: SCORE_EXPECTED });

/**
 * A finding-count limit: a non-negative safe integer. Shared by the CLI flags and the config file.
 * The messages say what is allowed and never repeat the rejected value.
 */
export const maxNewSchema = z.number({ error: COUNT_EXPECTED }).int({ error: COUNT_EXPECTED }).min(0, { error: COUNT_EXPECTED });

function firstSet<TGateValue>(
  ...candidates: ReadonlyArray<readonly [TGateValue | undefined, GateSource]>
): ResolvedGate<TGateValue> | undefined {
  for (const [value, source] of candidates) {
    if (value !== undefined) return { value, source };
  }
  return undefined;
}

/** True when the value came from the config file, which is the case a reader cannot see in the command line. */
export function isConfigSource(source: GateSource): boolean {
  return source.startsWith("config:");
}

/** Text that names the config key behind a value, or nothing when a flag or the default set it. */
export function configNote(source: GateSource): string {
  return isConfigSource(source) ? ` (${source})` : "";
}

/**
 * Effective minimum score for the `health` command and the `get_health_score` tool.
 * @param config - Validated config, or an empty object when there is none.
 * @param flag - Explicit `--min-score` value or tool argument, if any.
 * @returns The threshold and its source.
 * @example resolveHealthMinScore({ thresholds: { health: { minScore: 80 } } }, undefined) // { value: 80, source: "config:thresholds.health.minScore" }
 */
export function resolveHealthMinScore(config: CodebaseIntelligenceConfig, flag: number | undefined): ResolvedGate<number> {
  return (
    firstSet([flag, "flag"], [config.thresholds?.health?.minScore, "config:thresholds.health.minScore"]) ?? {
      value: DEFAULT_HEALTH_MIN_SCORE,
      source: "default",
    }
  );
}

/**
 * Effective minimum health score for the `ci` command. `ci.minScore` is the command's own key and
 * `thresholds.health.minScore` is the shared one, so a project can set one floor for both commands.
 * @param config - Validated config, or an empty object when there is none.
 * @param flag - Explicit `--min-score` value, if any.
 * @returns The threshold and its source.
 */
export function resolveCiMinScore(config: CodebaseIntelligenceConfig, flag: number | undefined): ResolvedGate<number> {
  return (
    firstSet(
      [flag, "flag"],
      [config.ci?.minScore, "config:ci.minScore"],
      [config.thresholds?.health?.minScore, "config:thresholds.health.minScore"],
    ) ?? { value: DEFAULT_CI_MIN_SCORE, source: "default" }
  );
}

/**
 * Effective limit for the `ci` max-new gate.
 * @param config - Validated config, or an empty object when there is none.
 * @param flag - Explicit `--max-new` value, if any.
 * @returns The limit and its source, or undefined when no gate is configured.
 */
export function resolveMaxNew(config: CodebaseIntelligenceConfig, flag: number | undefined): ResolvedGate<number> | undefined {
  return firstSet([flag, "flag"], [config.ci?.maxNew, "config:ci.maxNew"]);
}

/**
 * Effective baseline file for the `ci` command.
 * @param config - Validated config, or an empty object when there is none.
 * @param flag - Explicit `--baseline` value, if any.
 * @returns The path, as written, and its source, or undefined when there is no baseline.
 */
export function resolveBaseline(config: CodebaseIntelligenceConfig, flag: string | undefined): ResolvedGate<string> | undefined {
  return firstSet([flag, "flag"], [config.baseline, "config:baseline"]);
}

/**
 * Effective `ci` mode.
 * @param config - Validated config, or an empty object when there is none.
 * @param flag - `all` for `--all`, `new-only` for `--new-only`, undefined when neither was given.
 * @returns `new-only` unless a flag or `ci.gate` says otherwise.
 */
export function resolveCiMode(config: CodebaseIntelligenceConfig, flag: "all" | "new-only" | undefined): "all" | "new-only" {
  return flag ?? config.ci?.gate ?? "new-only";
}

/**
 * Effective git ref that new-only gating diffs against.
 * @param config - Validated config, or an empty object when there is none.
 * @param flag - Explicit `--base` value, if any.
 * @returns The ref from the flag, `ci.base`, or `origin/main`.
 */
export function resolveCiBase(config: CodebaseIntelligenceConfig, flag: string | undefined): string {
  return flag ?? config.ci?.base ?? DEFAULT_CI_BASE;
}
