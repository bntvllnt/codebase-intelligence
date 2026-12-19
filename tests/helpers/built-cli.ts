import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const cliPath = path.join(repoRoot, "dist", "cli.js");

/** Absolute path of the built CLI; runs `pnpm build` first when `dist/` is missing. */
export function builtCliPath(): string {
  if (!fs.existsSync(cliPath)) execSync("pnpm build", { cwd: repoRoot, stdio: "inherit" });
  return cliPath;
}
