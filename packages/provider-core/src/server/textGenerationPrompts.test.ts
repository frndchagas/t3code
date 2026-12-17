import { describe, expect, it } from "vite-plus/test";

import { buildPrContentPrompt, buildPromptSuggestionPrompt } from "./textGenerationPrompts.ts";
import { normalizeCliError } from "./textGenerationUtils.ts";

describe("normalizeCliError", () => {
  it("does not expose CLI failure details in the public error message", () => {
    const result = normalizeCliError(
      "codex",
      "generateCommitMessage",
      new Error("request failed with access_token=secret-token"),
      "Failed to generate a commit message",
    );

    expect(result.detail).toBe("Failed to generate a commit message");
    expect(result.message).not.toContain("secret-token");
  });
});

describe("buildPrContentPrompt", () => {
  const change = {
    baseBranch: "main",
    headBranch: "feature/subtract",
    commitSummary: "Add subtract helper",
    diffSummary: "math.ts | 4 ++++",
    diffPatch: "+export function subtract(a: number, b: number) {",
  };
  const requiredHeadings =
    "body must be markdown and include headings '## Summary' and '## Testing'";

  it("lets custom instructions replace the default body format", () => {
    const { prompt } = buildPrContentPrompt({
      ...change,
      policy: {
        kind: "custom",
        inferRepositoryConventions: false,
        changeRequestInstructions:
          "Always leave the PR/MR description completely empty. Do not include headings, summaries, testing notes, or attribution.",
      },
    });
    expect(prompt).toContain("Always leave the PR/MR description completely empty.");
    expect(prompt).not.toContain(requiredHeadings);
  });
});

describe("buildPromptSuggestionPrompt", () => {
  it("never offers to publish or send what the developer only approved", () => {
    const { prompt } = buildPromptSuggestionPrompt({
      conversation:
        "USER: Draft the reply to Lucas.\n\nAGENT: Here is the draft. Do you approve it?",
    });

    expect(prompt).toContain("Never suggest publishing, posting, or sending anything");
    expect(prompt).toContain("the developer asked in this thread to send that same content");
    expect(prompt).toContain(
      "approving a draft, its wording, or a change is not permission to publish it",
    );
    expect(prompt).toContain("keep something reserved or unsent");
    // Other irreversible actions still follow what the developer already asked for.
    expect(prompt).toContain("Do not propose other irreversible actions");
    expect(prompt).not.toContain("Merges and deploys are different");
  });

  it("moves merges and deploys forward only in a project set to ship quickly", () => {
    const { prompt } = buildPromptSuggestionPrompt({
      conversation: "USER: Fix the login.\n\nAGENT: Fixed. Merge the PR?",
      shipProject: "Forte Core",
    });

    expect(prompt).toContain("in this project (Forte Core)");
    expect(prompt).toContain("letting the agent merge and follow through to production");
    expect(prompt).toContain("Do not propose deleting data or force pushes");
    expect(prompt).not.toContain("Do not propose other irreversible actions");
  });
});
