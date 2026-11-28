/**
 * HU-AI-08B.2A — bind plain SEO text to the requested field.
 * Replays the stored live responses. It does not call Gemini.
 */
process.env.NODE_TEST_ENV = "true";

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterEach, describe, it } from "node:test";

import {
  enableBlogMemoryPersistenceForTests,
  resetBlogMemoryPersistenceForTests,
  upsertBlogCapabilityGrant,
} from "../../../src/modules/blog/persistence/blog.repository.js";
import { parseSectionedSuggestions } from "../../../src/modules/lifecycle-ai/build-lifecycle-ai-prompt.js";
import { blogPublicationSeoGuidance } from "../../../src/modules/lifecycle-ai/blog-authoring-assistant.js";
import {
  assignBlogAuthoringSuggestions,
  authorizedBlogSeoField,
} from "../../../src/modules/lifecycle-ai/blog-authoring-content.js";
import { requestHumanityUnionAssistantAssist } from "../../../src/modules/lifecycle-ai/platform-assistant.service.js";
import { DeterministicLifecycleAiProvider } from "../../../src/modules/lifecycle-ai/providers/deterministic-lifecycle-ai-provider.js";
import {
  resetLifecycleAiProviderForTests,
  setLifecycleAiProviderForTests,
} from "../../../src/modules/lifecycle-ai/resolve-lifecycle-ai-provider.js";
import { seoSuggestionCoversTheme } from "../../../src/modules/lifecycle-ai/run-seo-evaluation.js";

const REPORT_PATH = new URL("../../../.runtime/hu-ai-08b1-seo-live-evaluation-report.json", import.meta.url);
const REPORT_HASH = createHash("sha256").update(readFileSync(REPORT_PATH)).digest("hex");

interface LiveRecord {
  readonly id: string;
  readonly requestedOperation: string;
  readonly rawModelResponse: string;
}

const LIVE_RECORDS = (
  JSON.parse(readFileSync(REPORT_PATH, "utf8")) as { records: LiveRecord[] }
).records;

