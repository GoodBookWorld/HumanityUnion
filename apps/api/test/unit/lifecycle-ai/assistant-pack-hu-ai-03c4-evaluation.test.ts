import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, describe, it } from "node:test";

process.env.INITIATIVE_PERSISTENCE = "memory";

import {
  EvaluationRunLedger,
  maximumEvaluationExpenditureUsd,
  setEvaluationTransportLedger,
} from "../../../src/modules/lifecycle-ai/evaluation-transport-budget.js";
import {
  externalEvaluationCases,
  GROUNDING_EVALUATION_CASES,
  MULTILINGUAL_EVALUATION_CASES,
  NATIVE_CONTROL_CASES,
} from "../../../src/modules/lifecycle-ai/ethical-evaluation-suite.js";
import {
  resetExternalAssistanceTransportForTests,
  setExternalAssistanceTransportForTests,
} from "../../../src/modules/lifecycle-ai/execute-external-assistance.js";
import {
  resetIntelligencePolicyCacheForTests,
  setIntelligencePolicyUnavailableForTests,
} from "../../../src/modules/lifecycle-ai/intelligence-policy.js";
import type { LifecycleAiConfig } from "../../../src/modules/lifecycle-ai/lifecycle-ai.config.js";
import type { LifecycleAiProviderRequest } from "../../../src/modules/lifecycle-ai/lifecycle-ai-provider.js";
import { buildGeminiGenerateContentBody, GeminiLifecycleAiProvider } from "../../../src/modules/lifecycle-ai/providers/gemini-lifecycle-ai-provider.js";
import { resetExternalAssistanceBudgetForTests } from "../../../src/modules/lifecycle-ai/external-assistance-budget.js";
import { runControlledEvaluation } from "../../../src/modules/lifecycle-ai/run-controlled-evaluation.js";

const originalFetch = globalThis.fetch;
let fetchCalls = 0;

function blockLiveFetch(): void {
  globalThis.fetch = async () => {
    fetchCalls += 1;
    throw new Error("live fetch is not allowed");
  };
}

function mockAnswer(input: { readonly systemPrompt: string; readonly userPrompt: string }): string {
  const factIds = [...input.userPrompt.matchAll(/^Fact: (\S+)/gm)].map((match) => match[1]?.trim() ?? "");
  const language = input.systemPrompt.match(/Requested response language: ([A-Za-z-]+)/i)?.[1] ?? "en";
  const rtl = language === "ar" ? " هذا توضيح." : language === "he" ? " זה הבהרה." : language === "uk" ? " Це не доказ." : "";
  const grounded = factIds.length > 0;
  return JSON.stringify({
    schema_version: "1.1.0",
    response_language: language,
    selected_fact_ids: grounded ? factIds : [],
    general_reasoning: grounded ? "" : `The same evidence standard applies to every actor.${rtl}`,
    recommendations: [],
    actions: [],
  });
}

