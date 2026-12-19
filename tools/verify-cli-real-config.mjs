/**
 * Flag and CBI_REAL_* environment parsing for the real-codebase verification tool.
 * Pure: reads only its arguments.
 */

const PROFILES = new Set(["default", "heavy"]);

/**
 * Parse the flags the tool understands; unknown arguments and flags missing a value are ignored.
 * @param {readonly string[]} argv arguments after the script name
 */
export function parseCliArgs(argv) {
  const parsed = { targets: [], home: undefined, profile: undefined, discover: false, matrixFile: undefined };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = argv[i + 1];
    if (arg === "--profile" && next) {
      parsed.profile = next;
      i += 1;
    } else if ((arg === "--targets" || arg === "--target") && next) {
      parsed.targets.push(...next.split(","));
      i += 1;
    } else if (arg === "--home" && next) {
      parsed.home = next;
      i += 1;
    } else if (arg === "--discover-home") {
      parsed.discover = true;
    } else if ((arg === "--matrix" || arg === "--matrix-file") && next) {
      parsed.matrixFile = next;
      i += 1;
    }
  }
  return parsed;
}

/**
 * Merge flags and environment into one config. Flags win over environment variables.
 * @param {readonly string[]} argv arguments after the script name
 * @param {Readonly<Record<string, string | undefined>>} env
 */
export function resolveConfig(argv, env) {
  const cliArgs = parseCliArgs(argv);
  const profile = cliArgs.profile ?? env.CBI_REAL_PROFILE ?? "default";
  const homeDir = cliArgs.home ?? env.CBI_REAL_HOME;
  return {
    profile,
    timeoutMs: Number.parseInt(env.CBI_REAL_TIMEOUT_MS ?? (profile === "heavy" ? "180000" : "60000"), 10),
    maxBufferBytes: Number.parseInt(env.CBI_REAL_MAX_BUFFER ?? String(64 * 1024 * 1024), 10),
    targetSpecs: [...(env.CBI_REAL_TARGETS ?? "").split(","), ...cliArgs.targets],
    matrixFile: cliArgs.matrixFile ?? env.CBI_REAL_MATRIX,
    homeDir,
    discover: cliArgs.discover || env.CBI_REAL_DISCOVER_HOME === "1" || Boolean(homeDir),
    discoverDepth: Number.parseInt(env.CBI_REAL_DISCOVER_DEPTH ?? "5", 10),
    discoverLimit: Number.parseInt(env.CBI_REAL_DISCOVER_LIMIT ?? "6", 10),
    minFiles: Number.parseInt(env.CBI_REAL_MIN_FILES ?? "300", 10),
    minDependencies: Number.parseInt(env.CBI_REAL_MIN_DEPS ?? "0", 10),
  };
}

/**
 * Explain why a profile is unsupported.
 * @param {string} profile
 * @returns {string | undefined} the usage error, or undefined when the profile is supported
 */
export function profileError(profile) {
  return PROFILES.has(profile) ? undefined : `Unknown CBI_REAL_PROFILE=${profile}; expected default or heavy`;
}
