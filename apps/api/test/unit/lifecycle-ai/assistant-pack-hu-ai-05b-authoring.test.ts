/**
 * HU-AI-05B — content-aware Blog and Lifecycle authoring.
 * Mocked provider transport only. No live Gemini call and no API key read.
 */
process.env.NODE_TEST_ENV = "true";

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

import type { LifecycleAiProvider } from "../../../src/modules/lifecycle-ai/lifecycle-ai-provider.js";
import { buildLifecycleAiPrompt } from "../../../src/modules/lifecycle-ai/build-lifecycle-ai-prompt.js";
import { selectBoundedDraftExcerpt } from "../../../src/modules/lifecycle-ai/bound-draft-excerpt.js";
import {
  BLOG_SEO_DESCRIPTION_MAX,
  BLOG_SEO_TITLE_MAX,
} from "../../../src/modules/lifecycle-ai/blog-authoring-content.js";
import { LifecycleAiError } from "../../../src/modules/lifecycle-ai/lifecycle-ai.errors.js";
import { resolveLifecycleAiConfig } from "../../../src/modules/lifecycle-ai/lifecycle-ai.config.js";
import {
  resetLifecycleAiProviderForTests,
  resolveLifecycleAiProvider,
  setLifecycleAiProviderForTests,
} from "../../../src/modules/lifecycle-ai/resolve-lifecycle-ai-provider.js";
import { requestHumanityUnionAssistantAssist } from "../../../src/modules/lifecycle-ai/platform-assistant.service.js";
import { DeterministicLifecycleAiProvider } from "../../../src/modules/lifecycle-ai/providers/deterministic-lifecycle-ai-provider.js";
import { buildGeminiGenerateContentBody, GeminiLifecycleAiProvider } from "../../../src/modules/lifecycle-ai/providers/gemini-lifecycle-ai-provider.js";
import {
  resetIntelligencePolicyCacheForTests,
  setIntelligencePolicyUnavailableForTests,
} from "../../../src/modules/lifecycle-ai/intelligence-policy.js";
import {
  enableBlogMemoryPersistenceForTests,
  upsertBlogCapabilityGrant,
} from "../../../src/modules/blog/persistence/blog.repository.js";
import { routeAssistantRequest } from "../../../src/modules/lifecycle-ai/assistant-request-router.js";

const RIVER =
  "title: Shared title\noriginalLanguage: en\nexcerpt: A river note\ncontent:\nRivers need shade so fish can migrate past the dam. The last mile stays blocked.";
const DESALINATION =
  "title: Shared title\noriginalLanguage: en\nexcerpt: A water note\ncontent:\nDesalination uses more electricity than the city grid can spare. The coastal plant closed.";

function blogRequest(excerpt: string, section: string) {
  return {
    initiativeId: "platform",
    stageId: "initiative" as const,
    stageLabel: "Publication Authoring",
    operation: "regenerate_section" as const,
    participantDisplayName: "Author",
    initiativeTitle: "Shared title",
    presentationMode: "author_workspace",
    availableSourceLabels: ["Author-provided publication draft excerpt"],
    instructions: "Suggest an SEO title and meta description",
    targetSectionId: section,
    currentDraftExcerpt: excerpt,
    sourceContextSummary: "Stage: AUTHORING\nSurface: Blog publication editor",
    surfaceId: "blog",
    featureLabel: "Publication Authoring",
    prompt: { systemPrompt: "sys", userPrompt: "user" },
  };
}

