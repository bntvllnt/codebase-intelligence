#!/usr/bin/env node
/**
 * Writes the package version and a content hash into the frontmatter of
 * skills/codebase-intelligence/SKILL.md. Run it (`pnpm skill:stamp`) after
 * editing the skill or bumping the version in package.json; a test fails until
 * the committed file is stamped.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { stampSkill } from "../dist/install/skills.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const skillPath = path.join(root, "skills", "codebase-intelligence", "SKILL.md");
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf-8"));

const before = fs.readFileSync(skillPath, "utf-8");
const after = stampSkill(before, pkg.version);

if (after === before) {
  console.log(`SKILL.md already stamped for ${pkg.version}`);
} else {
  fs.writeFileSync(skillPath, after, "utf-8");
  console.log(`SKILL.md stamped for ${pkg.version}`);
}
