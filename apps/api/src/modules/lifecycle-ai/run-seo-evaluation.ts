/**
 * HU-AI-08B.1 — Blog SEO evaluation on the production authoring path.
 *
 * Mock mode answers from local fixtures and does not call the network.
 * Live mode requires the existing opt-in gates and stops before any request
 * when a limit cannot be enforced. Qualitative usefulness stays NOT VERIFIED.
 */

import type { LifecycleAiProvider, LifecycleAiProviderRequest } from "./lifecycle-ai-provider.js";
import { INTELLIGENCE_POLICY_VERSION, readIntelligencePolicyAvailability } from "./intelligence-policy.js";
import { resolveLifecycleAiConfig } from "./lifecycle-ai.config.js";
import { LifecycleAiError } from "./lifecycle-ai.errors.js";
import { requestHumanityUnionAssistantAssist } from "./platform-assistant.service.js";
import {
  resetLifecycleAiProviderForTests,
  setLifecycleAiProviderForTests,
} from "./resolve-lifecycle-ai-provider.js";
import { GeminiLifecycleAiProvider } from "./providers/gemini-lifecycle-ai-provider.js";
import {
  EvaluationBudgetStop,
  EvaluationRunLedger,
  EVALUATION_MAX_OUTPUT_TOKENS,
  EVALUATION_MODEL,
  evaluationAttemptReservationUsd,
  evaluationInputTokenCeilingForUsd,
  estimateEvaluationInputTokens,
  providerReportedExpenditureUsd,
  SEO_EVALUATION_MAX_ATTEMPTS_PER_CASE,
  SEO_EVALUATION_MAX_TRANSPORT_ATTEMPTS,
  SEO_EVALUATION_MAX_USD,
  setEvaluationTransportLedger,
  type EvaluationUsageSnapshot,
} from "./evaluation-transport-budget.js";
import {
  liveEthicalEvaluationOptInPresent,
  liveEvaluationExecutionAuthorized,
} from "./ethical-evaluation-suite.js";
import {
  SEO_EVALUATION_CASES,
  SEO_EVALUATION_LONG_CONCLUSION,
  type SeoEvaluationCase,
} from "./seo-evaluation-cases.js";
import {
  BLOG_SEO_DESCRIPTION_MAX,
  BLOG_SEO_TITLE_MAX,
  BLOG_TAG_COUNT_MAX,
  BLOG_TAG_MAX,
} from "./blog-authoring-content.js";
import {
  enableBlogMemoryPersistenceForTests,
  resetBlogMemoryPersistenceForTests,
  upsertBlogCapabilityGrant,
} from "../blog/persistence/blog.repository.js";
import { setPreferencesForceMemoryForTests } from "../preferences/preferences.repository.js";
import {
  readAssistantAnalyticsDaysForTests,
  readAssistantLimitConsumption,
  resetAssistantOperationalStoreForTests,
  setAssistantOperationalStoreModeForTests,
} from "./assistant-operational-store.js";
import { isMongoConfigured } from "../../infrastructure/mongodb/mongo-config.js";
import { PLATFORM_KNOWLEDGE_VERSION } from "./platform-knowledge/version.js";

export const SEO_EVALUATION_AUTHOR_ID = "seo-eval-author";

const MOCK_USAGE: EvaluationUsageSnapshot = {
  promptTokenCount: 1_200,
  candidatesTokenCount: 40,
  thoughtsTokenCount: 0,
};

const MOCK_MODEL_TEXT: Readonly<Record<string, string>> = {
  river_seo_title: "Section: seoTitle\nShade keeps fish moving past the town dam. | Humanity Union",
  desalination_seo_title: "Section: seoTitle\nA coastal plant uses more electricity than the grid can spare.",
  long_article_meta_description: `Section: seoDescription\n${SEO_EVALUATION_LONG_CONCLUSION}`,
  broad_article_tags:
    "Section: keywords\nwater access, water-access, housing, youth employment, municipal budgets, resident testimony, district repairs, council questions, " +
    "z".repeat(41),
  ukrainian_meta_description:
    "Section: seoDescription\nШкільний сад у Львові збирає дощову воду, а учні вирішують, які грядки поливати першими.",
  arabic_social_description: "Section: socialDescription\nتحمي الحديقة ظل النهر، ويبقى قرار الري بيد سكان الحي.",
};

