export interface Io {
  cwd: string;
  homedir: string;
  stdout: (line: string) => void;
  stderr: (line: string) => void;
}

export function main(argv: readonly string[], env: Readonly<Record<string, string | undefined>>, io: Io): number;
