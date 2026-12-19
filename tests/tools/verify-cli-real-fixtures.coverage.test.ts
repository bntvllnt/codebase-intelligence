import { afterEach, describe, expect, it } from "vitest";
import { makeTempDir, packageVersion, removeTempDirs, writeFiles } from "./verify-cli-real-fixtures.js";

afterEach(() => {
  removeTempDirs();
});

function projectWith(manifest: string): string {
  const dir = makeTempDir();
  writeFiles(dir, { "package.json": manifest });
  return dir;
}

describe("packageVersion", () => {
  it("reads the version of the given project", () => {
    expect(packageVersion(projectWith(JSON.stringify({ name: "x", version: "1.2.3" })))).toBe("1.2.3");
  });

  it.each([
    ["a manifest that is not an object", "5"],
    ["a manifest that is null", "null"],
    ["a manifest without a version", JSON.stringify({ name: "x" })],
    ["a version that is not a string", JSON.stringify({ version: 3 })],
  ])("fails for %s", (_label, manifest) => {
    expect(() => packageVersion(projectWith(manifest))).toThrow("package.json has no version");
  });
});
