/**
 * HU-AI-06B — Assistant analytics, shared budget, and admin projection.
 * Mocked provider transport. No live Gemini call and no production Mongo.
 */
process.env.NODE_TEST_ENV = "true";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, describe, it } from "node:test";

import { setFindAuthUserByIdForTests } from "../../../src/modules/auth/auth-user.repository.js";
import type { AuthUserRecord } from "../../../src/modules/auth/auth-user.types.js";
import { AdministrationForbiddenError } from "../../../src/modules/administration/administration.errors.js";
import {
  enableBlogMemoryPersistenceForTests,
  upsertBlogCapabilityGrant,
} from "../../../src/modules/blog/persistence/blog.repository.js";
import { getAssistantDiagnosticsAdminView } from "../../../src/modules/lifecycle-ai/assistant-admin.service.js";
import { loadAssistantAnalyticsReport, recordAssistantLogicalRequest } from "../../../src/modules/lifecycle-ai/assistant-analytics.js";
import { nanoUsdFromReportedTokens, nanoUsdToUsd } from "../../../src/modules/lifecycle-ai/assistant-expenditure.js";
import {
  readAssistantAnalyticsDaysForTests,
  readAssistantEstimatedNanoUsd,
  readAssistantLimitConsumption,
  reserveAssistantExternalAttempt,
  resetAssistantOperationalStoreForTests,
  setAssistantAnalyticsWritesFailForTests,
  setAssistantBudgetUnavailableForTests,
  setAssistantOperationalStoreModeForTests,
} from "../../../src/modules/lifecycle-ai/assistant-operational-store.js";
import { createAssistantTransportObservation } from "../../../src/modules/lifecycle-ai/assistant-transport-observation.js";
import {
  currentEvaluationLedger,
  setEvaluationTransportLedger,
  type EvaluationTransportLedger,
} from "../../../src/modules/lifecycle-ai/evaluation-transport-budget.js";
import { LifecycleAiError } from "../../../src/modules/lifecycle-ai/lifecycle-ai.errors.js";
import type { LifecycleAiConfig } from "../../../src/modules/lifecycle-ai/lifecycle-ai.config.js";
import { requestHumanityUnionAssistantAssist } from "../../../src/modules/lifecycle-ai/platform-assistant.service.js";
import { GeminiLifecycleAiProvider } from "../../../src/modules/lifecycle-ai/providers/gemini-lifecycle-ai-provider.js";
import { resetLifecycleAiProviderForTests } from "../../../src/modules/lifecycle-ai/resolve-lifecycle-ai-provider.js";

const originalFetch = globalThis.fetch;
const originalEnv = {
  attempts: process.env.LIFECYCLE_AI_EXTERNAL_MAX_ATTEMPTS_PER_DAY,
  usd: process.env.LIFECYCLE_AI_EXTERNAL_MAX_USD_PER_DAY,
  participant: process.env.LIFECYCLE_AI_EXTERNAL_MAX_ATTEMPTS_PER_PARTICIPANT_PER_DAY,
  anonymous: process.env.LIFECYCLE_AI_ANONYMOUS_MAX_REQUESTS_PER_DAY,
    provider: process.env.LIFECYCLE_AI_PROVIDER,
    key: process.env.GEMINI_API_KEY,
    retries: process.env.LIFECYCLE_AI_MAX_RETRIES,
  };

function restoreEnv(): void {
  const entries: Array<[string, string | undefined]> = [
    ["LIFECYCLE_AI_EXTERNAL_MAX_ATTEMPTS_PER_DAY", originalEnv.attempts],
    ["LIFECYCLE_AI_EXTERNAL_MAX_USD_PER_DAY", originalEnv.usd],
    ["LIFECYCLE_AI_EXTERNAL_MAX_ATTEMPTS_PER_PARTICIPANT_PER_DAY", originalEnv.participant],
    ["LIFECYCLE_AI_ANONYMOUS_MAX_REQUESTS_PER_DAY", originalEnv.anonymous],
    ["LIFECYCLE_AI_PROVIDER", originalEnv.provider],
    ["GEMINI_API_KEY", originalEnv.key],
    ["LIFECYCLE_AI_MAX_RETRIES", originalEnv.retries],
  ];
  for (const [name, value] of entries) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
}