describe("HU-AI-05B publication and SEO authoring", () => {
  afterEach(() => {
    resetLifecycleAiProviderForTests();
    resetIntelligencePolicyCacheForTests();
    delete process.env.LIFECYCLE_AI_PROVIDER;
    delete process.env.LIFECYCLE_AI_GEMINI_MODEL;
  });

  it("includes Intelligence Policy 1.0.0 in Blog and Lifecycle generative prompts only", () => {
    const blog = buildLifecycleAiPrompt({
      ...blogRequest(RIVER, "seoTitle"),
      sourceContentLanguage: "uk",
      interfaceLanguage: "en",
      preferredResponseLanguage: "en",
      platformKnowledgePrompt: "Platform knowledge.",
    });
    const lifecycle = buildLifecycleAiPrompt({
      initiativeId: "initiative-1",
      stageId: "analysis",
      stageLabel: "Collaborative Analysis",
      operation: "generate_draft",
      participantDisplayName: "Author",
      initiativeTitle: "River care",
      presentationMode: "author_workspace",
      availableSourceLabels: [],
      sourceContextSummary: "Stage sources",
      sourceContentLanguage: "uk",
      interfaceLanguage: "en",
      platformKnowledgePrompt: "Platform knowledge.",
      prompt: { systemPrompt: "", userPrompt: "" },
    });
    const answer = buildLifecycleAiPrompt({
      initiativeId: "platform",
      stageId: null,
      stageLabel: "Workspace",
      operation: "answer_question",
      participantDisplayName: "Reader",
      initiativeTitle: "Humanity Union",
      presentationMode: "public",
      availableSourceLabels: [],
      sourceContextSummary: "Public",
      instructions: "What is Humanity Union?",
      interfaceLanguage: "en",
      preferredResponseLanguage: "uk",
      sourceContentLanguage: "en",
      platformKnowledgePrompt: "Platform knowledge.",
      prompt: { systemPrompt: "", userPrompt: "" },
    });

    for (const prompt of [blog, lifecycle]) {
      assert.match(prompt.systemPrompt, /Policy version: 1\.0\.0/);
      assert.match(prompt.systemPrompt, /Be humane without being permissive toward harm/);
      assert.match(prompt.userPrompt, /Write generated publication or stage text in uk/);
      assert.match(prompt.userPrompt, /Publication language takes precedence over the interface language/);
      assert.doesNotMatch(prompt.userPrompt, /Respond in en/i);
      assert.doesNotMatch(prompt.systemPrompt, /responseSchema|supplementary assistance contract 1\.1\.0/i);
    }
    assert.doesNotMatch(answer.systemPrompt, /Policy version: 1\.0\.0/);
    assert.match(answer.userPrompt, /Respond in uk/i);
  });

  it("selects Gemini only when configured and keeps the deterministic fallback", () => {
    resetLifecycleAiProviderForTests();
    assert.equal(resolveLifecycleAiProvider().providerId, "deterministic");

    process.env.LIFECYCLE_AI_PROVIDER = "gemini";
    process.env.LIFECYCLE_AI_GEMINI_MODEL = "gemini-3.5-flash-lite";
    resetLifecycleAiProviderForTests();
    const selected = resolveLifecycleAiProvider();
    assert.equal(selected.providerId, "gemini");
    assert.equal(resolveLifecycleAiConfig().geminiModel, "gemini-3.5-flash-lite");
  });

  it("derives different SEO suggestions from different bodies with the same title", async () => {
    const provider = new DeterministicLifecycleAiProvider();
    const riverTitle = await provider.assist(blogRequest(RIVER, "seoTitle"));
    const plantTitle = await provider.assist(blogRequest(DESALINATION, "seoTitle"));
    const riverDescription = await provider.assist(blogRequest(RIVER, "seoDescription"));
    const plantDescription = await provider.assist(blogRequest(DESALINATION, "seoDescription"));
    const riverKeywords = await provider.assist(blogRequest(RIVER, "keywords"));
    const thin = await provider.assist(blogRequest("title: (untitled)\ncontent:\n(empty)", "seoTitle"));

    const riverSeo = riverTitle.suggestions[0]?.suggestedText ?? "";
    const plantSeo = plantTitle.suggestions[0]?.suggestedText ?? "";
    assert.notEqual(riverSeo, plantSeo);
    assert.match(riverSeo, /Rivers|shade|fish/i);
    assert.match(plantSeo, /Desalination|electricity|coastal/i);
    assert.ok(riverSeo.length <= BLOG_SEO_TITLE_MAX);
    assert.ok((riverDescription.suggestions[0]?.suggestedText.length ?? 0) <= BLOG_SEO_DESCRIPTION_MAX);
    assert.notEqual(
      riverDescription.suggestions[0]?.suggestedText,
      plantDescription.suggestions[0]?.suggestedText,
    );
    assert.match(
      riverKeywords.suggestions[0]?.suggestedText ?? "",
      /will not invent topics or extract ordinary words/,
    );
    assert.doesNotMatch(riverKeywords.suggestions[0]?.suggestedText ?? "", /\b(shade|fish|migrate)\b/);
    assert.doesNotMatch(
      `${riverSeo} ${riverDescription.suggestions[0]?.suggestedText} ${riverKeywords.suggestions[0]?.suggestedText}`,
      /\| Humanity Union|civic publishing|search ranking|search volume|keyword popularity/i,
    );
    assert.equal(thin.suggestions[0]?.targetSectionId, null);
    assert.match(thin.suggestions[0]?.suggestedText ?? "", /Not enough publication text/);
  });

  it("keeps long excerpts bounded and retains the ending", () => {
    const body = `${"BEGINNING ".repeat(40)}${"middle ".repeat(800)}ENDING-MARKER`;
    const excerpt = `title: Long\nexcerpt: Summary line\noriginalLanguage: ar\ncontent:\n${body}`;
    const bounded = selectBoundedDraftExcerpt(excerpt, 4000);
    assert.ok(bounded.length <= 4000);
    assert.match(bounded, /title: Long/);
    assert.match(bounded, /originalLanguage: ar/);
    assert.match(bounded, /BEGINNING/);
    assert.match(bounded, /ENDING-MARKER/);
  });

  it("rejects unauthorized Blog generation and clamps an overlong mocked suggestion", async () => {
    enableBlogMemoryPersistenceForTests();
    await upsertBlogCapabilityGrant({
      participantId: "author-05b",
      capabilities: ["author"],
      updatedAt: "2026-11-27T00:00:00.000Z",
    });
    let providerCalls = 0;
    setLifecycleAiProviderForTests({
      providerId: "deterministic",
      assist: async () => {
        providerCalls += 1;
        return {
          suggestions: [
            {
              suggestionId: "seo",
              targetSectionId: "seoTitle",
              suggestedText: `Річкам ${"тінь ".repeat(30)}`,
              provenanceNote: "mocked",
            },
          ],
          isPlaceholder: false,
        };
      },
    } satisfies LifecycleAiProvider);

    await assert.rejects(
      () =>
        requestHumanityUnionAssistantAssist(
          { participantId: "stranger-05b", displayName: "Stranger", role: "member" },
          {
            surfaceId: "blog",
            pagePath: "/workspace/publishing/new",
            operation: "regenerate_section",
            targetSectionId: "seoTitle",
            publicationLanguage: "uk",
            currentDraftExcerpt: "title: Річка\noriginalLanguage: uk\ncontent:\nРічкам потрібна тінь.",
            instructions: "Suggest an SEO title",
          },
        ),
      (error: unknown) => error instanceof LifecycleAiError && error.code === "forbidden",
    );
    assert.equal(providerCalls, 0);

    const allowed = await requestHumanityUnionAssistantAssist(
      { participantId: "author-05b", displayName: "Author", role: "member" },
      {
        surfaceId: "blog",
        pagePath: "/workspace/publishing/new",
        operation: "regenerate_section",
        targetSectionId: "seoTitle",
        publicationLanguage: "uk",
        currentDraftExcerpt: "title: Річка\noriginalLanguage: uk\ncontent:\nРічкам потрібна тінь.",
        instructions: "Suggest an SEO title",
      },
    );
    assert.equal(allowed.autoApplied, false);
    assert.equal(allowed.autoPublished, false);
    assert.equal(providerCalls, 1);
    assert.ok((allowed.suggestions[0]?.suggestedText.length ?? 0) <= BLOG_SEO_TITLE_MAX);
    assert.match(allowed.suggestions[0]?.suggestedText ?? "", /Річкам/);

    const anonymousRoute = routeAssistantRequest({
      operation: "answer_question",
      instructions: "What is Humanity Union?",
      actor: { authenticated: false, roles: [] },
    });
    assert.equal(anonymousRoute.category, "NATIVE_KNOWLEDGE");
    assert.equal(anonymousRoute.invokeProvider, false);
  });

  it("sends the approved model and policy to mocked Gemini, and does not call it without the policy", async () => {
    const captured: { url: string; system: string; schema: boolean } = {
      url: "",
      system: "",
      schema: false,
    };
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (input, init) => {
      captured.url = String(input);
      const body = JSON.parse(String(init?.body)) as {
        systemInstruction?: { parts?: Array<{ text?: string }> };
        generationConfig?: { responseSchema?: unknown };
      };
      captured.system = body.systemInstruction?.parts?.[0]?.text ?? "";
      captured.schema = body.generationConfig?.responseSchema !== undefined;
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [{ text: "Section: seoTitle\nRivers need shade for fish" }],
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };

    try {
      const prompt = buildLifecycleAiPrompt({
        ...blogRequest(RIVER, "seoTitle"),
        sourceContentLanguage: "en",
        interfaceLanguage: "ar",
        platformKnowledgePrompt: "Platform knowledge.",
      });
      const provider = new GeminiLifecycleAiProvider({
        ...resolveLifecycleAiConfig(),
        provider: "gemini",
        geminiApiKey: "test-not-a-secret",
        geminiModel: "gemini-3.5-flash-lite",
      });
      const result = await provider.assist({
        ...blogRequest(RIVER, "seoTitle"),
        prompt,
        sourceContentLanguage: "en",
        interfaceLanguage: "ar",
      });
      assert.match(captured.url, /models\/gemini-3\.5-flash-lite:generateContent/);
      assert.match(captured.system, /Policy version: 1\.0\.0/);
      assert.equal(captured.schema, false);
      assert.equal(result.suggestions[0]?.suggestedText, "Rivers need shade for fish");
      assert.equal(result.isPlaceholder, false);

      const structured = buildGeminiGenerateContentBody({
        systemPrompt: "policy",
        userPrompt: "question",
        maxOutputTokens: 200,
        evaluationBound: false,
        structuredOutput: false,
      });
      assert.equal(structured.generationConfig.responseSchema, undefined);

      setIntelligencePolicyUnavailableForTests(true);
      let blockedCalls = 0;
      globalThis.fetch = async () => {
        blockedCalls += 1;
        throw new Error("external request must not run");
      };
      await assert.rejects(
        () => provider.assist({ ...blogRequest(RIVER, "seoTitle"), prompt }),
        (error: unknown) => error instanceof LifecycleAiError && error.code === "not_configured",
      );
      assert.equal(blockedCalls, 0);
    } finally {
      globalThis.fetch = originalFetch;
      setIntelligencePolicyUnavailableForTests(false);
    }
  });
});