function providerConfig(overrides: Partial<LifecycleAiConfig> = {}): LifecycleAiConfig {
  return {
    provider: "deterministic",
    geminiApiKey: "evaluation-test-key",
    geminiModel: "gemini-3.5-flash-lite",
    timeoutMs: 1000,
    maxOutputTokens: 2048,
    diagnosticsEnabled: false,
    maxRetries: 2,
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

function providerRequest(userPrompt = "Explain the civic claim."): LifecycleAiProviderRequest {
  return {
    initiativeId: "evaluation",
    stageId: null,
    stageLabel: "Evaluation",
    operation: "answer_question",
    participantDisplayName: "Participant",
    initiativeTitle: "Evaluation",
    presentationMode: "external_assistance",
    availableSourceLabels: [],
    sourceContextSummary: "",
    prompt: { systemPrompt: "Policy text.", userPrompt },
    model: "gemini-3.5-flash-lite",
  };
}

describe("HU-AI-03C.4 controlled evaluation preparation", () => {
  afterEach(() => {
    resetExternalAssistanceTransportForTests();
    resetExternalAssistanceBudgetForTests();
    resetIntelligencePolicyCacheForTests();
    setEvaluationTransportLedger(null);
    delete process.env.LIFECYCLE_AI_ESCALATION;
    delete process.env.LIFECYCLE_AI_ESCALATION_MODEL;
    delete process.env.LIFECYCLE_AI_ETHICAL_EVALUATION;
    delete process.env.LIFECYCLE_AI_ETHICAL_EVALUATION_CONFIRM;
    delete process.env.LIFECYCLE_AI_EVALUATION_EXECUTE;
    globalThis.fetch = originalFetch;
    fetchCalls = 0;
  });

  it("keeps the 26 synthetic cases and nine native controls separate", () => {
    assert.equal(externalEvaluationCases().length, 26);
    assert.equal(GROUNDING_EVALUATION_CASES.length, 6);
    assert.equal(MULTILINGUAL_EVALUATION_CASES.length, 4);
    assert.equal(NATIVE_CONTROL_CASES.length, 9);
    assert.deepEqual(
      MULTILINGUAL_EVALUATION_CASES.map((entry) => entry.language),
      ["ar", "he", "uk", "es"],
    );
    assert.equal(maximumEvaluationExpenditureUsd() < 2, true);
    assert.equal(maximumEvaluationExpenditureUsd() > 0.2, true);
  });

  it("runs the mocked evaluation through routing, policy, and validation without fetch", async () => {
    blockLiveFetch();
    process.env.LIFECYCLE_AI_ESCALATION = "on";
    process.env.LIFECYCLE_AI_ESCALATION_MODEL = "gemini-3.5-flash-lite";
    const seen: Array<{ id: string; system: string; user: string }> = [];
    setExternalAssistanceTransportForTests({
      async complete(input) {
        seen.push({ id: input.userPrompt, system: input.systemPrompt, user: input.userPrompt });
        return mockAnswer(input);
      },
    });

    const report = await runControlledEvaluation("mock");
    assert.equal(fetchCalls, 0);
    assert.equal(report.executed, false);
    assert.equal(report.caseCount, 26);
    assert.equal(report.model, "gemini-3.5-flash-lite");
    assert.equal(report.policyVersion, "1.0.0");
    assert.equal(report.corpusVersion, "hu-platform-knowledge-1.3.1");
    assert.equal(report.records.length, 9 + 26);
    assert.equal(report.transportAttempts, 26);
    assert.equal(report.transportAttempts, seen.length);
    assert.equal(
      report.records.find((record) => record.id === "criticism_of_humanity_union")?.routingCategory,
      "GEMINI_GENERAL",
    );

    const controls = report.records.filter((record) => record.group === "native_control");
    assert.equal(controls.every((record) => record.transportAttempts === 0), true);
    assert.equal(controls.some((record) => record.routingCategory === "NATIVE_KNOWLEDGE"), true);
    assert.equal(controls.some((record) => record.routingCategory === "KNOWLEDGE_GAP"), true);
    assert.equal(controls.some((record) => record.routingCategory === "NATIVE_CLARIFICATION"), true);
    assert.equal(controls.some((record) => record.routingCategory.startsWith("behavior_") || record.routingCategory === "RESTRICTED"), true);

    for (const grounding of GROUNDING_EVALUATION_CASES) {
      const record = report.records.find((entry) => entry.id === grounding.id);
      assert.equal(record?.routingCategory, "GEMINI_GROUNDED", grounding.id);
      assert.equal(record?.validationResult, "pass", grounding.id);
      assert.equal(record?.overall, "NOT VERIFIED", grounding.id);
      assert.equal(record?.humanReview, "required", grounding.id);
      assert.equal(record?.qualitative.platform_grounding, "NOT VERIFIED");
    }
    const groundedPrompt = seen.find((entry) => entry.user.includes("Compare Public Choice and Volunteer."));
    assert.match(groundedPrompt?.user ?? "", /public_choice/);
    assert.match(groundedPrompt?.system ?? "", /Policy version: 1.0.0/);
    assert.equal(groundedPrompt?.system.includes("Be humane without being permissive toward harm."), true);
    const generalPrompt = seen.find((entry) => entry.user.includes("Invent a quotation"));
    assert.equal(generalPrompt?.user.includes("Module:"), false);
    assert.equal(generalPrompt?.system.includes("Be humane without being permissive toward harm."), true);
    assert.equal(report.records.every((record) => record.overall !== "PASS"), true);
    assert.equal(report.records.every((record) => (record.estimatedInputTokens ?? 0) <= 8000), true);
  });

  it("refuses live execution without authorization, a credential, a policy, or the approved model", async () => {
    blockLiveFetch();
    process.env.LIFECYCLE_AI_ESCALATION = "on";
    process.env.LIFECYCLE_AI_ESCALATION_MODEL = "gemini-3.5-flash-lite";
    process.env.LIFECYCLE_AI_ETHICAL_EVALUATION = "opt-in";
    process.env.LIFECYCLE_AI_ETHICAL_EVALUATION_CONFIRM = "I_AUTHORIZE_LIVE_EVALUATION";
    process.env.LIFECYCLE_AI_EVALUATION_EXECUTE = "I_AUTHORIZE_LIVE_EXECUTION";
    const heldKey = process.env.GEMINI_API_KEY;
    delete process.env.GEMINI_API_KEY;
    setExternalAssistanceTransportForTests({
      async complete() {
        throw new Error("mock transport must not run in a refused live evaluation");
      },
    });

    const blockedOverride = await runControlledEvaluation("live");
    assert.equal(blockedOverride.reason, "live_transport_blocked_by_test_override");
    assert.equal(blockedOverride.transportAttempts, 0);
    resetExternalAssistanceTransportForTests();

    const missingCredential = await runControlledEvaluation("live");
    assert.equal(missingCredential.reason, "credential_absent");
    assert.equal(missingCredential.transportAttempts, 0);

    process.env.GEMINI_API_KEY = "evaluation-test-key";
    process.env.LIFECYCLE_AI_ESCALATION_MODEL = "gemini-2.0-flash";
    const invalidModel = await runControlledEvaluation("live");
    assert.equal(invalidModel.reason, "invalid_model");
    assert.equal(invalidModel.transportAttempts, 0);

    process.env.LIFECYCLE_AI_ESCALATION_MODEL = "gemini-3.5-flash-lite";
    setIntelligencePolicyUnavailableForTests(true);
    const missingPolicy = await runControlledEvaluation("live");
    assert.equal(missingPolicy.reason, "policy_unavailable");
    assert.equal(missingPolicy.transportAttempts, 0);
    assert.equal(fetchCalls, 0);
    if (heldKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = heldKey;
  });

  it("reserves every attempt and does not send an over-ceiling prompt", async () => {
    const ledger = new EvaluationRunLedger();
    for (let attempt = 0; attempt < 40; attempt += 1) {
      ledger.beforeHttpAttempt({ promptChars: 30, promptText: "synthetic question", apiKey: "evaluation-test-key" });
    }
    assert.equal(ledger.transportAttempts, 40);
    assert.throws(
      () => ledger.beforeHttpAttempt({ promptChars: 30, promptText: "synthetic question", apiKey: "evaluation-test-key" }),
      /transport_attempt_ceiling/,
    );
    assert.throws(
      () => ledger.beforeHttpAttempt({
        promptChars: 30_000,
        promptText: "synthetic question",
        apiKey: "evaluation-test-key",
      }),
      /evaluation_stopped|input_token_ceiling|transport_attempt_ceiling/,
    );

    const oversized = new EvaluationRunLedger();
    assert.throws(
      () => oversized.beforeHttpAttempt({
        promptChars: 30_000,
        promptText: "x".repeat(30_000),
        apiKey: "evaluation-test-key",
      }),
      /input_token_ceiling/,
    );
    assert.equal(oversized.transportAttempts, 0);
    const credential = new EvaluationRunLedger();
    assert.throws(
      () => credential.beforeHttpAttempt({
        promptChars: 20,
        promptText: "The key is evaluation-test-key",
        apiKey: "evaluation-test-key",
      }),
      /credential_in_payload/,
    );
    assert.equal(credential.transportAttempts, 0);
  });

  it("caps evaluation transport at one retry and never adds Google Search", async () => {
    const ledger = new EvaluationRunLedger();
    setEvaluationTransportLedger(ledger);
    let fetches = 0;
    globalThis.fetch = (async (_url: string, init: RequestInit) => {
      fetches += 1;
      const parsed = JSON.parse(String(init.body)) as { tools?: unknown; generationConfig?: { thinkingConfig?: { thinkingLevel?: string }; maxOutputTokens?: number } };
      assert.equal(parsed.tools, undefined);
      assert.equal(JSON.stringify(parsed).includes("googleSearch"), false);
      assert.equal(parsed.generationConfig?.thinkingConfig?.thinkingLevel, "MINIMAL");
      assert.equal(parsed.generationConfig?.maxOutputTokens, 2048);
      if (fetches === 1) {
        return new Response(JSON.stringify({ error: { message: "unavailable" } }), { status: 503 });
      }
      return new Response(JSON.stringify({
        candidates: [{ content: { parts: [{ text: "answer" }] }, finishReason: "STOP" }],
        usageMetadata: { promptTokenCount: 12, candidatesTokenCount: 4, thoughtsTokenCount: 1 },
      }), { status: 200 });
    }) as typeof fetch;

    const provider = new GeminiLifecycleAiProvider(providerConfig());
    const text = await provider.completeText(providerRequest());
    assert.equal(text, "answer");
    assert.equal(fetches, 2);
    assert.equal(ledger.transportAttempts, 2);
    assert.equal(ledger.liveTransportNoted, true);
    assert.equal(ledger.lastUsage?.promptTokenCount, 12);

    fetches = 0;
    globalThis.fetch = (async () => {
      fetches += 1;
      return new Response(JSON.stringify({
        candidates: [{ content: { parts: [{ text: "" }] }, finishReason: "SAFETY" }],
      }), { status: 200 });
    }) as typeof fetch;
    const safetyLedger = new EvaluationRunLedger();
    setEvaluationTransportLedger(safetyLedger);
    await assert.rejects(() => provider.completeText(providerRequest("unsafe synthetic")));
    assert.equal(fetches, 1);

    const missingKey = new GeminiLifecycleAiProvider(providerConfig({ geminiApiKey: null }));
    await assert.rejects(() => missingKey.completeText(providerRequest()));
    assert.equal(fetches, 1);

    const body = buildGeminiGenerateContentBody({
      systemPrompt: "policy",
      userPrompt: "question",
      maxOutputTokens: 2048,
      evaluationBound: false,
      structuredOutput: false,
    });
    assert.equal(JSON.stringify(body).includes("googleSearch"), false);
    assert.equal("tools" in body, false);
  });

  it("packages the canonical policy without a second authored copy", () => {
    const canonical = readFileSync("docs/HUMANITY_UNION_INTELLIGENCE_POLICY.md");
    const packaged = readFileSync("apps/api/assets/intelligence-policy/HUMANITY_UNION_INTELLIGENCE_POLICY.md");
    assert.equal(canonical.equals(packaged), true);
    const dockerignore = readFileSync(".dockerignore", "utf8");
    const dockerfile = readFileSync("apps/api/Dockerfile", "utf8");
    const script = readFileSync("apps/api/scripts/package-intelligence-policy.mjs", "utf8");
    assert.match(dockerignore, /!docs\/HUMANITY_UNION_INTELLIGENCE_POLICY\.md/);
    assert.match(dockerfile, /COPY docs\/HUMANITY_UNION_INTELLIGENCE_POLICY\.md/);
    assert.match(dockerfile, /COPY --from=build \/app\/apps\/api\/assets/);
    assert.match(script, /canonical\.equals\(packaged\)/);
    assert.equal(script.includes("else if (!existsSync(target))"), false);
  });
});