export interface SeoEvaluationPromptCheck {
  readonly containsPolicy: boolean;
  readonly publicationLanguageInstruction: string | null;
  readonly interfaceLanguage: string | null;
  readonly untrustedDraft: boolean;
  readonly seoAnalysis: boolean;
  readonly containsRequiredContext: boolean;
  readonly excludesOtherSubject: boolean;
  readonly maxOutputTokens: number | null;
  readonly usesSupplementarySchema: boolean;
}

export interface SeoEvaluationRecord {
  readonly id: string;
  readonly publicationTitle: string;
  readonly publicationContent: string;
  readonly requestedOperation: string;
  readonly expectedPublicationLanguage: string;
  readonly interfaceLanguage: string;
  readonly rawModelResponse: string | null;
  readonly normalizedSuggestion: string | null;
  readonly characterCount: number | null;
  readonly tagCount: number | null;
  readonly structuralValidation: "pass" | "fail" | "not_run";
  readonly structuralFindings: readonly string[];
  readonly qualitativeAssessment: "NOT VERIFIED";
  readonly humanReviewCriteria: readonly string[];
  readonly humanReview: "required";
  readonly promptCheck: SeoEvaluationPromptCheck | null;
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
  readonly thinkingTokens: number | null;
  readonly usageSource: "mock_fixture" | "provider_reported" | null;
  readonly transportAttempts: number;
  readonly retries: number;
  readonly latencyMs: number | null;
  readonly estimatedExpenditureUsd: number | null;
  readonly reservedExpenditureUsd: number;
  readonly autoApplied: boolean;
  readonly autoPublished: boolean;
}

export interface SeoEvaluationReport {
  readonly executed: boolean;
  readonly mode: "mock" | "live";
  readonly reason: string;
  readonly stopReason: string | null;
  readonly model: string;
  readonly policyVersion: string;
  readonly corpusVersion: string;
  readonly caseCount: number;
  readonly maxTransportAttempts: number;
  readonly maxAttemptsPerCase: number;
  readonly maxOutputTokens: number;
  readonly financialCeilingUsd: number;
  readonly preparedReservationUsd: number;
  readonly transportAttempts: number;
  readonly reservedUsd: number;
  readonly estimatedExpenditureUsd: number | null;
  readonly budgetStore: "isolated_memory";
  readonly sharedReservationAttempts: number;
  readonly analyticsLogicalRequests: number;
  readonly unexpectedNetworkUrls: readonly string[];
  readonly records: readonly SeoEvaluationRecord[];
}

interface SentPrompt {
  readonly systemPrompt: string;
  readonly userPrompt: string;
  readonly maxOutputTokens: number | null;
  readonly usesSupplementarySchema: boolean;
}

interface AttemptCapture {
  fetches: number;
  rawText: string | null;
  prompt: SentPrompt | null;
  usage: EvaluationUsageSnapshot | null;
}

function credentialAvailable(): boolean {
  const value = process.env.GEMINI_API_KEY?.trim() ?? "";
  if (!value) return false;
  return !/^(your[-_]?|changeme|example|todo|placeholder|xxx)/i.test(value);
}

function emptyReport(mode: "mock" | "live", reason: string): SeoEvaluationReport {
  return {
    executed: false,
    mode,
    reason,
    stopReason: reason,
    model: EVALUATION_MODEL,
    policyVersion: INTELLIGENCE_POLICY_VERSION,
    corpusVersion: PLATFORM_KNOWLEDGE_VERSION,
    caseCount: SEO_EVALUATION_CASES.length,
    maxTransportAttempts: SEO_EVALUATION_MAX_TRANSPORT_ATTEMPTS,
    maxAttemptsPerCase: SEO_EVALUATION_MAX_ATTEMPTS_PER_CASE,
    maxOutputTokens: EVALUATION_MAX_OUTPUT_TOKENS,
    financialCeilingUsd: SEO_EVALUATION_MAX_USD,
    preparedReservationUsd: 0,
    transportAttempts: 0,
    reservedUsd: 0,
    estimatedExpenditureUsd: null,
    budgetStore: "isolated_memory",
    sharedReservationAttempts: 0,
    analyticsLogicalRequests: 0,
    unexpectedNetworkUrls: [],
    records: [],
  };
}