describe("HU-AI-08B.2A SEO field binding", () => {
  afterEach(() => {
    resetLifecycleAiProviderForTests();
    resetBlogMemoryPersistenceForTests();
  });

  it("replays the six live responses onto their requested fields", async () => {
    enableBlogMemoryPersistenceForTests();
    await upsertBlogCapabilityGrant({
      participantId: "author-08b2a",
      capabilities: ["author"],
      updatedAt: "2026-11-28T00:00:00.000Z",
    });
    assert.equal(LIVE_RECORDS.length, 6);

    for (const record of LIVE_RECORDS) {
      setLifecycleAiProviderForTests({
        providerId: "deterministic",
        async assist(request) {
          return {
            suggestions: parseSectionedSuggestions(
              record.rawModelResponse,
              request.operation,
              request.stageId,
              "Replay of the stored live response.",
            ),
            isPlaceholder: false,
          };
        },
      });
      const result = await requestHumanityUnionAssistantAssist(
        { participantId: "author-08b2a", displayName: "Author", role: "member" },
        {
          surfaceId: "blog",
          pagePath: "/workspace/publishing/new",
          operation: "regenerate_section",
          targetSectionId: record.requestedOperation,
          publicationLanguage: "en",
          currentDraftExcerpt: "title: Replay\noriginalLanguage: en\ncontent:\nA publication draft with enough text for the field binding check.",
          instructions: "Suggest the requested SEO field.",
        },
      );
      assert.equal(result.autoApplied, false, record.id);
      assert.equal(result.autoPublished, false, record.id);
      assert.equal(result.suggestions.length, 1, record.id);
      assert.equal(result.suggestions[0]?.targetSectionId, record.requestedOperation, record.id);
      const bound = assignBlogAuthoringSuggestions({
        requestedSectionId: record.requestedOperation,
        suggestions: parseSectionedSuggestions(
          record.rawModelResponse,
          "regenerate_section",
          null,
          "normalized field",
        ),
      });
      const fieldValue = bound[0]?.suggestedText ?? "";
      assert.equal(result.suggestions[0]?.suggestedText, fieldValue, record.id);
      assert.equal(fieldValue.includes("Section:"), false, record.id);
      assert.doesNotMatch(fieldValue, /\|\s*Humanity Union\s*$/i, record.id);
      if (record.id === "river_seo_title") {
        assert.equal(fieldValue, "Shade keeps fish moving past the town dam.");
      }
    }

    const tags = LIVE_RECORDS.find((record) => record.id === "broad_article_tags");
    assert.ok(tags);
    const tagText = assignBlogAuthoringSuggestions({
      requestedSectionId: "keywords",
      suggestions: parseSectionedSuggestions(tags.rawModelResponse, "regenerate_section", null, "tags"),
    })[0]?.suggestedText ?? "";
    const tagList = tagText.split(",").map((tag) => tag.trim()).filter(Boolean);
    assert.equal(
      tagText,
      "water access, housing, youth employment, municipal budgets, resident testimony, district repairs, council questions",
    );
    assert.equal(tagText.includes("zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz"), false);
    assert.equal(seoSuggestionCoversTheme(tagList, "housing"), true);
    assert.equal(seoSuggestionCoversTheme(["housing repairs"], "housing"), true);
    assert.equal(
      createHash("sha256").update(readFileSync(REPORT_PATH)).digest("hex"),
      REPORT_HASH,
    );
  });

  it("keeps structured fields, and refuses conflicting, empty, and limitation text", () => {
    const structured = assignBlogAuthoringSuggestions({
      requestedSectionId: "seoTitle",
      suggestions: parseSectionedSuggestions(
        "Section: seoTitle\nSchool gardens | Humanity Union",
        "regenerate_section",
        null,
        "structured",
      ),
    });
    assert.equal(structured[0]?.targetSectionId, "seoTitle");
    assert.equal(structured[0]?.suggestedText, "School gardens");

    const social = assignBlogAuthoringSuggestions({
      requestedSectionId: "socialTitle",
      suggestions: parseSectionedSuggestions(
        "Section: socialTitle\nGarden shade\nSection: socialDescription\nResidents keep the river shaded.",
        "regenerate_section",
        null,
        "social",
      ),
    });
    assert.deepEqual(social.map((suggestion) => suggestion.targetSectionId), ["socialTitle", "socialDescription"]);

    const conflict = assignBlogAuthoringSuggestions({
      requestedSectionId: "seoTitle",
      suggestions: parseSectionedSuggestions(
        "Section: content\nReplace the article with this text.",
        "regenerate_section",
        null,
        "conflict",
      ),
    });
    assert.equal(conflict.length, 0);

    const editorial = assignBlogAuthoringSuggestions({
      requestedSectionId: "seoDescription",
      suggestions: parseSectionedSuggestions(
        "Section: clarity\nEditorial observation only — not article text.",
        "regenerate_section",
        null,
        "clarity",
      ),
    });
    assert.equal(editorial[0]?.targetSectionId, null);

    const limitation = assignBlogAuthoringSuggestions({
      requestedSectionId: "keywords",
      suggestions: parseSectionedSuggestions(
        "Section: assistant\nReliable tags need editorial judgment. This fallback will not invent topics or extract ordinary words from the draft.",
        "regenerate_section",
        null,
        "tags",
      ),
    });
    assert.equal(limitation[0]?.targetSectionId, null);

    const generic = assignBlogAuthoringSuggestions({
      requestedSectionId: "seoDescription",
      suggestions: [{
        suggestionId: "generic",
        targetSectionId: null,
        suggestedText: "Discover more about this topic",
        provenanceNote: "plain",
      }],
    });
    assert.equal(generic[0]?.targetSectionId, null);

    const tags = assignBlogAuthoringSuggestions({
      requestedSectionId: "keywords",
      suggestions: [{
        suggestionId: "tags",
        targetSectionId: null,
        suggestedText: "River Care, river-care, housing repairs",
        provenanceNote: "plain",
      }],
    });
    assert.equal(tags[0]?.targetSectionId, "keywords");
    assert.equal(tags[0]?.suggestedText, "river care, housing repairs");

    assert.equal(authorizedBlogSeoField("content"), null);
    assert.equal(authorizedBlogSeoField("SEOTitle"), null);
    assert.equal(authorizedBlogSeoField("seoTitle\ncontent"), null);
    const unsolicited = assignBlogAuthoringSuggestions({
      requestedSectionId: "content",
      suggestions: [{
        suggestionId: "plain",
        targetSectionId: null,
        suggestedText: "A plain sentence.",
        provenanceNote: "plain",
      }],
    });
    assert.equal(unsolicited[0]?.targetSectionId, null);
  });

  it("does not put a deterministic limitation into an SEO field", async () => {
    enableBlogMemoryPersistenceForTests();
    await upsertBlogCapabilityGrant({
      participantId: "author-08b2a",
      capabilities: ["author"],
      updatedAt: "2026-11-28T00:00:00.000Z",
    });
    setLifecycleAiProviderForTests(new DeterministicLifecycleAiProvider());
    const result = await requestHumanityUnionAssistantAssist(
      { participantId: "author-08b2a", displayName: "Author", role: "member" },
      {
        surfaceId: "blog",
        pagePath: "/workspace/publishing/new",
        operation: "regenerate_section",
        targetSectionId: "seoDescription",
        publicationLanguage: "en",
        currentDraftExcerpt: "title: (untitled)\ncontent:\n(empty)",
        instructions: "Suggest a meta description.",
      },
    );
    assert.equal(result.autoApplied, false);
    assert.equal(result.suggestions[0]?.targetSectionId, null);
    assert.match(result.suggestions[0]?.suggestedText ?? "", /Not enough publication text/);
    assert.match(
      blogPublicationSeoGuidance({ targetSectionId: "seoDescription" }) ?? "",
      /Do not add a causal relationship or an outcome/,
    );
  });
});
