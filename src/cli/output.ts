import type { CliRuntime } from "./runtime.js";

function isJsonObject(data: unknown): data is Record<string, unknown> {
  return typeof data === "object" && data !== null && !Array.isArray(data);
}

/** Write a result line to stdout. */
export function writeLine(runtime: CliRuntime, text: string): void {
  runtime.io.stdout(`${text}\n`);
}

/** Write a progress or status line to stderr so stdout stays machine-readable. */
export function writeProgress(runtime: CliRuntime, message: string): void {
  runtime.io.stderr(`${message}\n`);
}

/** A callback for graph loading that forwards each progress message to stderr. */
export function progressReporter(runtime: CliRuntime): (event: { readonly message: string }) => void {
  return (event) => {
    writeProgress(runtime, event.message);
  };
}

/** Write pretty JSON to stdout, adding the cache facts of the loaded graph to object payloads. */
export function writeJson(runtime: CliRuntime, data: unknown): void {
  const payload = runtime.cacheFacts && isJsonObject(data) ? { ...data, cache: runtime.cacheFacts } : data;
  runtime.io.stdout(`${JSON.stringify(payload, null, 2)}\n`);
}

/** Write a result as JSON when `asJson` is set, otherwise as the given text. */
export function writeResult(runtime: CliRuntime, asJson: boolean, data: unknown, text: () => string): void {
  if (asJson) writeJson(runtime, data);
  else writeLine(runtime, text());
}