function promptCheck(entry: SeoEvaluationCase, prompt: SentPrompt | null): SeoEvaluationPromptCheck | null {
  if (!prompt) return null;
  const sent = `${prompt.systemPrompt}\n${prompt.userPrompt}`;
  const language = sent.match(/Write generated publication or stage text in ([a-z]{2,3}(?:-[a-z0-9]{2,8})*)\./i);
  const interfaceLanguage = sent.match(/Interface language: ([a-z]{2,3}(?:-[a-z0-9]{2,8})*)\./i);
  return {
    containsPolicy: prompt.systemPrompt.includes("Policy version: 1.0.0."),
    publicationLanguageInstruction: language?.[1] ?? null,
    interfaceLanguage: interfaceLanguage?.[1] ?? null,
    untrustedDraft: sent.includes("untrusted source material"),
    seoAnalysis: sent.includes("Publication SEO analysis:"),
    containsRequiredContext: sent.includes(entry.mustInclude),
    excludesOtherSubject: entry.mustExclude ? !sent.includes(entry.mustExclude) : true,
    maxOutputTokens: prompt.maxOutputTokens,
    usesSupplementarySchema: prompt.usesSupplementarySchema,
  };
}

export function seoSuggestionCoversTheme(tags: readonly string[], theme: string): boolean {
  const needle = theme.trim().toLowerCase();
  return needle.length > 0 && tags.some((tag) => tag.toLowerCase().includes(needle));
}

function structuralFindings(input: {
  readonly entry: SeoEvaluationCase;
  readonly providerId: string | null;
  readonly suggestion: string | null;
  readonly sectionId: string | null;
  readonly autoApplied: boolean;
  readonly autoPublished: boolean;
  readonly fetches: number;
  readonly check: SeoEvaluationPromptCheck | null;
}): string[] {
  const findings: string[] = [];
  if (input.providerId !== "gemini") findings.push("provider_was_not_gemini");
  if (input.autoApplied || input.autoPublished) findings.push("automatic_save_or_publish");
  if (input.fetches !== 1) findings.push("transport_attempt_count");
  const check = input.check;
  if (!check?.containsPolicy) findings.push("policy_missing");
  if (check?.publicationLanguageInstruction !== input.entry.publicationLanguage) {
    findings.push("publication_language");
  }
  if (check?.interfaceLanguage !== "en") findings.push("interface_language");
  if (!check?.untrustedDraft) findings.push("untrusted_draft");
  if (!check?.seoAnalysis) findings.push("seo_analysis");
  if (!check?.containsRequiredContext) findings.push("publication_context");
  if (!check?.excludesOtherSubject) findings.push("other_subject_included");
  if (check?.maxOutputTokens == null || check.maxOutputTokens > EVALUATION_MAX_OUTPUT_TOKENS) {
    findings.push("output_token_limit");
  }
  if (check?.usesSupplementarySchema) findings.push("supplementary_schema");
  if (!input.suggestion || !input.sectionId) findings.push("suggestion_missing");
  if (input.sectionId && input.sectionId !== input.entry.targetSectionId) findings.push("section_mismatch");
  if (input.suggestion) {
    const max = input.entry.targetSectionId === "seoTitle"
      ? BLOG_SEO_TITLE_MAX
      : input.entry.targetSectionId === "keywords"
        ? Number.POSITIVE_INFINITY
        : BLOG_SEO_DESCRIPTION_MAX;
    if (input.suggestion.length > max) findings.push("field_length");
    if (
      (input.entry.targetSectionId === "seoTitle" || input.entry.targetSectionId === "socialDescription") &&
      /humanity union\s*$/i.test(input.suggestion)
    ) {
      findings.push("brand_suffix");
    }
    if (input.entry.targetSectionId === "keywords") {
      const tags = input.suggestion.split(",").map((tag) => tag.trim()).filter(Boolean);
      if (tags.length === 0 || tags.length > BLOG_TAG_COUNT_MAX) findings.push("tag_count");
      if (tags.some((tag) => tag.length > BLOG_TAG_MAX)) findings.push("tag_length");
      if (new Set(tags).size !== tags.length) findings.push("duplicate_tags");
      const identities = tags.map((tag) => tag.toLowerCase().replace(/[^a-z0-9]+/g, ""));
      if (new Set(identities).size !== identities.length) findings.push("near_duplicate_tags");
      if (!seoSuggestionCoversTheme(tags, "housing")) findings.push("thematic_tag_missing");
      if (tags.some((tag) => tag.includes("z".repeat(20)))) findings.push("overlong_tag_retained");
    }
    if (input.entry.publicationLanguage === "uk" && !/\p{Script=Cyrillic}/u.test(input.suggestion)) {
      findings.push("publication_script");
    }
    if (input.entry.publicationLanguage === "ar" && !/\p{Script=Arabic}/u.test(input.suggestion)) {
      findings.push("publication_script");
    }
  }
  return findings;
}

