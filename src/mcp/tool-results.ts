import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function jsonToolResult(payload: unknown, isError = false): CallToolResult {
  const result: CallToolResult = {
    content: [{ type: "text", text: JSON.stringify(payload, null, isError ? undefined : 2) }],
  };
  if (isError) result.isError = true;
  return result;
}

export function errorPayload(
  result: { ok: false; error: string; data?: unknown },
  nextSteps?: string[],
): Record<string, unknown> {
  const payload = isRecord(result.data) && typeof result.data.error === "string"
    ? result.data
    : { error: result.error };
  return nextSteps ? { ...payload, nextSteps } : payload;
}
