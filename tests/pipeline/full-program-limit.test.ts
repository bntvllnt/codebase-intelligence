import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_FULL_PROGRAM_FILE_LIMIT, getFullProgramFileLimit } from "../../src/full-program-limit.js";

describe("getFullProgramFileLimit", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("returns the default when the env var is unset", () => {
    vi.stubEnv("CBI_FULL_PROGRAM_FILE_LIMIT", "");
    expect(getFullProgramFileLimit()).toBe(DEFAULT_FULL_PROGRAM_FILE_LIMIT);
    expect(DEFAULT_FULL_PROGRAM_FILE_LIMIT).toBe(1500);
  });

  it("returns the env override when it is a positive integer", () => {
    vi.stubEnv("CBI_FULL_PROGRAM_FILE_LIMIT", "42");
    expect(getFullProgramFileLimit()).toBe(42);
  });

  it.each(["abc", "0", "-5", "NaN"])("falls back to the default for invalid value %j", (raw) => {
    vi.stubEnv("CBI_FULL_PROGRAM_FILE_LIMIT", raw);
    expect(getFullProgramFileLimit()).toBe(DEFAULT_FULL_PROGRAM_FILE_LIMIT);
  });
});
