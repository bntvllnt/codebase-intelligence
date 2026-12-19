import { describe, expect, it } from "vitest";
import { waitFor } from "./harness.js";

describe("waitFor", () => {
  it("resolves as soon as the predicate holds", async () => {
    let calls = 0;

    await waitFor(() => {
      calls += 1;
      return calls >= 3;
    }, "the third poll");

    expect(calls).toBe(3);
  });

  it("rejects naming what it waited for when the predicate never holds", async () => {
    await expect(waitFor(() => false, "a server that never starts", 60)).rejects.toThrow("Timed out waiting for a server that never starts");
  });
});
