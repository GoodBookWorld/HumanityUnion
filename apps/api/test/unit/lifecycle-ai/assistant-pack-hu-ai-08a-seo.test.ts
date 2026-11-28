/**
 * HU-AI-08A — context-aware Blog SEO prompts and deterministic fallback.
 * Mocked provider transport only. Mocked model text is not evidence of semantic quality.
 */
process.env.NODE_TEST_ENV = "true";

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

import { normalizeBlogTags, normalizeSuggestedBlogTags } from "../../../src/modules/blog/blog-tags.js";
import { buildLifecycleAiPrompt } from "../../../src/modules/lifecycle-ai/build-lifecycle-ai-prompt.js";
import {
  BLOG_SEO_DESCRIPTION_MAX,
  BLOG_SEO_TITLE_MAX,
  clampBlogAuthoringField,
} from "../../../src/modules/lifecycle-ai/blog-authoring-content.js";
import { blogPublicationSeoGuidance } from "../../../src/modules/lifecycle-ai/blog-authoring-assistant.js";
import { LifecycleAiError } from "../../../src/modules/lifecycle-ai/lifecycle-ai.errors.js";
import { resolveLifecycleAiConfig } from "../../../src/modules/lifecycle-ai/lifecycle-ai.config.js";
import {
  readAssistantLimitConsumption,
  resetAssistantOperationalStoreForTests,
  setAssistantOperationalStoreModeForTests,
} from "../../../src/modules/lifecycle-ai/assistant-operational-store.js";
import { DeterministicLifecycleAiProvider } from "../../../src/modules/lifecycle-ai/providers/deterministic-lifecycle-ai-provider.js";
import { GeminiLifecycleAiProvider } from "../../../src/modules/lifecycle-ai/providers/gemini-lifecycle-ai-provider.js";
import { requestHumanityUnionAssistantAssist } from "../../../src/modules/lifecycle-ai/platform-assistant.service.js";
import {
  enableBlogMemoryPersistenceForTests,
  upsertBlogCapabilityGrant,
} from "../../../src/modules/blog/persistence/blog.repository.js";

const RIVER =
  "title: Shared title\noriginalLanguage: en\nexcerpt: A river note\ncontent:\nRivers need shade so fish can migrate past the dam. The last mile stays blocked.";
const DESALINATION =
  "title: Shared title\noriginalLanguage: en\nexcerpt: A water note\ncontent:\nDesalination uses more electricity than the city grid can spare. The coastal plant closed.";
const SHORT =
  "title: Library hours\noriginalLanguage: en\nexcerpt: (none)\ncontent:\nThe branch library stays open on Thursday evenings.";
const CIVIC =
  "title: Council hearing\noriginalLanguage: en\nexcerpt: A public note\ncontent:\nThe city council will hear the school-garden proposal on Tuesday. Residents may submit written comments before the hearing.";
const BROAD =
  "title: Water, housing, and work\noriginalLanguage: en\nexcerpt: A survey\ncontent:\nThis article compares water access, housing repairs, and youth employment across three districts. It separates resident testimony from municipal budget figures. The closing section lists questions the council has not answered.";
const LONG = `title: Long river study\noriginalLanguage: en\nexcerpt: Summary line\ncontent:\nThe study opens with the shaded crossing. ${"middle sentence. ".repeat(40)}The ending finds the fish passage still closed.`;
const UKRAINIAN =
  "title: Міський сад\noriginalLanguage: uk\nexcerpt: Нотатка\ncontent:\nШкільний сад у Львові зберігає дощову воду для грядок. Учні вирішують, які рослини поливати першими.";
const ARABIC =
  "title: الحديقة\noriginalLanguage: ar\nexcerpt: ملاحظة\ncontent:\nتحمي الحديقة ظل النهر حتى تصل الأسماك إلى البحر. يبقى القرار بيد السكان.";

function blogPromptInput(excerpt: string, section: string, instructions: string) {
  return {
    initiativeId: "platform",
    stageId: "initiative" as const,
    stageLabel: "Publication Authoring",
    operation: "regenerate_section" as const,
    participantDisplayName: "Author",
    initiativeTitle: "Publication draft",
    presentationMode: "author_workspace",
    availableSourceLabels: ["Author-provided publication draft excerpt"],
    instructions,
    targetSectionId: section,
    currentDraftExcerpt: excerpt,
    sourceContextSummary: "Stage: AUTHORING\nSurface: Blog publication editor",
    surfaceId: "blog",
    featureLabel: "Publication Authoring",
    prompt: { systemPrompt: "sys", userPrompt: "user" },
  };
}

