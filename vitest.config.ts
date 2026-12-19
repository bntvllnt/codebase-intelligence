import { defineConfig } from "vitest/config";
import path from "path";
import scope from "./tools/coverage-scope.json";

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