function providerConfig(overrides: Partial<LifecycleAiConfig> = {}): LifecycleAiConfig {
  return {
    provider: "gemini",
    geminiApiKey: "test-key-not-live",
    geminiModel: "gemini-3.5-flash-lite",
    timeoutMs: 1000,
    maxOutputTokens: 64,
    diagnosticsEnabled: false,
    maxRetries: 1,
    maxPromptChars: 24_000,
    maxConversationHistoryTurns: 8,
    maxConversationTurnChars: 800,
    maxDraftExcerptChars: 4_000,
    maxSourceContextChars: 6_000,
    maxRequestsPerMinute: 10,
    maxRequestsPerDay: 200,
    duplicateRequestWindowMs: 4_000,
    externalMaxAttemptsPerDay: 500,
    externalMaxUsdPerDay: 2,
    externalMaxAttemptsPerParticipantPerDay: 30,
    anonymousMaxRequestsPerDay: 2_000,
    ...overrides,
  };
}

function geminiText(status: number, usage?: Record<string, number>) {
  return new Response(
    JSON.stringify({
      candidates: [{ content: { parts: [{ text: "Section: seoTitle\nRivers need shade" }] } }],
      ...(usage ? { usageMetadata: usage } : {}),
    }),
    { status },
  );
}

describe("HU-AI-06B assistant analytics and shared limits", () => {
  afterEach(() => {
    globalThis.fetch = originalFetch;
    restoreEnv();
    resetAssistantOperationalStoreForTests();
    setEvaluationTransportLedger(null);
    setFindAuthUserByIdForTests(null);
    resetLifecycleAiProviderForTests();
    setAssistantOperationalStoreModeForTests("memory");
  });

  it("distinguishes missing usage metadata from a recorded zero estimate", async () => {
    setAssistantOperationalStoreModeForTests("memory");
    assert.equal(await readAssistantEstimatedNanoUsd(), null);
    await recordAssistantLogicalRequest({
      anonymous: false,
      success: true,
      category: "GEMINI_GENERATIVE",
      surface: "blog",
      operation: "regenerate_section",
      locale: "en",
      moduleIds: ["blog"],
      path: "generative",
      knowledgeGap: false,
      clarification: false,
      restricted: false,
      providerError: false,
      validationFailure: false,
      fallback: "none",
      intentionalDeterministic: false,
      serverDurationMs: 10,
      providerDurationMs: 0,
      providerDurationReports: 0,
      transportAttempts: 1,
      transportRetries: 0,
      inputTokens: 0,
      inputTokenReports: 0,
      outputTokens: 0,
      outputTokenReports: 0,
      thinkingTokens: 0,
      thinkingTokenReports: 0,
      usageMetadataReports: 0,
      policyVersion: "1.0.0",
      corpusVersion: "hu-platform-knowledge-1.3.1",
      contractVersion: null,
    });
    assert.equal(await readAssistantEstimatedNanoUsd(), null);
    await recordAssistantLogicalRequest({
      anonymous: false,
      success: true,
      category: "GEMINI_GENERATIVE",
      surface: "blog",
      operation: "regenerate_section",
      locale: "en",
      moduleIds: ["blog"],
      path: "generative",
      knowledgeGap: false,
      clarification: false,
      restricted: false,
      providerError: false,
      validationFailure: false,
      fallback: "none",
      intentionalDeterministic: false,
      serverDurationMs: 10,
      providerDurationMs: 0,
      providerDurationReports: 1,
      transportAttempts: 1,
      transportRetries: 0,
      inputTokens: 0,
      inputTokenReports: 1,
      outputTokens: 0,
      outputTokenReports: 1,
      thinkingTokens: 0,
      thinkingTokenReports: 1,
      usageMetadataReports: 1,
      policyVersion: "1.0.0",
      corpusVersion: "hu-platform-knowledge-1.3.1",
      contractVersion: null,
    });
    assert.equal(await readAssistantEstimatedNanoUsd(), 0);
  });

  it("counts one logical request across modules and keeps missing tokens unknown", async () => {
    setAssistantOperationalStoreModeForTests("memory");
    await recordAssistantLogicalRequest({
      anonymous: true,
      success: true,
      category: "NATIVE_KNOWLEDGE",
      surface: "platform",
      operation: "answer_question",
      locale: "ar",
      moduleIds: ["blog", "membership", "blog"],
      path: "native",
      knowledgeGap: false,
      clarification: false,
      restricted: false,
      providerError: false,
      validationFailure: false,
      fallback: "none",
      intentionalDeterministic: false,
      serverDurationMs: 40,
      providerDurationMs: 0,
      providerDurationReports: 0,
      transportAttempts: 0,
      transportRetries: 0,
      inputTokens: 0,
      inputTokenReports: 0,
      outputTokens: 0,
      outputTokenReports: 0,
      thinkingTokens: 0,
      thinkingTokenReports: 0,
      usageMetadataReports: 0,
      policyVersion: "1.0.0",
      corpusVersion: "hu-platform-knowledge-1.3.1",
      contractVersion: null,
    });
    await recordAssistantLogicalRequest({
      anonymous: false,
      success: true,
      category: "GEMINI_GENERATIVE",
      surface: "blog",
      operation: "regenerate_section",
      locale: "en",
      moduleIds: ["blog"],
      path: "generative",
      knowledgeGap: false,
      clarification: false,
      restricted: false,
      providerError: false,
      validationFailure: false,
      fallback: "none",
      intentionalDeterministic: false,
      serverDurationMs: 80,
      providerDurationMs: 50,
      providerDurationReports: 1,
      transportAttempts: 2,
      transportRetries: 1,
      inputTokens: 0,
      inputTokenReports: 1,
      outputTokens: 4,
      outputTokenReports: 1,
      thinkingTokens: 2,
      thinkingTokenReports: 1,
      usageMetadataReports: 1,
      policyVersion: "1.0.0",
      corpusVersion: "hu-platform-knowledge-1.3.1",
      contractVersion: null,
    });

    const report = await loadAssistantAnalyticsReport("today");
    assert.equal(report.logicalRequests, 2);
    assert.equal(report.anonymousRequests, 1);
    assert.equal(report.authenticatedRequests, 1);
    assert.equal(report.moduleUsage.reduce((sum, row) => sum + row.count, 0), 3);
    assert.notEqual(report.moduleUsage.reduce((sum, row) => sum + row.count, 0), report.logicalRequests);
    assert.equal(report.inputTokens, 0);
    assert.equal(report.inputTokenReports, 1);
    assert.equal(report.outputTokens, 4);
    assert.equal(report.thinkingTokens, 2);
    assert.equal(report.usageMetadataReports, 1);
    assert.equal(report.transportAttempts, 2);
    assert.equal(report.transportRetries, 1);
    assert.equal(report.externalGeminiRequests, 1);
    assert.equal(
      report.estimatedUsd,
      nanoUsdToUsd(nanoUsdFromReportedTokens({ inputTokens: 0, outputTokens: 4, thinkingTokens: 2 })),
    );
    assert.equal(report.nativeResolutionRate, 1);
    const stored = JSON.stringify(readAssistantAnalyticsDaysForTests());
    assert.equal(stored.includes("SECRET-QUESTION"), false);
    assert.equal(stored.includes("participant"), false);
    assert.equal(stored.includes("@"), false);
  });

  it("does not record synthetic evaluation or let an analytics failure block a native answer", async () => {
    setAssistantOperationalStoreModeForTests("memory");
    const ledger = {
      beforeHttpAttempt() {},
      afterHttpAttempt() {},
      maxAttemptsForRequest: () => 1,
      noteLiveTransport() {},
      stopped: false,
      stopReason: null,
      transportAttempts: 0,
      reservedUsd: 0,
    } satisfies EvaluationTransportLedger;
    setEvaluationTransportLedger(ledger);
    assert.ok(currentEvaluationLedger());
    await recordAssistantLogicalRequest({
      anonymous: false,
      success: true,
      category: "GEMINI_GENERAL",
      surface: "platform",
      operation: "answer_question",
      locale: "en",
      moduleIds: [],
      path: "supplementary",
      knowledgeGap: false,
      clarification: false,
      restricted: false,
      providerError: false,
      validationFailure: false,
      fallback: "none",
      intentionalDeterministic: false,
      serverDurationMs: 1,
      providerDurationMs: 1,
      providerDurationReports: 1,
      transportAttempts: 1,
      transportRetries: 0,
      inputTokens: 9,
      inputTokenReports: 1,
      outputTokens: 9,
      outputTokenReports: 1,
      thinkingTokens: 0,
      thinkingTokenReports: 1,
      usageMetadataReports: 1,
      policyVersion: "1.0.0",
      corpusVersion: "hu-platform-knowledge-1.3.1",
      contractVersion: "1.1.0",
    });
    assert.equal((await loadAssistantAnalyticsReport("today")).logicalRequests, 0);
    setEvaluationTransportLedger(null);

    setAssistantAnalyticsWritesFailForTests(true);
    const answer = await requestHumanityUnionAssistantAssist(
      { participantId: "" },
      {
        surfaceId: "platform",
        pagePath: "/blog",
        operation: "answer_question",
        instructions: "What is the Humanity Union blog?",
      },
    );
    assert.equal(answer.autoPublished, false);
    assert.ok((answer.suggestions[0]?.suggestedText.length ?? 0) > 0);
  });

  it("reserves each external attempt, including a retry, for both Gemini paths", async () => {
    setAssistantOperationalStoreModeForTests("memory");
    process.env.LIFECYCLE_AI_EXTERNAL_MAX_ATTEMPTS_PER_DAY = "3";
    process.env.LIFECYCLE_AI_EXTERNAL_MAX_ATTEMPTS_PER_PARTICIPANT_PER_DAY = "2";
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      if (calls === 1) return new Response(JSON.stringify({ error: { message: "busy" } }), { status: 503 });
      return geminiText(200, { promptTokenCount: 11, candidatesTokenCount: 0, thoughtsTokenCount: 3 });
    }) as typeof fetch;

    const observation = createAssistantTransportObservation();
    const provider = new GeminiLifecycleAiProvider(providerConfig());
    const request = {
      initiativeId: "platform",
      stageId: null,
      stageLabel: "Assistant",
      operation: "answer_question" as const,
      participantDisplayName: "Amina",
      initiativeTitle: "Platform",
      presentationMode: "author_workspace",
      availableSourceLabels: [],
      sourceContextSummary: "",
      prompt: { systemPrompt: "policy", userPrompt: "question" },
      externalBudgetSubject: "participant-06b",
      transportObservation: observation,
    };
    await provider.assistWithRetries(request);
    assert.equal(observation.attempts, 2);
    assert.equal(observation.retries, 1);
    assert.equal(observation.inputTokens, 11);
    assert.equal(observation.outputTokenReports, 1);
    assert.equal(observation.outputTokens, 0);
    assert.equal(observation.thinkingTokens, 3);

    await assert.rejects(
      () => provider.completeText({ ...request, presentationMode: "external_assistance" }),
      (error: unknown) => error instanceof LifecycleAiError && error.code === "budget_exceeded",
    );
    assert.equal(calls, 2);
    const consumption = await readAssistantLimitConsumption();
    assert.equal(consumption?.attempts, 2);

    const parallel = await Promise.all([
      reserveAssistantExternalAttempt({ subject: "other-06b", promptChars: 40, maxOutputTokens: 32 }),
      reserveAssistantExternalAttempt({ subject: "other-06b", promptChars: 40, maxOutputTokens: 32 }),
    ]);
    assert.equal(parallel.filter((item) => item === "reserved").length, 1);
  });

  it("falls back to deterministic authoring when the shared budget or provider fails", async () => {
    setAssistantOperationalStoreModeForTests("memory");
    enableBlogMemoryPersistenceForTests();
    await upsertBlogCapabilityGrant({
      participantId: "author-06b",
      capabilities: ["author"],
      updatedAt: "2026-11-27T00:00:00.000Z",
    });
    process.env.LIFECYCLE_AI_PROVIDER = "gemini";
    process.env.GEMINI_API_KEY = "test-key-not-live";
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      return new Response(JSON.stringify({ error: { message: "down" } }), { status: 503 });
    }) as typeof fetch;

    const failed = await requestHumanityUnionAssistantAssist(
      { participantId: "author-06b", displayName: "Author", role: "member" },
      {
        surfaceId: "blog",
        pagePath: "/workspace/publishing/new",
        operation: "regenerate_section",
        targetSectionId: "seoTitle",
        publicationLanguage: "en",
        currentDraftExcerpt:
          "title: Shared title\noriginalLanguage: en\ncontent:\nRivers need shade so fish can migrate past the dam.",
        instructions: "Suggest an SEO title",
      },
    );
    assert.equal(failed.providerId, "deterministic");
    assert.equal(failed.autoPublished, false);
    assert.match(failed.suggestions[0]?.suggestedText ?? "", /Rivers need shade|Shared title/i);
    const callsAfterProviderFailure = calls;
    assert.ok(callsAfterProviderFailure >= 1);

    setAssistantBudgetUnavailableForTests(true);
    let unavailableCalls = 0;
    globalThis.fetch = (async () => {
      unavailableCalls += 1;
      return geminiText(200);
    }) as typeof fetch;
    const closed = await requestHumanityUnionAssistantAssist(
      { participantId: "author-06b", displayName: "Author", role: "member" },
      {
        surfaceId: "blog",
        pagePath: "/workspace/publishing/new",
        operation: "regenerate_section",
        targetSectionId: "seoTitle",
        publicationLanguage: "en",
        currentDraftExcerpt:
          "title: Shared title\noriginalLanguage: en\ncontent:\nRivers need shade so fish can migrate past the dam.",
        instructions: "Suggest an SEO title",
      },
    );
    assert.equal(closed.providerId, "deterministic");
    assert.equal(unavailableCalls, 0);
    await new Promise((resolve) => setTimeout(resolve, 30));

    const report = await loadAssistantAnalyticsReport("today");
    assert.ok((report.providerFailureFallbacks ?? 0) >= 1);
    assert.ok((report.budgetLimitFallbacks ?? 0) >= 1);
    assert.equal(report.intentionalDeterministic, 0);
  });

  it("keeps diagnostics administrator-only and free of secrets", async () => {
    setAssistantOperationalStoreModeForTests("memory");
    process.env.GEMINI_API_KEY = "zz-secret-gemini-key-06b";
    setFindAuthUserByIdForTests(async () => ({
      userId: "member-06b",
      email: "member@example.test",
      passwordHash: "x",
      displayName: "Member",
      role: "member",
      status: "active",
      memberId: "member-06b",
      emailVerificationStatus: "verified",
      createdAt: "2026-11-27T00:00:00.000Z",
      updatedAt: "2026-11-27T00:00:00.000Z",
    } satisfies AuthUserRecord));
    await assert.rejects(
      () => getAssistantDiagnosticsAdminView({ actorUserId: "member-06b" }),
      (error: unknown) => error instanceof AdministrationForbiddenError,
    );

    setFindAuthUserByIdForTests(async () => ({
      userId: "admin-06b",
      email: "admin@example.test",
      passwordHash: "x",
      displayName: "Admin",
      role: "admin",
      status: "active",
      memberId: "admin-06b",
      emailVerificationStatus: "verified",
      createdAt: "2026-11-27T00:00:00.000Z",
      updatedAt: "2026-11-27T00:00:00.000Z",
    } satisfies AuthUserRecord));
    const view = await getAssistantDiagnosticsAdminView({ actorUserId: "admin-06b" });
    const serialized = JSON.stringify(view);
    assert.equal(serialized.includes("zz-secret-gemini-key-06b"), false);
    assert.equal(serialized.includes("passwordHash"), false);
    assert.equal(serialized.includes("participant:"), false);
    assert.equal(view.corpusVersion, "hu-platform-knowledge-1.3.1");
    assert.equal(view.policy.version, "1.0.0");
    assert.equal(view.localization.published, false);
    assert.ok(view.modules.length > 0);
    assert.equal(view.limits.globalAttemptsPerDay, 500);
    assert.equal(view.limits.estimatedUsdPerDay, 2);
    assert.equal(view.limits.participantAttemptsPerDay, 30);

    const store = readFileSync(
      new URL("../../../src/modules/lifecycle-ai/assistant-operational-store.ts", import.meta.url),
      "utf8",
    );
    const analytics = readFileSync(
      new URL("../../../src/modules/lifecycle-ai/assistant-analytics.ts", import.meta.url),
      "utf8",
    );
    assert.equal(store.includes("translation.config"), false);
    assert.equal(analytics.includes("thin-gemini-transport"), false);
    assert.equal(analytics.includes("currentEvaluationLedger"), true);
  });
});
