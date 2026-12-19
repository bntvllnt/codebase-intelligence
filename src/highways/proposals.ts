import { compareSteps, directCallees, reachableFrom, type CallIndex } from "./call-index.js";
import { hashId, kebabWords, pascalWords, splitWords } from "./text.js";
import type { HighwayCycleSafety, HighwayProposal, HighwayRoute, HighwayStep, RouteCandidate } from "./types.js";

const SINK_VERBS = ["insert", "save", "write", "publish"];

function commonDirectory(files: readonly string[]): string {
  const directories = files.map((file) => file.includes("/") ? file.slice(0, file.lastIndexOf("/")) : "");
  const first = directories[0] ?? "";
  return directories.every((directory) => directory === first) ? first : "";
}

function proposedHighwayName(operation: string, shape: string | undefined, sink: HighwayStep): string {
  const suffix = shape ? pascalWords(shape) : pascalWords(sink.symbol.replace(/^(insert|save|write|publish)/i, ""));
  return `${operation}${suffix || pascalWords(sink.symbol)}`;
}

function proposedHighwayFile(name: string, entryFiles: readonly string[]): string {
  const directory = commonDirectory(entryFiles);
  const filename = `${kebabWords(name)}.highway.ts`;
  return directory ? `${directory}/${filename}` : filename;
}

const STEP_VARIABLES: ReadonlyArray<readonly [string, string]> = [
  ["normalize", "normalized"],
  ["validate", "valid"],
  ["parse", "parsed"],
  ["format", "formatted"],
  ["build", "built"],
  ["transform", "transformed"],
  ["load", "loaded"],
  ["fetch", "fetched"],
];

function variableNameForStep(symbol: string, fallbackIndex: number): string {
  const words = splitWords(symbol);
  const match = STEP_VARIABLES.find(([verb]) => words.includes(verb));
  return match ? match[1] : `step${fallbackIndex}`;
}

function inferInputType(routes: readonly HighwayRoute[], index: CallIndex, shape: string | undefined): string {
  if (shape) return shape;
  for (const route of routes) {
    const parameterType = index.symbolsById.get(route.entryPoint.id)?.typeFacts?.parameters[0]?.type;
    if (parameterType) return parameterType;
  }
  return "unknown";
}

function inferOutputType(sink: HighwayStep, routes: readonly HighwayRoute[], index: CallIndex): string {
  const sinkReturnType = index.symbolsById.get(sink.id)?.typeFacts?.returnType;
  if (sinkReturnType) return sinkReturnType;
  for (const route of routes) {
    const entryReturnType = index.symbolsById.get(route.entryPoint.id)?.typeFacts?.returnType;
    if (entryReturnType) return entryReturnType;
  }
  return "unknown";
}

function proposalStepRank(step: HighwayStep, sink: HighwayStep): number {
  if (step.id === sink.id) return 100;
  const words = splitWords(step.symbol);
  if (words.includes("parse")) return 10;
  if (words.includes("normalize")) return 20;
  if (words.includes("transform")) return 30;
  if (words.includes("validate")) return 40;
  if (SINK_VERBS.some((verb) => words.includes(verb))) return 100;
  return 60;
}

/** Callees every route's entry point already calls directly, ordered as a pipeline (parse first, sink last). */
export function commonDirectCalleesForProposal(routes: readonly HighwayRoute[], sink: HighwayStep, index: CallIndex): HighwayStep[] {
  const [firstRoute] = routes;
  return directCallees(index, firstRoute.entryPoint.id)
    .filter((step) => routes.every((route) =>
      directCallees(index, route.entryPoint.id).some((callee) => callee.id === step.id),
    ))
    .sort((left, right) => proposalStepRank(left, sink) - proposalStepRank(right, sink) || compareSteps(left, right));
}

function proposalStepsForRoutes(routes: readonly HighwayRoute[], sink: HighwayStep, index: CallIndex): HighwayStep[] {
  const sharedSteps = commonDirectCalleesForProposal(routes, sink, index);
  return sharedSteps.some((step) => step.id === sink.id) ? sharedSteps : [...sharedSteps, sink];
}

function skeletonForProposal(name: string, inputType: string, outputType: string, steps: readonly HighwayStep[]): string {
  const lines = [`export function ${name}(input: ${inputType}): ${outputType} {`];
  let currentValue = "input";
  for (const [position, step] of steps.slice(0, -1).entries()) {
    const nextValue = variableNameForStep(step.symbol, position + 1);
    lines.push(`  const ${nextValue} = ${step.symbol}(${currentValue});`);
    currentValue = nextValue;
  }
  const sink = steps[steps.length - 1];
  lines.push(`  return ${sink.symbol}(${currentValue});`, "}");
  return lines.join("\n");
}

function cycleSafetyForProposal(
  proposalName: string,
  routes: readonly HighwayRoute[],
  sink: HighwayStep,
  index: CallIndex,
): HighwayCycleSafety {
  const entryPoints = [...new Set(routes.map((route) => route.entryPoint))].sort((left, right) => left.symbol.localeCompare(right.symbol));
  const checkedEdges = [
    ...entryPoints.map((entryPoint) => `${entryPoint.symbol} -> ${proposalName}`),
    `${proposalName} -> ${sink.symbol}`,
  ];
  const unsafeEntry = entryPoints.find((entryPoint) => reachableFrom(sink.id, entryPoint.id, index));
  return {
    safe: !unsafeEntry,
    checkedEdges,
    reason: unsafeEntry
      ? `${sink.symbol} already reaches ${unsafeEntry.symbol}; rerouting through ${proposalName} could create a cycle.`
      : `${proposalName} is a new node and ${sink.symbol} does not reach the affected entry points.`,
  };
}

/** A new canonical function (name, file, signature, skeleton, reroute plan) that the routes could converge on. */
export function createProposal(
  operation: string,
  shape: string | undefined,
  sink: HighwayStep,
  routes: readonly HighwayRoute[],
  index: CallIndex,
): HighwayProposal {
  const name = proposedHighwayName(operation, shape, sink);
  const inputType = inferInputType(routes, index, shape);
  const outputType = inferOutputType(sink, routes, index);
  const sharedSteps = proposalStepsForRoutes(routes, sink, index);
  return {
    name,
    file: proposedHighwayFile(name, routes.map((route) => route.entryPoint.file)),
    signature: `${name}(input: ${inputType}): ${outputType}`,
    skeleton: skeletonForProposal(name, inputType, outputType, sharedSteps),
    reroutePlan: routes
      .map((route) => ({
        entryPoint: route.entryPoint.symbol,
        replaceSteps: sharedSteps.map((step) => step.symbol),
        call: name,
      }))
      .sort((left, right) => left.entryPoint.localeCompare(right.entryPoint)),
    cycleSafety: cycleSafetyForProposal(name, routes, sink, index),
  };
}

/** The not-yet-existing canonical node a synthesis opportunity points at. */
export function createProposedStep(
  operation: string,
  shape: string | undefined,
  sink: HighwayStep,
  routes: readonly RouteCandidate[],
): HighwayStep {
  const name = proposedHighwayName(operation, shape, sink);
  const file = proposedHighwayFile(name, routes.map((route) => route.entryPoint.file));
  return {
    id: `proposed::${hashId([operation, shape ?? "", sink.id, file, name])}`,
    file,
    symbol: name,
    proposed: true,
  };
}
