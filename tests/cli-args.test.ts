import { describe, expect, it } from "vitest";
import { parseCountFlag, parseScoreFlag } from "../src/cli-args.js";

describe("parseScoreFlag", () => {
  it("passes an absent flag through as undefined", () => {
    expect(parseScoreFlag("--min-score", undefined)).toEqual({ ok: true, value: undefined });
  });

  it.each([
    ["0", 0],
    ["100", 100],
    ["72.5", 72.5],
    ["0.5", 0.5],
    [".5", 0.5],
    ["+5", 5],
  ])("accepts %j as %d", (raw, expected) => {
    expect(parseScoreFlag("--min-score", raw)).toEqual({ ok: true, value: expected });
  });

  it.each(["typo", "-1", "-0.01", "100.01", "101", "NaN", "Infinity", "-Infinity", "1e1", "0x10", "", "  ", "50%", "5 5"])(
    "rejects %j and names the flag and the range",
    (raw) => {
      const parsed = parseScoreFlag("--min-score", raw);
      expect(parsed.ok).toBe(false);
      if (!parsed.ok) {
        expect(parsed.error).toContain("--min-score");
        expect(parsed.error).toContain("0 to 100");
      }
    },
  );
});

describe("parseCountFlag", () => {
  it("passes an absent flag through as undefined", () => {
    expect(parseCountFlag("--max-new", undefined)).toEqual({ ok: true, value: undefined });
  });

  it.each([
    ["0", 0],
    ["7", 7],
    ["189", 189],
    ["1000000", 1_000_000],
  ])("accepts %j as %d", (raw, expected) => {
    expect(parseCountFlag("--max-new", raw)).toEqual({ ok: true, value: expected });
  });

  it.each(["typo", "-1", "1.5", "1e2", "0x10", "+1", "", "  ", "Infinity", "NaN", "9007199254740993"])(
    "rejects %j and names the flag and the rule",
    (raw) => {
      const parsed = parseCountFlag("--max-new", raw);
      expect(parsed.ok).toBe(false);
      if (!parsed.ok) {
        expect(parsed.error).toContain("--max-new");
        expect(parsed.error).toContain("non-negative integer");
      }
    },
  );
});
