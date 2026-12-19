import eslint from "@eslint/js";
import tseslint from "typescript-eslint";

// Size guardrails for non-test source. These are ratchets set just above the
// current worst offender (complexity 69 in analyzer, 1268 lines in cli.ts),
// so they only stop new regressions. Lower them as the large files and
// functions are split; codebase-intelligence.json warns at complexity 20.
// Measure the current maxima with:
//   eslint src/ --ignore-pattern '**/*.test.ts' \
//     --rule '{"complexity":["error",1],"max-lines":["error",{"max":1}]}' -f json
const LIMITS = {
  complexity: 70,
  maxLines: 1300,
};

// Architecture zones, mirrored from "boundaries" in codebase-intelligence.json.
// Each value is the regex tail matched against a relative import specifier.
// Surfaces (cli.ts, mcp/) may import anything, so they have no entry in ALLOWED.
const ZONE_SPECIFIERS = {
  types: "types/",
  parser: "parser/",
  graph: "graph/",
  analyzer: "analyzer/",
  core: "core/",
  surfaces: "(?:mcp/|cli\\.js$)",
};

const ALLOWED = {
  types: [],
  parser: ["types"],
  graph: ["types", "parser"],
  analyzer: ["types", "graph"],
};

function boundaryRule(zone, allowed) {
  const rule = allowed.length > 0 ? `may import only ${allowed.join(", ")}` : "must not import other internal modules";
  const message = `${zone} ${rule} (boundaries in codebase-intelligence.json)`;
  const regexes =
    allowed.length === 0
      ? ["^\\.\\./"]
      : Object.keys(ZONE_SPECIFIERS)
          .filter((other) => other !== zone && !allowed.includes(other))
          .map((other) => `^\\.{1,2}/(?:.*/)?${ZONE_SPECIFIERS[other]}`);
  return {
    files: [`src/${zone}/**/*.ts`],
    ignores: ["src/**/*.test.ts"],
    rules: {
      "no-restricted-imports": ["error", { patterns: regexes.map((regex) => ({ regex, message })) }],
    },
  };
}

export default tseslint.config(
  eslint.configs.recommended,
  ...tseslint.configs.strictTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      // Strict type safety
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-unsafe-assignment": "error",
      "@typescript-eslint/no-unsafe-call": "error",
      "@typescript-eslint/no-unsafe-member-access": "error",
      "@typescript-eslint/no-unsafe-return": "error",
      "@typescript-eslint/no-unsafe-argument": "error",
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/await-thenable": "error",
      "@typescript-eslint/no-misused-promises": "error",

      // Code quality
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_" }],
      "@typescript-eslint/consistent-type-imports": ["error", { prefer: "type-imports" }],
      "@typescript-eslint/explicit-function-return-type": ["error", { allowExpressions: true }],
      "@typescript-eslint/no-non-null-assertion": "error",
      "@typescript-eslint/prefer-nullish-coalescing": "error",
      "@typescript-eslint/prefer-optional-chain": "error",
      "@typescript-eslint/strict-boolean-expressions": "off",
      "@typescript-eslint/restrict-template-expressions": ["error", { allowNumber: true, allowBoolean: true }],

      // Prevent common mistakes
      "no-console": "off",
      "no-constant-condition": "error",
      "no-debugger": "error",
      "no-duplicate-case": "error",
      "no-eval": "error",
      "no-implied-eval": "off",
      "@typescript-eslint/no-implied-eval": "error",
      "eqeqeq": ["error", "always"],
      "no-var": "error",
      "prefer-const": "error",
    },
  },
  // Architecture boundaries and size limits apply to source, not to tests
  ...Object.entries(ALLOWED).map(([zone, allowed]) => boundaryRule(zone, allowed)),
  {
    files: ["src/**/*.ts"],
    ignores: ["src/**/*.test.ts"],
    rules: {
      complexity: ["error", LIMITS.complexity],
      "max-lines": ["error", { max: LIMITS.maxLines, skipBlankLines: true, skipComments: true }],
    },
  },
  // MCP server uses async handlers (SDK requirement) and deprecated tool() method
  {
    files: ["src/mcp/**/*.ts"],
    rules: {
      "@typescript-eslint/require-await": "off",
      "@typescript-eslint/no-deprecated": "off",
    },
  },
  // Test files: relax unsafe rules
  {
    files: ["src/**/*.test.ts", "tests/**/*.test.ts"],
    rules: {
      "@typescript-eslint/no-unsafe-assignment": "off",
      "@typescript-eslint/no-unsafe-member-access": "off",
      "@typescript-eslint/no-unsafe-call": "off",
      "@typescript-eslint/no-unsafe-argument": "off",
    },
  },
  {
    ignores: ["dist/**", "*.config.*", "vitest.config.ts"],
  }
);
