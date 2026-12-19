import { defineConfig } from "vitest/config";
import { BaseSequencer, type TestSequencer, type TestSpecification, type Vitest } from "vitest/node";
import path from "path";
import scope from "./tools/coverage-scope.json";
import { loadDurations, shardSpecs } from "./tools/shard-plan.mjs";

/**
 * `--shard=i/n` splits test files by measured duration (tools/test-durations.json)
 * instead of vitest's equal file counts, so CI shards finish close together.
 * Ordering within a shard stays vitest's default.
 */
class DurationSequencer implements TestSequencer {
  private readonly base: BaseSequencer;

  constructor(private readonly ctx: Vitest) {
    this.base = new BaseSequencer(ctx);
  }

  shard(files: TestSpecification[]): TestSpecification[] {
    const { root, shard } = this.ctx.config;
    if (!shard) return files;
    return shardSpecs(files, { root, weights: loadDurations(), index: shard.index, count: shard.count });
  }

  sort(files: TestSpecification[]): Promise<TestSpecification[]> {
    return this.base.sort(files);
  }
}

/**
 * What counts as executable source, and the coverage floor, come from
 * tools/coverage-scope.json. tools/check-coverage.mjs reads the same file, so
 * the report and the gate cannot drift apart. With `coverage.include` set,
 * files that no test loads are still reported, at 0%.
 */
export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "."),
    },
  },
  test: {
    globals: true,
    include: ["src/**/*.test.ts", "tests/**/*.test.ts"],
    pool: "threads",
    testTimeout: 60000,
    hookTimeout: 60000,
    teardownTimeout: 30000,
    sequence: { sequencer: DurationSequencer },
    coverage: {
      provider: "v8",
      include: scope.include,
      exclude: scope.exclude.map((entry) => entry.pattern),
      reporter: ["text-summary", "json", "json-summary"],
      reportOnFailure: true,
      thresholds: {
        statements: scope.floor,
        branches: scope.floor,
        functions: scope.floor,
        lines: scope.floor,
      },
    },
  },
});
