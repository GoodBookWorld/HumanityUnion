/**
 * Lifecycle suggestion binding. No database, no Gemini, no network.
 */
delete process.env.MONGODB_URI;
delete process.env.MONGODB_DATABASE;
delete process.env.MONGODB_TEST_DATABASE;
delete process.env.GEMINI_API_KEY;
delete process.env.LIFECYCLE_AI_ESCALATION;
process.env.LIFECYCLE_AI_PROVIDER = "deterministic";
process.env.TRANSLATION_PROVIDER = "deterministic";
process.env.NODE_TEST_ENV = "true";

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";

import type { InitiativeLifecycleStageId } from "@hu/types";

import {
  assertLifecycleAuthoringTarget,
  assignLifecycleAuthoringSuggestions,
  buildLifecycleAiPrompt,
  knownLifecycleSectionIds,
  knownLifecycleSectionPromptLines,
  parseSectionedSuggestions,
} from "../../../src/modules/lifecycle-ai/build-lifecycle-ai-prompt.js";
import { LifecycleAiError } from "../../../src/modules/lifecycle-ai/lifecycle-ai.errors.js";

const STAGES: readonly InitiativeLifecycleStageId[] = [
  "analysis",
  "proposal",
  "petition",
  "decision_session",
  "collective_decision",
  "commitment",
  "tracking",
  "official_response",
  "public_impact",
  "archive",
];