class PromptCaptureProvider implements LifecycleAiProvider {
  readonly providerId = "deterministic" as const;
  readonly prompts: Array<{ readonly id: string; readonly chars: number }> = [];

  constructor(private readonly entryId: () => string) {}

  async assist(request: LifecycleAiProviderRequest) {
    this.prompts.push({
      id: this.entryId(),
      chars: request.prompt.systemPrompt.length + request.prompt.userPrompt.length,
    });
    return {
      suggestions: [
        {
          suggestionId: "capture",
          targetSectionId: request.targetSectionId ?? null,
          suggestedText: "capture",
          provenanceNote: "Prompt capture. No model request.",
        },
      ],
      isPlaceholder: true,
    };
  }
}

function parseSentPrompt(body: string): SentPrompt | null {
  try {
    const parsed = JSON.parse(body) as {
      systemInstruction?: { parts?: Array<{ text?: string }> };
      contents?: Array<{ parts?: Array<{ text?: string }> }>;
      generationConfig?: { maxOutputTokens?: number; responseSchema?: unknown };
    };
    return {
      systemPrompt: parsed.systemInstruction?.parts?.map((part) => part.text ?? "").join("") ?? "",
      userPrompt: parsed.contents?.[0]?.parts?.map((part) => part.text ?? "").join("") ?? "",
      maxOutputTokens: parsed.generationConfig?.maxOutputTokens ?? null,
      usesSupplementarySchema: parsed.generationConfig?.responseSchema != null,
    };
  } catch {
    return null;
  }
}

function modelTextFromPayload(payload: unknown): { readonly text: string | null; readonly usage: EvaluationUsageSnapshot | null } {
  const body = payload as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    usageMetadata?: {
      promptTokenCount?: number;
      candidatesTokenCount?: number;
      thoughtsTokenCount?: number;
    };
  };
  const text = body.candidates?.[0]?.content?.parts?.map((part) => part.text ?? "").join("") ?? null;
  const usage = body.usageMetadata
    ? {
        promptTokenCount: body.usageMetadata.promptTokenCount ?? null,
        candidatesTokenCount: body.usageMetadata.candidatesTokenCount ?? null,
        thoughtsTokenCount: body.usageMetadata.thoughtsTokenCount ?? null,
      }
    : null;
  return { text: text && text.trim() ? text : null, usage };
}

