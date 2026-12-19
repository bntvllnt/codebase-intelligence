import { describe, expect, it } from "vitest";
import { ALL_RULES } from "../rules/registry.js";
import { explainRule, formatRuleExplanationText } from "./index.js";

describe("explainRule", () => {
  it.each(ALL_RULES.map((rule) => [rule.id, rule] as const))("explains %s from the rule registry", (id, rule) => {
    const explanation = explainRule(id);

    expect(explanation).toEqual({
      ruleId: id,
      found: true,
      description: rule.meta.description,
      category: rule.meta.category,
      defaultSeverity: rule.defaultSeverity,
      fixable: rule.meta.fixable,
      examples: ["codebase-intelligence check . --json", "codebase-intelligence check . --fail-on warn --json"],
      docs: ["docs/cli-reference.md", "schema.json"],
    });
    expect(explanation.description.length).toBeGreaterThan(10);

    expect(formatRuleExplanationText(explanation).split("\n")).toEqual([
      id,
      `description=${rule.meta.description}`,
      `category=${rule.meta.category}`,
      `defaultSeverity=${rule.defaultSeverity}`,
      `fixable=${String(rule.meta.fixable)}`,
      "example=codebase-intelligence check . --json",
    ]);
  });

  it("returns a pointer to the docs for an unknown rule", () => {
    const explanation = explainRule("no-such-rule");

    expect(explanation).toEqual({
      ruleId: "no-such-rule",
      found: false,
      description: "Unknown rule.",
      examples: ["codebase-intelligence check . --json"],
      docs: ["docs/cli-reference.md"],
    });
    expect(formatRuleExplanationText(explanation)).toBe("Unknown rule: no-such-rule");
  });

  it("falls back to unknown placeholders when optional metadata is absent", () => {
    const text = formatRuleExplanationText({ ruleId: "x", found: true, description: "d", examples: ["e"], docs: [] });

    expect(text.split("\n")).toEqual(expect.arrayContaining(["x", "description=d", "category=unknown", "defaultSeverity=unknown", "example=e"]));
  });
});
