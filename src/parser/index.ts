import ts from "typescript";
import path from "path";
import fs from "fs";
import type { ParsedFile } from "../types/index.js";
import { getFullProgramFileLimit } from "../full-program-limit.js";
import { extractCallSites } from "./call-sites.js";
import { extractExports, extractExportsSyntax } from "./extract-exports.js";
import { extractImports } from "./extract-imports.js";
import { findTypeScriptFiles } from "./file-discovery.js";
import { getGitChurn } from "./git-churn.js";
import { resolveImportPaths } from "./import-resolution.js";
import { loadPathAliases, type PathAlias } from "./path-aliases.js";
import { extractSymbols, extractSymbolsSyntax } from "./symbols.js";
import { matchTestFiles } from "./test-matching.js";

function parseFile(
  sourceFile: ts.SourceFile,
  checker: ts.TypeChecker | undefined,
  rootDir: string,
  aliases: PathAlias[],
): ParsedFile {
  const end = sourceFile.getEnd();
  const loc = end === 0 ? 0 : sourceFile.getLineAndCharacterOfPosition(end - 1).line + 1;

  return {
    path: sourceFile.fileName,
    relativePath: path.relative(rootDir, sourceFile.fileName),
    loc,
    exports: checker ? extractExports(sourceFile, checker) : extractExportsSyntax(sourceFile),
    symbols: checker ? extractSymbols(sourceFile, checker) : extractSymbolsSyntax(sourceFile),
    imports: extractImports(sourceFile, aliases),
    callSites: checker ? extractCallSites(sourceFile, checker, rootDir) : [],
    churn: 0,
    isTestFile: false,
  };
}

function warnSkipped(rootDir: string, filePath: string): void {
  console.warn(`Skipped ${path.relative(rootDir, filePath)}: parse error`);
}

function parseSyntaxOnly(tsFiles: string[], rootDir: string, aliases: PathAlias[]): ParsedFile[] {
  const parsed: ParsedFile[] = [];
  for (const filePath of tsFiles) {
    try {
      const sourceFile = ts.createSourceFile(
        filePath,
        fs.readFileSync(filePath, "utf-8"),
        ts.ScriptTarget.ES2022,
        true,
        filePath.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
      );
      parsed.push({ ...parseFile(sourceFile, undefined, rootDir, aliases), analysisMode: "ast-only" });
    } catch {
      warnSkipped(rootDir, filePath);
    }
  }
  return parsed;
}

function parseWithProgram(tsFiles: string[], rootDir: string, aliases: PathAlias[]): ParsedFile[] {
  const program = ts.createProgram(tsFiles, {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.Node16,
    moduleResolution: ts.ModuleResolutionKind.Node16,
    allowJs: false,
    noEmit: true,
  });
  const checker = program.getTypeChecker();

  const parsed: ParsedFile[] = [];
  for (const filePath of tsFiles) {
    const sourceFile = program.getSourceFile(filePath);
    if (!sourceFile) continue;

    try {
      parsed.push({ ...parseFile(sourceFile, checker, rootDir, aliases), analysisMode: "full-program" });
    } catch {
      warnSkipped(rootDir, filePath);
    }
  }
  return parsed;
}

/**
 * Parse every TypeScript file under a directory into exports, symbols, imports, call sites, churn and test links.
 * Uses a full type-checked program up to the full-program file limit and syntax-only parsing above it.
 *
 * @throws when the directory does not exist or contains no TypeScript files.
 */
export function parseCodebase(rootDir: string): ParsedFile[] {
  const absoluteRoot = path.resolve(rootDir);
  if (!fs.existsSync(absoluteRoot)) {
    throw new Error(`Directory not found: ${rootDir}`);
  }

  const tsFiles = findTypeScriptFiles(absoluteRoot);
  if (tsFiles.length === 0) {
    throw new Error(`No TypeScript files found in ${rootDir}`);
  }

  const aliases = loadPathAliases(absoluteRoot);
  const parsed = tsFiles.length > getFullProgramFileLimit()
    ? parseSyntaxOnly(tsFiles, absoluteRoot, aliases)
    : parseWithProgram(tsFiles, absoluteRoot, aliases);

  const resolved = resolveImportPaths(parsed, absoluteRoot, aliases);
  const churnMap = getGitChurn(absoluteRoot);
  return matchTestFiles(resolved).map((file) => ({
    ...file,
    churn: churnMap.get(file.relativePath) ?? 0,
  }));
}
