import { z } from "zod";
import { gitProblemSchema, offHeadDigestSchema } from "../persistence/git-basis.js";
import type { FindingHistoryEntry, FindingHistoryEntryV2 } from "../types/index.js";
import { legacyRefId } from "./refs.js";

const verdictSchema = z.enum(["pass", "warn", "fail"]);
const binaryVerdictSchema = z.enum(["pass", "fail"]);
const coverageSourceSchema = z.enum(["istanbul", "static-tests"]);
const fallbackSchema = z.enum(["new-only", "changed-since", "diff-file"]);

const summarySchema = z.object({
  error: z.number(),
  warn: z.number(),
  suppressed: z.number().default(0),
  staleSuppressions: z.number().default(0),
  rules: z.record(z.string(), z.number()).default({}),
});

const legacyFields = {
  timestamp: z.string(),
  verdict: verdictSchema,
  summary: summarySchema,
  fingerprints: z.array(z.string()),
};

const legacyEntrySchema: z.ZodType<FindingHistoryEntry> = z.object(legacyFields);

/** A stored scope selector. A plaintext name from an earlier entry is hashed on read, so it never reaches a comparison or output. */
const refIdSchema = z.union([
  z.object({ kind: z.literal("default") }),
  z.object({ kind: z.literal("relative"), form: z.string() }),
  z.object({ kind: z.enum(["commit", "ref", "sha"]), hash: z.string() }),
  z.string().transform((name) => legacyRefId(name)),
]);

const basisSchema = z.object({
  toolVersion: z.string(),
  analysisMode: z.enum(["full-program", "ast-only"]),
  coverage: z.object({ source: coverageSourceSchema, basis: z.enum(["static", "partial", "measured"]) }),
  config: z.object({ analysis: z.string(), rules: z.string() }),
  baseline: z.object({ hash: z.string().nullable(), ignored: z.number() }),
  git: z.enum(["non-git", "shallow", "full"]),
  offHead: offHeadDigestSchema,
  gitProblem: gitProblemSchema,
  scope: z.object({
    gate: z.enum(["all", "new-only"]),
    base: refIdSchema.nullable(),
    changedSince: refIdSchema.nullable(),
    diffFile: z.boolean(),
    changedWorkspaces: z.boolean(),
    production: z.boolean(),
    fellBack: z.array(fallbackSchema),
    ranges: z.string().nullable().default(null),
  }),
  gates: z.object({
    failOn: z.enum(["error", "warn", "never"]),
    maxWarnings: z.number(),
    minScore: z.number(),
    maxNew: z.number().nullable(),
    overrides: z.object({ minScore: z.number().nullable(), maxNew: z.number().nullable(), failOn: z.string().nullable() }),
  }),
});

const entryV2Schema: z.ZodType<FindingHistoryEntryV2> = z.object({
  ...legacyFields,
  schema: z.literal(2),
  overallVerdict: binaryVerdictSchema,
  healthVerdict: binaryVerdictSchema,
  checkVerdict: verdictSchema,
  gates: z.array(z.object({ name: z.string(), verdict: verdictSchema })),
  health: z.object({
    score: z.number(),
    minScore: z.number(),
    scoreGap: z.number(),
    coverage: z.object({ source: coverageSourceSchema, measured: z.number(), estimated: z.number(), total: z.number() }),
  }),
  identities: z.array(
    z.object({ ruleId: z.string(), file: z.string(), messageHash: z.string(), analyzed: z.boolean(), count: z.number() }),
  ),
  scopeFiles: z.object({
    analyzed: z.array(z.string()),
    filtered: z.array(z.string()).nullable(),
    ranges: z.record(z.string(), z.string()).nullable().optional(),
    contents: z.record(z.string(), z.string()).optional(),
  }),
  basis: basisSchema,
});

/** Narrow a parsed entry to schema 2, the only shape that carries comparable evidence. */
export function isSchema2(entry: FindingHistoryEntry | FindingHistoryEntryV2): entry is FindingHistoryEntryV2 {
  return "schema" in entry;
}

/**
 * Validate one stored item. A schema 2 item that fails validation degrades to a legacy entry
 * (its verdict and fingerprints may still be readable); an unreadable item returns null.
 */
export function parseHistoryEntry(raw: unknown): FindingHistoryEntry | FindingHistoryEntryV2 | null {
  const v2 = entryV2Schema.safeParse(raw);
  if (v2.success) return v2.data;
  const legacy = legacyEntrySchema.safeParse(raw);
  return legacy.success ? legacy.data : null;
}
