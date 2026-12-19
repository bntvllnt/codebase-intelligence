import { describe, expect, it } from "vitest";
import { errorMessage } from "./error-message.js";

describe("errorMessage", () => {
  it("returns the message of an Error", () => {
    expect(errorMessage(new RangeError("out of range"))).toBe("out of range");
  });

  it("stringifies anything that is not an Error", () => {
    expect(errorMessage("plain text")).toBe("plain text");
    expect(errorMessage(42)).toBe("42");
    expect(errorMessage(undefined)).toBe("undefined");
  });
});
