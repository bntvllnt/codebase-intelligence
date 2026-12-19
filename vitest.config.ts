import { defineConfig } from "vitest/config";
import path from "path";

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
      include: ["src/**/*.ts", "tests/helpers/**/*.ts"],
      exclude: [
        "src/types/**",
        "**/*.test.ts",
        "tests/fixture-codebase/**",
        "tests/loc-fixtures/**",
      ],
      reporter: ["text-summary", "json", "json-summary"],
      reportOnFailure: true,
      thresholds: {
        statements: 80,
        branches: 70,
        functions: 80,
        lines: 80,
      },
    },
  },
});
