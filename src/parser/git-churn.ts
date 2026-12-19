import { execFileSync } from "child_process";

/** Number of commits (across all refs) that touched each `.ts`/`.tsx` file; empty outside a git repository. */
export function getGitChurn(rootDir: string): Map<string, number> {
  const churnMap = new Map<string, number>();
  try {
    const output = execFileSync(
      "git",
      ["log", "--all", "--name-only", "--format="],
      { cwd: rootDir, encoding: "utf-8", timeout: 30000, maxBuffer: 50 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] },
    );
    for (const line of output.split("\n")) {
      const trimmed = line.trim();
      if (trimmed && (trimmed.endsWith(".ts") || trimmed.endsWith(".tsx"))) {
        churnMap.set(trimmed, (churnMap.get(trimmed) ?? 0) + 1);
      }
    }
  } catch {
    return churnMap;
  }
  return churnMap;
}
