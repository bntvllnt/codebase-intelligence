export interface CliArgs {
  targets: string[];
  home: string | undefined;
  profile: string | undefined;
  discover: boolean;
  matrixFile: string | undefined;
}

export interface Config {
  profile: string;
  timeoutMs: number;
  maxBufferBytes: number;
  targetSpecs: string[];
  matrixFile: string | undefined;
  homeDir: string | undefined;
  discover: boolean;
  discoverDepth: number;
  discoverLimit: number;
  minFiles: number;
  minDependencies: number;
}

export function parseCliArgs(argv: readonly string[]): CliArgs;
export function resolveConfig(argv: readonly string[], env: Readonly<Record<string, string | undefined>>): Config;
export function profileError(profile: string): string | undefined;
