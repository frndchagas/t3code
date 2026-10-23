import { describe, expect, it } from "vite-plus/test";

import { sanitizePromptSuggestion, sanitizeThreadTitle } from "./textGenerationUtils.ts";

describe("sanitizeThreadTitle", () => {
  it.each([{ raw: '"Fix login redirect"', expected: "Fix login redirect" }])(
    "unwraps only a quote pair around the whole title: $raw",
    ({ raw, expected }) => {
      expect(sanitizeThreadTitle(raw)).toBe(expected);
    },
  );

  it("does not split a flag at the truncation point", () => {
    const prefix = "a".repeat(115);
    expect(sanitizeThreadTitle(`${prefix}🇺🇸 and more words`)).toBe(`${prefix}...`);
  });
});

describe("sanitizePromptSuggestion", () => {
  it("unwraps a reply the model put in quotes", () => {
    expect(sanitizePromptSuggestion(' "run the checkout tests" ')).toBe("run the checkout tests");
    expect(sanitizePromptSuggestion("\u201cfaz o commit\u201d")).toBe("faz o commit");
  });

  it("keeps quotes that belong to the message", () => {
    expect(sanitizePromptSuggestion('rename the flag to "beta"')).toBe('rename the flag to "beta"');
    expect(sanitizePromptSuggestion('"a" and "b" both')).toBe('"a" and "b" both');
  });

  it("treats an empty or overlong reply as no suggestion", () => {
    expect(sanitizePromptSuggestion("  ")).toBeNull();
    expect(sanitizePromptSuggestion('""')).toBeNull();
    expect(sanitizePromptSuggestion("x".repeat(1_001))).toBeNull();
  });
});
