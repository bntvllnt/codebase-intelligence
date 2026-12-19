import path from "node:path";
import { fileURLToPath } from "node:url";

const FIXTURE_SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../fixture-codebase/src");

/** The checked-in fixture project's source directory. */
export function getFixtureSrcPath(): string {
  return FIXTURE_SRC;
}
