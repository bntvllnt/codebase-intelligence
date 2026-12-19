import { describe, expect, it } from "vitest";
import { parseCliArgs, profileError, resolveConfig } from "../../tools/verify-cli-real-config.mjs";

describe("parseCliArgs", () => {
  it("returns empty defaults for no arguments", () => {
    expect(parseCliArgs([])).toEqual({
      targets: [],
      home: undefined,
      profile: undefined,
      discover: false,
      matrixFile: undefined,
    });
  });

  it("reads every flag with a value", () => {
    const parsed = parseCliArgs([
      "--profile", "heavy",
      "--targets", "/a,/b",
      "--home", "/h",
      "--matrix", "/m.json",
      "--discover-home",
    ]);
    expect(parsed).toEqual({
      targets: ["/a", "/b"],
      home: "/h",
      profile: "heavy",
      discover: true,
      matrixFile: "/m.json",
    });
  });

  it("accepts the singular --target and the long --matrix-file spelling and accumulates targets", () => {
    const parsed = parseCliArgs(["--target", "/a", "--targets", "/b,/c", "--matrix-file", "/m.json"]);
    expect(parsed.targets).toEqual(["/a", "/b", "/c"]);
    expect(parsed.matrixFile).toBe("/m.json");
  });

  it("ignores value flags that have no value, empty values and unknown arguments", () => {
    expect(parseCliArgs(["--profile"]).profile).toBeUndefined();
    expect(parseCliArgs(["--targets"]).targets).toEqual([]);
    expect(parseCliArgs(["--home"]).home).toBeUndefined();
    expect(parseCliArgs(["--matrix"]).matrixFile).toBeUndefined();
    expect(parseCliArgs(["--profile", ""]).profile).toBeUndefined();
    expect(parseCliArgs(["positional", "--unknown", "--profile", "heavy"]).profile).toBe("heavy");
  });
});

describe("resolveConfig", () => {
  it("uses the default profile, 60s timeout and 64 MiB buffer with an empty environment", () => {
    expect(resolveConfig([], {})).toEqual({
      profile: "default",
      timeoutMs: 60000,
      maxBufferBytes: 64 * 1024 * 1024,
      targetSpecs: [""],
      matrixFile: undefined,
      homeDir: undefined,
      discover: false,
      discoverDepth: 5,
      discoverLimit: 6,
      minFiles: 300,
      minDependencies: 0,
    });
  });

  it("gives the heavy profile a 180s timeout unless one is set", () => {
    expect(resolveConfig([], { CBI_REAL_PROFILE: "heavy" }).timeoutMs).toBe(180000);
    expect(resolveConfig([], { CBI_REAL_PROFILE: "heavy", CBI_REAL_TIMEOUT_MS: "5" }).timeoutMs).toBe(5);
  });

  it("reads every CBI_REAL_* variable", () => {
    const config = resolveConfig([], {
      CBI_REAL_PROFILE: "heavy",
      CBI_REAL_TIMEOUT_MS: "1234",
      CBI_REAL_MAX_BUFFER: "99",
      CBI_REAL_TARGETS: "/a,/b",
      CBI_REAL_MATRIX: "/m.json",
      CBI_REAL_HOME: "/srv/fake-home",
      CBI_REAL_DISCOVER_DEPTH: "2",
      CBI_REAL_DISCOVER_LIMIT: "3",
      CBI_REAL_MIN_FILES: "40",
      CBI_REAL_MIN_DEPS: "7",
    });
    expect(config).toEqual({
      profile: "heavy",
      timeoutMs: 1234,
      maxBufferBytes: 99,
      targetSpecs: ["/a", "/b"],
      matrixFile: "/m.json",
      homeDir: "/srv/fake-home",
      discover: true,
      discoverDepth: 2,
      discoverLimit: 3,
      minFiles: 40,
      minDependencies: 7,
    });
  });

  it("lets flags win over environment variables and appends flag targets after env targets", () => {
    const config = resolveConfig(
      ["--profile", "default", "--targets", "/flag", "--matrix", "/flag.json", "--home", "/flag-home"],
      {
        CBI_REAL_PROFILE: "heavy",
        CBI_REAL_TARGETS: "/env",
        CBI_REAL_MATRIX: "/env.json",
        CBI_REAL_HOME: "/env-home",
      },
    );
    expect(config.profile).toBe("default");
    expect(config.targetSpecs).toEqual(["/env", "/flag"]);
    expect(config.matrixFile).toBe("/flag.json");
    expect(config.homeDir).toBe("/flag-home");
  });

  it("turns discovery on from the flag, CBI_REAL_DISCOVER_HOME=1, or a home directory only", () => {
    expect(resolveConfig(["--discover-home"], {}).discover).toBe(true);
    expect(resolveConfig([], { CBI_REAL_DISCOVER_HOME: "1" }).discover).toBe(true);
    expect(resolveConfig(["--home", "/h"], {}).discover).toBe(true);
    expect(resolveConfig([], { CBI_REAL_DISCOVER_HOME: "0" }).discover).toBe(false);
  });

  it("keeps an unparseable number as NaN instead of throwing", () => {
    expect(resolveConfig([], { CBI_REAL_TIMEOUT_MS: "soon" }).timeoutMs).toBeNaN();
  });
});

describe("profileError", () => {
  it.each(["default", "heavy"])("accepts %s", (profile) => {
    expect(profileError(profile)).toBeUndefined();
  });

  it.each(["", "Heavy", "bogus"])("rejects %j with the usage message", (profile) => {
    expect(profileError(profile)).toBe(`Unknown CBI_REAL_PROFILE=${profile}; expected default or heavy`);
  });
});
