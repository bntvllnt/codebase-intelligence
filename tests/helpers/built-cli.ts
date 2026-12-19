import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

/**
 * Absolute path of the built CLI of a project (this repository by default); runs `pnpm build` there first when `dist/` is missing.
 * @param root - Project root whose `dist/cli.js` is wanted.
 */
export function builtCliPath(root: string = repoRoot): string {
  const cliPath = path.join(root, "dist", "cli.js");
  if (!fs.existsSync(cliPath)) execSync("pnpm build", { cwd: root, stdio: "inherit" });
  return cliPath;
}
