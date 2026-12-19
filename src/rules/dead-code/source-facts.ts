import path from "node:path";
import ts from "typescript";
import type { RuleContext } from "../engine.js";
import {
  classMemberName,
  isExported,
  isPrivateClassMember,
  jsDocTagNames,
  locationOf,
  propertyAccessOwner,
  propertyNameText,
} from "./ast-helpers.js";
import { dependencyUseFromNode, type DependencyUse, type UseSite } from "./dependency-uses.js";
import { isTestPath } from "./paths.js";

export interface TypeDeclarationFact {
  file: string;
  name: string;
  kind: "type" | "interface";
  line: number;
  column: number;
  exported: boolean;
  jsDocTags: Set<string>;
}

export interface MemberDeclarationFact {
  file: string;
  name: string;
  owner: string;
  kind: "private-class-member" | "enum-member";
  line: number;
  column: number;
  used: boolean;
  jsDocTags: Set<string>;
}

export interface ParsedSourceFacts {
  types: TypeDeclarationFact[];
  members: MemberDeclarationFact[];
  dependencyUses: DependencyUse[];
}

interface FactsState {
  site: UseSite;
  typeDeclarations: Map<string, TypeDeclarationFact>;
  declarationPositions: Set<number>;
  identifierReferences: Map<string, number>;
  enumMembers: MemberDeclarationFact[];
  classMembers: MemberDeclarationFact[];
  propertyReferences: Set<string>;
  dependencyUses: DependencyUse[];
}

const SOURCE_FACTS_CACHE = new WeakMap<RuleContext, ParsedSourceFacts[]>();

function recordTypeDeclaration(
  node: ts.TypeAliasDeclaration | ts.InterfaceDeclaration,
  kind: TypeDeclarationFact["kind"],
  state: FactsState,
): void {
  const { sourceFile, file } = state.site;
  state.declarationPositions.add(node.name.getStart(sourceFile));
  state.typeDeclarations.set(node.name.text, {
    file,
    name: node.name.text,
    kind,
    ...locationOf(sourceFile, node.name),
    exported: isExported(node),
    jsDocTags: jsDocTagNames(node),
  });
}

function recordEnumMembers(node: ts.EnumDeclaration, state: FactsState): void {
  const { sourceFile, file } = state.site;
  state.declarationPositions.add(node.name.getStart(sourceFile));
  for (const member of node.members) {
    const name = propertyNameText(member.name, sourceFile);
    if (!name) continue;
    state.declarationPositions.add(member.name.getStart(sourceFile));
    state.enumMembers.push({
      file,
      name,
      owner: node.name.text,
      kind: "enum-member",
      ...locationOf(sourceFile, member.name),
      used: false,
      jsDocTags: jsDocTagNames(member),
    });
  }
}

function recordClassMembers(node: ts.ClassDeclaration, className: string, state: FactsState): void {
  const { sourceFile, file } = state.site;
  for (const member of node.members) {
    const name = classMemberName(member, sourceFile);
    if (!name || !isPrivateClassMember(member)) continue;
    state.declarationPositions.add(member.name.getStart(sourceFile));
    state.classMembers.push({
      file,
      name,
      owner: className,
      kind: "private-class-member",
      ...locationOf(sourceFile, member.name),
      used: false,
      jsDocTags: jsDocTagNames(member),
    });
  }
}

function recordDeclaration(node: ts.Node, state: FactsState): void {
  if (ts.isTypeAliasDeclaration(node)) recordTypeDeclaration(node, "type", state);
  else if (ts.isInterfaceDeclaration(node)) recordTypeDeclaration(node, "interface", state);
  else if (ts.isEnumDeclaration(node) && !isExported(node)) recordEnumMembers(node, state);
  else if (ts.isClassDeclaration(node) && node.name) recordClassMembers(node, node.name.text, state);
}

function visitDeclarations(node: ts.Node, state: FactsState): void {
  const use = dependencyUseFromNode(node, state.site);
  if (use) state.dependencyUses.push(use);
  recordDeclaration(node, state);
  ts.forEachChild(node, (child) => {
    visitDeclarations(child, state);
  });
}

function recordPropertyReference(node: ts.Node, state: FactsState): void {
  const { sourceFile } = state.site;
  if (ts.isPropertyAccessExpression(node)) {
    const name = propertyNameText(node.name, sourceFile);
    const owner = propertyAccessOwner(node.expression, sourceFile);
    if (name && owner) state.propertyReferences.add(`${owner}.${name}`);
  } else if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)) {
    const owner = propertyAccessOwner(node.expression, sourceFile);
    if (owner) state.propertyReferences.add(`${owner}.${node.argumentExpression.text}`);
  }
}

function visitReferences(node: ts.Node, state: FactsState): void {
  if (ts.isIdentifier(node) && !state.declarationPositions.has(node.getStart(state.site.sourceFile))) {
    state.identifierReferences.set(node.text, (state.identifierReferences.get(node.text) ?? 0) + 1);
  }
  recordPropertyReference(node, state);
  ts.forEachChild(node, (child) => {
    visitReferences(child, state);
  });
}

function toFacts(state: FactsState): ParsedSourceFacts {
  const types = [...state.typeDeclarations.values()].filter((typeFact) =>
    typeFact.exported || (state.identifierReferences.get(typeFact.name) ?? 0) === 0,
  );
  const members = [
    ...state.enumMembers.map((member) => ({
      ...member,
      used: state.propertyReferences.has(`${member.owner}.${member.name}`),
    })),
    ...state.classMembers.map((member) => ({
      ...member,
      used: state.propertyReferences.has(`this.${member.name}`) || state.propertyReferences.has(`${member.owner}.${member.name}`),
    })),
  ];
  return { types, members, dependencyUses: state.dependencyUses };
}

function parseSourceFacts(ctx: RuleContext, file: string): ParsedSourceFacts | null {
  const source = ctx.sourceOf(file);
  if (source === null) return null;

  const sourceFile = ts.createSourceFile(
    path.join(ctx.rootDir, file),
    source,
    ts.ScriptTarget.ES2022,
    true,
    file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const state: FactsState = {
    site: { sourceFile, file, isTestFile: ctx.graph.fileMetrics.get(file)?.isTestFile ?? isTestPath(file) },
    typeDeclarations: new Map(),
    declarationPositions: new Set(),
    identifierReferences: new Map(),
    enumMembers: [],
    classMembers: [],
    propertyReferences: new Set(),
    dependencyUses: [],
  };

  visitDeclarations(sourceFile, state);
  visitReferences(sourceFile, state);
  return toFacts(state);
}

/** Per-file declaration, member and dependency facts, parsed once per rule context and cached. */
export function collectSourceFacts(ctx: RuleContext): ParsedSourceFacts[] {
  const cached = SOURCE_FACTS_CACHE.get(ctx);
  if (cached) return cached;

  const facts = ctx.fileRelPaths
    .slice()
    .sort((left, right) => left.localeCompare(right))
    .map((file) => parseSourceFacts(ctx, file))
    .filter((parsed): parsed is ParsedSourceFacts => parsed !== null);
  SOURCE_FACTS_CACHE.set(ctx, facts);
  return facts;
}
