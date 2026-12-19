export function text(lines: readonly string[]): string {
  return lines.join("\n");
}

export function signatureSuffix(signature: string | undefined): string {
  return signature ? ` — ${signature}` : "";
}