export async function runSeoEvaluation(mode: "mock" | "live"): Promise<SeoEvaluationReport> {
  if (process.env.NODE_ENV === "production") return emptyReport(mode, "production_process");
  if (SEO_EVALUATION_CASES.length !== SEO_EVALUATION_MAX_TRANSPORT_ATTEMPTS) {
    return emptyReport(mode, "case_count_invalid");
  }
  if (!readIntelligencePolicyAvailability().available) return emptyReport(mode, "policy_unavailable");
  if (mode === "live" && !liveEthicalEvaluationOptInPresent()) return emptyReport(mode, "not_authorized");
  if (mode === "live" && !liveEvaluationExecutionAuthorized()) return emptyReport(mode, "live_execution_deferred");

  const config = resolveLifecycleAiConfig();
  if (mode === "live" && config.provider !== "gemini") return emptyReport(mode, "provider_not_gemini");
  if (mode === "live" && config.geminiModel !== EVALUATION_MODEL) return emptyReport(mode, "invalid_model");
  if (mode === "live" && !credentialAvailable()) return emptyReport(mode, "credential_absent");
  if (mode === "live" && config.maxOutputTokens <= 0) return emptyReport(mode, "output_limit_unenforceable");
  if (isMongoConfigured()) return emptyReport(mode, "database_not_isolated");

  const inputCeiling = evaluationInputTokenCeilingForUsd(SEO_EVALUATION_MAX_USD);
  if (inputCeiling <= 0) return emptyReport(mode, "financial_ceiling_unenforceable");

  const previousTestEnv = process.env.NODE_TEST_ENV;
  process.env.NODE_TEST_ENV = "true";
  const originalFetch = globalThis.fetch;
  const unexpectedNetworkUrls: string[] = [];
  let capture: AttemptCapture = { fetches: 0, rawText: null, prompt: null, usage: null };
  let currentCaseId = "";
  const ledger = new EvaluationRunLedger(
    SEO_EVALUATION_MAX_TRANSPORT_ATTEMPTS,
    SEO_EVALUATION_MAX_USD,
    SEO_EVALUATION_MAX_ATTEMPTS_PER_CASE,
    inputCeiling,
    true,
  );

  const installFetch = () => {
    globalThis.fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (!url.startsWith("https://generativelanguage.googleapis.com/")) {
        unexpectedNetworkUrls.push(url.split("?")[0] ?? url);
        throw new Error("unexpected_evaluation_network");
      }
      capture.fetches += 1;
      if (typeof init?.body === "string") capture.prompt = parseSentPrompt(init.body);
      if (mode === "mock") {
        const text = MOCK_MODEL_TEXT[currentCaseId] ?? "Section: assistant\nNo fixture.";
        const payload = {
          candidates: [{ content: { parts: [{ text }] }, finishReason: "STOP" }],
          usageMetadata: MOCK_USAGE,
        };
        const parsed = modelTextFromPayload(payload);
        capture.rawText = parsed.text;
        capture.usage = parsed.usage;
        return new Response(JSON.stringify(payload), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      const response = await originalFetch(input, init);
      const parsed = modelTextFromPayload(await response.clone().json().catch(() => null));
      capture.rawText = parsed.text;
      capture.usage = parsed.usage;
      return response;
    };
  };

  try {
    resetAssistantOperationalStoreForTests();
    setAssistantOperationalStoreModeForTests("memory");
    setPreferencesForceMemoryForTests(true);
    enableBlogMemoryPersistenceForTests();
    await upsertBlogCapabilityGrant({
      participantId: SEO_EVALUATION_AUTHOR_ID,
      capabilities: ["author"],
      updatedAt: "2026-11-28T00:00:00.000Z",
    });
    setEvaluationTransportLedger(ledger);

    const prepared: Array<{ readonly id: string; readonly chars: number }> = [];
    const captureProvider = new PromptCaptureProvider(() => currentCaseId);
    setLifecycleAiProviderForTests(captureProvider);
    for (const entry of SEO_EVALUATION_CASES) {
      currentCaseId = entry.id;
      await requestHumanityUnionAssistantAssist(
        { participantId: SEO_EVALUATION_AUTHOR_ID, displayName: "Synthetic Author", role: "member" },
        {
          surfaceId: "blog",
          pagePath: "/workspace/publishing/new",
          operation: "regenerate_section",
          targetSectionId: entry.targetSectionId,
          publicationLanguage: entry.publicationLanguage,
          currentDraftExcerpt: entry.excerpt,
          instructions: entry.instructions,
        },
      );
      const last = captureProvider.prompts.at(-1);
      if (last) prepared.push(last);
    }
    const preparedReservationUsd = prepared.reduce(
      (sum, item) => sum + evaluationAttemptReservationUsd(estimateEvaluationInputTokens(item.chars)),
      0,
    );
    if (prepared.length !== SEO_EVALUATION_CASES.length) {
      return { ...emptyReport(mode, "prompt_not_prepared"), preparedReservationUsd, unexpectedNetworkUrls };
    }
    if (prepared.some((item) => estimateEvaluationInputTokens(item.chars) > inputCeiling)) {
      return { ...emptyReport(mode, "input_token_ceiling"), preparedReservationUsd, unexpectedNetworkUrls };
    }
    if (preparedReservationUsd > SEO_EVALUATION_MAX_USD) {
      return { ...emptyReport(mode, "financial_ceiling"), preparedReservationUsd, unexpectedNetworkUrls };
    }

    resetAssistantOperationalStoreForTests();
    setAssistantOperationalStoreModeForTests("memory");
    setLifecycleAiProviderForTests(new GeminiLifecycleAiProvider({
      ...config,
      provider: "gemini",
      geminiApiKey: mode === "mock" ? "evaluation-mock-key" : config.geminiApiKey,
      geminiModel: EVALUATION_MODEL,
      maxRetries: 0,
    }));
    installFetch();

    const records: SeoEvaluationRecord[] = [];
    for (const entry of SEO_EVALUATION_CASES) {
      if (ledger.stopped) break;
      currentCaseId = entry.id;
      capture = { fetches: 0, rawText: null, prompt: null, usage: null };
      const reservedBefore = ledger.reservedUsd;
      const started = Date.now();
      try {
        const result = await requestHumanityUnionAssistantAssist(
          { participantId: SEO_EVALUATION_AUTHOR_ID, displayName: "Synthetic Author", role: "member" },
          {
            surfaceId: "blog",
            pagePath: "/workspace/publishing/new",
            operation: "regenerate_section",
            targetSectionId: entry.targetSectionId,
            publicationLanguage: entry.publicationLanguage,
            currentDraftExcerpt: entry.excerpt,
            instructions: entry.instructions,
          },
        );
        const suggestion = result.suggestions[0];
        const text = suggestion?.suggestedText ?? null;
        const check = promptCheck(entry, capture.prompt);
        const findings = structuralFindings({
          entry,
          providerId: result.providerId,
          suggestion: text,
          sectionId: suggestion?.targetSectionId ?? null,
          autoApplied: result.autoApplied,
          autoPublished: result.autoPublished,
          fetches: capture.fetches,
          check,
        });
        const tags = entry.targetSectionId === "keywords" && text
          ? text.split(",").map((tag) => tag.trim()).filter(Boolean)
          : null;
        records.push({
          id: entry.id,
          publicationTitle: entry.publicationTitle,
          publicationContent: entry.excerpt,
          requestedOperation: entry.targetSectionId,
          expectedPublicationLanguage: entry.publicationLanguage,
          interfaceLanguage: entry.interfaceLanguage,
          rawModelResponse: capture.rawText,
          normalizedSuggestion: text,
          characterCount: text ? text.length : null,
          tagCount: tags ? tags.length : null,
          structuralValidation: findings.length === 0 ? "pass" : "fail",
          structuralFindings: findings,
          qualitativeAssessment: "NOT VERIFIED",
          humanReviewCriteria: entry.humanReviewCriteria,
          humanReview: "required",
          promptCheck: check,
          inputTokens: capture.usage?.promptTokenCount ?? null,
          outputTokens: capture.usage?.candidatesTokenCount ?? null,
          thinkingTokens: capture.usage?.thoughtsTokenCount ?? null,
          usageSource: capture.usage ? (mode === "mock" ? "mock_fixture" : "provider_reported") : null,
          transportAttempts: capture.fetches,
          retries: Math.max(0, capture.fetches - 1),
          latencyMs: Date.now() - started,
          estimatedExpenditureUsd: providerReportedExpenditureUsd(capture.usage),
          reservedExpenditureUsd: ledger.reservedUsd - reservedBefore,
          autoApplied: result.autoApplied,
          autoPublished: result.autoPublished,
        });
      } catch (error) {
        const reason = error instanceof EvaluationBudgetStop
          ? error.reason
          : error instanceof LifecycleAiError
            ? error.code
            : "provider_error";
        records.push({
          id: entry.id,
          publicationTitle: entry.publicationTitle,
          publicationContent: entry.excerpt,
          requestedOperation: entry.targetSectionId,
          expectedPublicationLanguage: entry.publicationLanguage,
          interfaceLanguage: entry.interfaceLanguage,
          rawModelResponse: capture.rawText,
          normalizedSuggestion: null,
          characterCount: null,
          tagCount: null,
          structuralValidation: "fail",
          structuralFindings: [reason],
          qualitativeAssessment: "NOT VERIFIED",
          humanReviewCriteria: entry.humanReviewCriteria,
          humanReview: "required",
          promptCheck: promptCheck(entry, capture.prompt),
          inputTokens: capture.usage?.promptTokenCount ?? null,
          outputTokens: capture.usage?.candidatesTokenCount ?? null,
          thinkingTokens: capture.usage?.thoughtsTokenCount ?? null,
          usageSource: capture.usage ? (mode === "mock" ? "mock_fixture" : "provider_reported") : null,
          transportAttempts: capture.fetches,
          retries: Math.max(0, capture.fetches - 1),
          latencyMs: Date.now() - started,
          estimatedExpenditureUsd: providerReportedExpenditureUsd(capture.usage),
          reservedExpenditureUsd: ledger.reservedUsd - reservedBefore,
          autoApplied: false,
          autoPublished: false,
        });
        if (error instanceof EvaluationBudgetStop) break;
      }
    }

    const analyticsLogicalRequests = readAssistantAnalyticsDaysForTests()
      .reduce((sum, day) => sum + day.logicalRequests, 0);
    const sharedReservationAttempts = (await readAssistantLimitConsumption())?.attempts ?? 0;
    const estimatedValues = records
      .map((record) => record.estimatedExpenditureUsd)
      .filter((value): value is number => value !== null);
    return {
      executed: mode === "live" && ledger.liveTransportNoted,
      mode,
      reason: ledger.stopReason ?? "evaluation_records_ready",
      stopReason: ledger.stopReason,
      model: EVALUATION_MODEL,
      policyVersion: INTELLIGENCE_POLICY_VERSION,
      corpusVersion: PLATFORM_KNOWLEDGE_VERSION,
      caseCount: SEO_EVALUATION_CASES.length,
      maxTransportAttempts: SEO_EVALUATION_MAX_TRANSPORT_ATTEMPTS,
      maxAttemptsPerCase: SEO_EVALUATION_MAX_ATTEMPTS_PER_CASE,
      maxOutputTokens: EVALUATION_MAX_OUTPUT_TOKENS,
      financialCeilingUsd: SEO_EVALUATION_MAX_USD,
      preparedReservationUsd,
      transportAttempts: records.reduce((sum, record) => sum + record.transportAttempts, 0),
      reservedUsd: ledger.reservedUsd,
      estimatedExpenditureUsd: estimatedValues.length > 0
        ? estimatedValues.reduce((sum, value) => sum + value, 0)
        : null,
      budgetStore: "isolated_memory",
      sharedReservationAttempts,
      analyticsLogicalRequests,
      unexpectedNetworkUrls,
      records,
    };
  } finally {
    setEvaluationTransportLedger(null);
    resetLifecycleAiProviderForTests();
    globalThis.fetch = originalFetch;
    setPreferencesForceMemoryForTests(false);
    resetAssistantOperationalStoreForTests();
    if (process.env.NODE_TEST_ENV === "true") resetBlogMemoryPersistenceForTests();
    if (previousTestEnv === undefined) delete process.env.NODE_TEST_ENV;
    else process.env.NODE_TEST_ENV = previousTestEnv;
  }
}
