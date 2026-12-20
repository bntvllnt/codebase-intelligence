import { z } from "zod";

/** Outcome of validating one numeric CLI flag. `value` is undefined when the flag was not given. */
export type FlagParse = { ok: true; value: number | undefined } | { ok: false; error: string };

const scoreSchema = z
  .string()
  .regex(/^[+-]?(\d+(\.\d*)?|\.\d+)$/)
  .transform(Number)
  .pipe(z.number().min(0).max(100));

const countSchema = z
  .string()
  .regex(/^\d+$/)
  .transform(Number)
  .pipe(z.number().safe());

function parseFlag(
  schema: z.ZodType<number, z.ZodTypeDef, string>,
  flag: string,
  raw: string | undefined,
  expectation: string,
): FlagParse {
  if (raw === undefined) return { ok: true, value: undefined };
  const parsed = schema.safeParse(raw);
  if (parsed.success) return { ok: true, value: parsed.data };
  return { ok: false, error: `${flag} must be ${expectation} (got ${JSON.stringify(raw)})` };
}

/**
 * Validate a score threshold flag: a plain decimal from 0 to 100, fractions allowed.
 * Rejects blanks, exponents, hex, percent signs, NaN and Infinity.
 * @param flag - Flag name used in the error message, such as `--min-score`.
 * @param raw - Raw option text from the command line, or undefined when the flag is absent.
 * @returns The parsed number, undefined when the flag is absent, or an error message.
 * @example parseScoreFlag("--min-score", "72.5") // { ok: true, value: 72.5 }
 */
export function parseScoreFlag(flag: string, raw: string | undefined): FlagParse {
  return parseFlag(scoreSchema, flag, raw, "a number from 0 to 100");
}

/**
 * Validate a count flag: digits only, a safe non-negative integer.
 * @param flag - Flag name used in the error message, such as `--max-new`.
 * @param raw - Raw option text from the command line, or undefined when the flag is absent.
 * @returns The parsed integer, undefined when the flag is absent, or an error message.
 * @example parseCountFlag("--max-new", "0") // { ok: true, value: 0 }
 */
export function parseCountFlag(flag: string, raw: string | undefined): FlagParse {
  return parseFlag(countSchema, flag, raw, "a non-negative integer");
}
