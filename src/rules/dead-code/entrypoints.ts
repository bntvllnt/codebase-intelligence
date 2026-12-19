import path from "node:path";
import type { FileMetrics } from "../../types/index.js";
import type { RuleContext } from "../engine.js";
import { globMatches, isTestPath } from "./paths.js";

function frameworkEntrypointReason(file: string): string | null {
  if (/^(?:src\/)?app\/.*(?:page|layout|route|loading|error|not-found)\.tsx?$/.test(file)) return "next-app-router";
  if (/^(?:src\/)?pages\/.*\.(?:ts|tsx)$/.test(file)) return "next-pages-router";
  if (/^convex\/.*\.ts$/.test(file)) return "convex-functions";
  return null;
}

function conventionalEntrypointReason(file: string): string | null {
  const basename = path.posix.basename(file);
  if (basename === "index.ts" || basename === "index.tsx") return `conventional entrypoint:${basename}`;
  const isMainOrCli = basename === "main.ts" || basename === "main.tsx" || basename === "cli.ts" || basename === "cli.tsx";
  if (isMainOrCli && file.startsWith("src/")) return `conventional entrypoint:${basename}`;
  return null;
}

/**
 * Why a file counts as an entrypoint (and so is never reported dead), or null when it is not one.
 * Checked in order: package entrypoint, test file, configured `entry` glob, framework route, convention.
 */
export function entrypointReason(ctx: RuleContext, file: string, metrics: FileMetrics): string | null {
  if (metrics.isPackageEntrypoint) return metrics.packageEntrypointReason || "package entrypoint";
  if (metrics.isTestFile || isTestPath(file)) return "test file";

  const configuredEntry = ctx.config.entry?.find((pattern) => globMatches(file, pattern));
  if (configuredEntry) return `config.entry:${configuredEntry}`;

  return frameworkEntrypointReason(file) ?? conventionalEntrypointReason(file);
}