describe("lifecycle authoring suggestion binding", () => {
  it("keeps the existing known-section prompt lines", () => {
    const lines = knownLifecycleSectionPromptLines();
    assert.match(lines.join("\n"), /Known Collaborative Analysis section ids: title, summary/);
    assert.equal(lines.length, STAGES.length);
    for (const stageId of STAGES) {
      const ids = knownLifecycleSectionIds(stageId);
      assert.ok(ids.size > 0, stageId);
      for (const id of ids) {
        assert.match(lines.join("\n"), new RegExp(`\\b${id}\\b`));
      }
    }
  });

  it("binds a single-section improvement to the validated target and rejects conflicts", () => {
    const bound = assignLifecycleAuthoringSuggestions({
      stageId: "analysis",
      operation: "improve_wording",
      requestedSectionId: "summary",
      suggestions: parseSectionedSuggestions(
        "Section: assistant\nClearer civic wording.",
        "improve_wording",
        "analysis",
        "test",
      ),
    });
    assert.equal(bound[0]?.targetSectionId, "summary");
    assert.match(bound[0]?.suggestedText ?? "", /Clearer civic wording/);

    const conflict = assignLifecycleAuthoringSuggestions({
      stageId: "analysis",
      operation: "regenerate_section",
      requestedSectionId: "summary",
      suggestions: parseSectionedSuggestions(
        "Section: risks\nDifferent section.",
        "regenerate_section",
        "analysis",
        "test",
      ),
    });
    assert.equal(conflict[0]?.targetSectionId, null);

    const untargeted = assignLifecycleAuthoringSuggestions({
      stageId: "analysis",
      operation: "improve_wording",
      requestedSectionId: undefined,
      suggestions: parseSectionedSuggestions(
        "Section: summary\nDo not invent a target.",
        "improve_wording",
        "analysis",
        "test",
      ),
    });
    assert.equal(untargeted[0]?.targetSectionId, null);
  });

  it("keeps explain and editorial notes unscoped across stages", () => {
    for (const stageId of STAGES) {
      const explained = assignLifecycleAuthoringSuggestions({
        stageId,
        operation: "explain",
        requestedSectionId: "summary",
        suggestions: parseSectionedSuggestions(
          "Section: assistant\nAI never publishes or edits your stored draft automatically.",
          "explain",
          stageId,
          "test",
        ),
      });
      assert.equal(explained[0]?.targetSectionId, null, stageId);

      const refusal = assignLifecycleAuthoringSuggestions({
        stageId,
        operation: "improve_wording",
        requestedSectionId: [...knownLifecycleSectionIds(stageId)][0],
        suggestions: [
          {
            targetSectionId: null,
            suggestedText: "I cannot invent evidence for this section.",
          },
        ],
      });
      assert.equal(refusal[0]?.targetSectionId, null, stageId);
    }
  });

  it("keeps known generate_draft sections and drops unknown ids and the summary default", () => {
    const draft = assignLifecycleAuthoringSuggestions({
      stageId: "petition",
      operation: "generate_draft",
      requestedSectionId: undefined,
      suggestions: parseSectionedSuggestions(
        ["Section: title", "Petition title", "Section: inventedField", "Do not insert this."].join("\n"),
        "generate_draft",
        "petition",
        "test",
      ),
    });
    assert.equal(draft.find((item) => item.suggestedText === "Petition title")?.targetSectionId, "title");
    assert.equal(draft.find((item) => /Do not insert/.test(item.suggestedText))?.targetSectionId, null);

    const unsectioned = parseSectionedSuggestions("A whole draft without markers.", "generate_draft", "analysis", "test");
    assert.equal(unsectioned[0]?.targetSectionId, null);
  });

  it("requests replacement-only wording and keeps mixed commentary dismiss-only", () => {
    const prompt = buildLifecycleAiPrompt({
      initiativeId: "initiative-1795887818383",
      stageId: "analysis",
      stageLabel: "Collaborative Analysis",
      operation: "improve_wording",
      participantDisplayName: "Local Test Author",
      initiativeTitle: "Shaded fish bypass at the town dam",
      presentationMode: "author_workspace",
      availableSourceLabels: [],
      currentDraftExcerpt: "Stored summary.",
      targetSectionId: "summary",
      sourceContextSummary: "No Discussion activity has been collected yet.",
      surfaceId: "analysis",
      featureLabel: "Collaborative Analysis",
    });
    assert.match(prompt.systemPrompt, /Return only the replacement text for the requested section/);
    assert.doesNotMatch(prompt.systemPrompt, /Note what improved and why/);

    const storedLiveResponse = [
      "Section: assistant",
      "The draft excerpt is clear and accurate according to the current platform state, as no discussion activity has been collected yet for \"Shaded fish bypass at the town dam.\"",
      "",
      "To maintain a neutral, professional, and civic-minded tone, the technical placeholder `{lifecycleStage:discussion}` should be replaced with plain language.",
      "",
      "**Improved wording:**",
      "",
      "No discussion activity has been collected for \"Shaded fish bypass at the town dam\" yet. This summary will update automatically once participants begin commenting.",
      "",
      "**Why this improved:**",
      "- Replaced the internal platform tag (`{lifecycleStage:discussion}`) with clear, reader-friendly text (\"discussion activity\").",
      "- Preserved the exact factual meaning and transparency regarding the current state of the Initiative.",
    ].join("\n");
    const replay = assignLifecycleAuthoringSuggestions({
      stageId: "analysis",
      operation: "improve_wording",
      requestedSectionId: "summary",
      suggestions: parseSectionedSuggestions(storedLiveResponse, "improve_wording", "analysis", "live-replay"),
    });
    assert.equal(replay.length, 1);
    assert.equal(replay[0]?.targetSectionId, null);
    assert.match(replay[0]?.suggestedText ?? "", /Why this improved/);

    const reportPath = resolve(
      dirname(fileURLToPath(import.meta.url)),
      "../../../.runtime/hu-ai-08b33a-lifecycle-live-evaluation-report.json",
    );
    if (existsSync(reportPath)) {
      const report = JSON.parse(readFileSync(reportPath, "utf8")) as { rawProviderResponse?: string };
      const stored = assignLifecycleAuthoringSuggestions({
        stageId: "analysis",
        operation: "improve_wording",
        requestedSectionId: "summary",
        suggestions: parseSectionedSuggestions(
          report.rawProviderResponse ?? "",
          "improve_wording",
          "analysis",
          "stored-report",
        ),
      });
      assert.equal(stored.length, 1);
      assert.equal(stored[0]?.targetSectionId, null);
      assert.match(stored[0]?.suggestedText ?? "", /editorial|Why this improved|Improved wording/i);
    }

    const separated = assignLifecycleAuthoringSuggestions({
      stageId: "analysis",
      operation: "improve_wording",
      requestedSectionId: "summary",
      suggestions: parseSectionedSuggestions(
        [
          "Section: summary",
          "No discussion activity has been collected for the initiative yet.",
          "Section: assistant",
          "Why this improved: the placeholder was removed.",
        ].join("\n"),
        "improve_wording",
        "analysis",
        "separated",
      ),
    });
    assert.equal(separated.find((item) => item.targetSectionId === "summary")?.suggestedText, "No discussion activity has been collected for the initiative yet.");
    assert.equal(separated.find((item) => /Why this improved/.test(item.suggestedText))?.targetSectionId, null);

    const mixedSection = assignLifecycleAuthoringSuggestions({
      stageId: "analysis",
      operation: "regenerate_section",
      requestedSectionId: "summary",
      suggestions: parseSectionedSuggestions(
        "Section: summary\nImproved wording:\nReplacement sentence.\n\nWhy this improved: commentary.",
        "regenerate_section",
        "analysis",
        "mixed",
      ),
    });
    assert.equal(mixedSection[0]?.targetSectionId, null);
  });

  it("rejects unknown and unauthorized section identifiers before use", () => {
    assert.throws(
      () =>
        assertLifecycleAuthoringTarget({
          stageId: "analysis",
          operation: "improve_wording",
          requestedSectionId: "votingOutcomeSummary",
        }),
      (error: unknown) => error instanceof LifecycleAiError && error.code === "bad_request",
    );
    assert.doesNotThrow(() =>
      assertLifecycleAuthoringTarget({
        stageId: "analysis",
        operation: "explain",
        requestedSectionId: "not-a-section",
      }),
    );
    for (const stageId of STAGES) {
      const [sectionId] = knownLifecycleSectionIds(stageId);
      assert.ok(sectionId);
      assert.doesNotThrow(() =>
        assertLifecycleAuthoringTarget({
          stageId,
          operation: "regenerate_section",
          requestedSectionId: sectionId,
        }),
      );
    }
  });
});
