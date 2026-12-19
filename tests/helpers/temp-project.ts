import fs from "fs";
import os from "os";
import path from "path";

/** Write a real project tree (relative path to file content) into a fresh temp directory and return its root. */
export function writeProject(files: Record<string, string>): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cbi-pipeline-"));
  for (const [relativePath, content] of Object.entries(files)) {
    const target = path.join(root, relativePath);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  }
  return root;
}

/** Delete a project created by `writeProject`. */
export function removeProject(root: string): void {
  fs.rmSync(root, { recursive: true, force: true });
}