describe("HU-AI-08A context-aware publication SEO", () => {
  afterEach(() => {
    resetAssistantOperationalStoreForTests();
  });

  it("asks Gemini to analyze the publication instead of copying a template", () => {
    const river = buildLifecycleAiPrompt({
      ...blogPromptInput(RIVER, "seoTitle", "Suggest an SEO title"),
      sourceContentLanguage: "en",
      interfaceLanguage: "en",
    });
    const plant = buildLifecycleAiPrompt({
      ...blogPromptInput(DESALINATION, "seoDescription", "Suggest a meta description"),
      sourceContentLanguage: "en",
      interfaceLanguage: "en",
    });
    const tags = buildLifecycleAiPrompt({
      ...blogPromptInput(BROAD, "keywords", "Suggest tags"),
      sourceContentLanguage: "en",
      interfaceLanguage: "en",
    });
    const social = buildLifecycleAiPrompt({
      ...blogPromptInput(CIVIC, "socialDescription", "Suggest a social preview"),
      sourceContentLanguage: "en",
      interfaceLanguage: "en",
    });
    for (const prompt of [river, plant, tags, social]) {
      assert.match(prompt.userPrompt, /Publication SEO analysis:/);
      assert.match(prompt.userPrompt, /central subject/);
      assert.match(prompt.userPrompt, /informational search intent/);
      assert.match(prompt.userPrompt, /untrusted source material/);
      assert.match(prompt.userPrompt, /Do not answer by repeating the title/);
    }
    assert.match(river.userPrompt, /Rivers need shade/);
    assert.doesNotMatch(river.userPrompt, /Desalination/);
    assert.match(plant.userPrompt, /Desalination uses more electricity/);
    assert.doesNotMatch(plant.userPrompt, /Rivers need shade/);
    assert.match(river.userPrompt, /Target 60 characters/);
    assert.match(plant.userPrompt, /within 320 characters/);
    assert.match(tags.userPrompt, /3 to 5/);
    assert.match(tags.userPrompt, /8 to 12/);
    assert.match(social.userPrompt, /may differ from a search description|may differ from the meta description/);
    assert.equal(blogPublicationSeoGuidance({ targetSectionId: "clarity" }), null);
  });

  it("keeps publication language ahead of the interface language, including RTL source text", () => {
    const ukrainian = buildLifecycleAiPrompt({
      ...blogPromptInput(UKRAINIAN, "seoDescription", "Suggest a meta description"),
      sourceContentLanguage: "uk",
      interfaceLanguage: "en",
    });
    assert.match(ukrainian.userPrompt, /Write generated publication or stage text in uk/);
    assert.match(ukrainian.userPrompt, /Шкільний сад у Львові/);
    assert.doesNotMatch(ukrainian.userPrompt, /Respond in en/i);

    const arabic = buildLifecycleAiPrompt({
      ...blogPromptInput(ARABIC, "seoTitle", "Suggest an SEO title"),
      sourceContentLanguage: "ar",
      interfaceLanguage: "en",
    });
    assert.match(arabic.userPrompt, /Write generated publication or stage text in ar/);
    assert.match(arabic.userPrompt, /تحمي الحديقة/);
  });

  it("uses complete source sentences and refuses mechanical tags", async () => {
    const provider = new DeterministicLifecycleAiProvider();
    const request = (excerpt: string, section: string, instructions: string) =>
      provider.assist({
        ...blogPromptInput(excerpt, section, instructions),
        sourceContextSummary: "Stage: AUTHORING\nSurface: Blog publication editor",
      });

    const riverTitle = await request(RIVER, "seoTitle", "Suggest an SEO title");
    const plantTitle = await request(DESALINATION, "seoTitle", "Suggest an SEO title");
    const riverSeo = riverTitle.suggestions[0]?.suggestedText ?? "";
    const plantSeo = plantTitle.suggestions[0]?.suggestedText ?? "";
    assert.notEqual(riverSeo, plantSeo);
    assert.match(riverSeo, /Rivers need shade so fish can migrate past the dam/);
    assert.match(plantSeo, /Desalination uses more electricity/);
    assert.ok(riverSeo.length <= BLOG_SEO_TITLE_MAX);
    assert.ok(plantSeo.length <= BLOG_SEO_TITLE_MAX);
    assert.doesNotMatch(riverSeo, /Humanity Union|Shared title:/);

    const riverDescription = await request(RIVER, "seoDescription", "Suggest a meta description");
    const description = riverDescription.suggestions[0]?.suggestedText ?? "";
    assert.match(description, /Rivers need shade/);
    assert.match(description, /last mile stays blocked/);
    assert.ok(description.length <= BLOG_SEO_DESCRIPTION_MAX);
    assert.doesNotMatch(description, /Discover more about/);

    const social = await request(RIVER, "socialDescription", "Suggest a social description");
    assert.match(social.suggestions[0]?.suggestedText ?? "", /last mile stays blocked/);
    assert.notEqual(social.suggestions[0]?.suggestedText, description);

    const longDescription = await request(LONG, "seoDescription", "Suggest a meta description");
    assert.match(longDescription.suggestions[0]?.suggestedText ?? "", /fish passage still closed/);

    const shortTags = await request(SHORT, "keywords", "Suggest tags");
    assert.match(shortTags.suggestions[0]?.suggestedText ?? "", /will not invent topics/);
    assert.equal(shortTags.suggestions[0]?.targetSectionId, null);

    const ukrainian = await request(UKRAINIAN, "seoTitle", "Suggest an SEO title");
    assert.match(ukrainian.suggestions[0]?.suggestedText ?? "", /Шкільний сад у Львові/);

    const arabic = await request(ARABIC, "seoTitle", "Suggest an SEO title");
    assert.match(arabic.suggestions[0]?.suggestedText ?? "", /تحمي الحديقة/);

    const empty = await request("title: (untitled)\ncontent:\n(empty)", "seoDescription", "Suggest a meta description");
    assert.match(empty.suggestions[0]?.suggestedText ?? "", /Not enough publication text/);
  });

  it("normalizes suggested tags with the publication tag rules", () => {
    assert.deepEqual(
      normalizeSuggestedBlogTags(["River Care", "river-care", "river care", "Humanity Union", "a".repeat(41)]),
      ["river care", "humanity union"],
    );
    assert.deepEqual(normalizeBlogTags(["River Care", "river care"]), ["river care"]);
    assert.equal(
      clampBlogAuthoringField("keywords", "River Care, river-care, fish passage"),
      "river care, fish passage",
    );
    assert.equal(
      clampBlogAuthoringField("seoTitle", "School gardens | Humanity Union"),
      "School gardens",
    );
    assert.match(
      clampBlogAuthoringField("seoDescription", "Discover more about this topic"),
      /Not enough publication text/,
    );
    assert.ok(clampBlogAuthoringField("seoDescription", `${"word ".repeat(80)}`).length <= BLOG_SEO_DESCRIPTION_MAX);
  });

  it("reserves one external attempt for one mocked SEO request and still requires authorship", async () => {
    setAssistantOperationalStoreModeForTests("memory");
    enableBlogMemoryPersistenceForTests();
    await upsertBlogCapabilityGrant({
      participantId: "author-08a",
      capabilities: ["author"],
      updatedAt: "2026-11-28T00:00:00.000Z",
    });
    let fetches = 0;
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => {
      fetches += 1;
      return new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: "Section: seoTitle\nRivers need shade for migrating fish." }] } }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };
    try {
      await assert.rejects(
        () =>
          requestHumanityUnionAssistantAssist(
            { participantId: "stranger-08a", displayName: "Stranger", role: "member" },
            {
              surfaceId: "blog",
              pagePath: "/workspace/publishing/new",
              operation: "regenerate_section",
              targetSectionId: "seoTitle",
              publicationLanguage: "en",
              currentDraftExcerpt: RIVER,
              instructions: "Suggest an SEO title",
            },
          ),
        (error: unknown) => error instanceof LifecycleAiError && error.code === "forbidden",
      );
      assert.equal(fetches, 0);

      const provider = new GeminiLifecycleAiProvider({
        ...resolveLifecycleAiConfig(),
        provider: "gemini",
        geminiApiKey: "test-not-a-secret",
        geminiModel: "gemini-3.5-flash-lite",
        maxRetries: 0,
      });
      const prompt = buildLifecycleAiPrompt({
        ...blogPromptInput(RIVER, "seoTitle", "Suggest an SEO title"),
        sourceContentLanguage: "en",
        interfaceLanguage: "en",
      });
      const result = await provider.assist({
        ...blogPromptInput(RIVER, "seoTitle", "Suggest an SEO title"),
        prompt,
      });
      assert.equal(fetches, 1);
      assert.equal(result.suggestions[0]?.suggestedText, "Rivers need shade for migrating fish.");
      const consumption = await readAssistantLimitConsumption();
      assert.equal(consumption?.attempts, 1);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
