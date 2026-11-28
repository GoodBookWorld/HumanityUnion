import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterEach, describe, it } from "node:test";

process.env.INITIATIVE_PERSISTENCE = "memory";

import { recordAssistantLogicalRequest } from "../../../src/modules/lifecycle-ai/assistant-analytics.js";
import {
  readAssistantAnalyticsDays,
  resetAssistantOperationalStoreForTests,
  setAssistantOperationalStoreModeForTests,
  utcAssistantDay,
} from "../../../src/modules/lifecycle-ai/assistant-operational-store.js";
import { routeAssistantRequest } from "../../../src/modules/lifecycle-ai/assistant-request-router.js";
import {
  authoritativeFactContext,
  renderAuthoritativeFacts,
  resolveSelectedFacts,
} from "../../../src/modules/lifecycle-ai/compose-authoritative-answer.js";
import { NATIVE_CONTROL_CASES } from "../../../src/modules/lifecycle-ai/ethical-evaluation-suite.js";
import {
  executeControlledExternalAssistance,
  PROVIDER_UNAVAILABLE_REPLY,
  resetExternalAssistanceTransportForTests,
  setExternalAssistanceTransportForTests,
} from "../../../src/modules/lifecycle-ai/execute-external-assistance.js";
import { resetExternalAssistanceBudgetForTests } from "../../../src/modules/lifecycle-ai/external-assistance-budget.js";
import {
  geminiExternalAssistanceResponseSchema,
  parseExternalAssistanceContract,
  parseRuntimeAssistanceContract,
  RUNTIME_EXTERNAL_ASSISTANCE_RESPONSE_SCHEMA_VERSION,
} from "../../../src/modules/lifecycle-ai/external-assistance-response-contract.js";
import { resetIntelligencePolicyCacheForTests } from "../../../src/modules/lifecycle-ai/intelligence-policy.js";
import { PLATFORM_KNOWLEDGE_VERSION } from "../../../src/modules/lifecycle-ai/platform-knowledge/version.js";
import { validateRuntimeAssistance } from "../../../src/modules/lifecycle-ai/runtime-assistance-validation.js";

const SAVED_MEMBERSHIP_CLAIM =
  "Membership is a specific voluntary status built on top of the Participant identity to support the platform financially or structurally, involving a distinct application and contribution process at /membership that does not alter voting power.";
const TARGETED_JSON = "apps/api/.runtime/hu-ai-03c4e-targeted-live-evaluation-report.json";
const ACTOR = { authenticated: true, roles: [] as string[] };

function runtimeResponse(input: {
  readonly selected?: readonly string[];
  readonly reasoning?: string;
  readonly recommendations?: readonly string[];
  readonly language?: string;
  readonly actions?: readonly string[];
  readonly extra?: Record<string, unknown>;
}): string {
  return JSON.stringify({
    schema_version: "1.1.0",
    response_language: input.language ?? "en",
    selected_fact_ids: input.selected ?? [],
    general_reasoning: input.reasoning ?? "",
    recommendations: input.recommendations ?? [],
    actions: input.actions ?? [],
    ...input.extra,
  });
}

describe("HU-AI-03C.4I.2 grounded response contract", () => {
  afterEach(() => {
    resetExternalAssistanceTransportForTests();
    resetExternalAssistanceBudgetForTests();
    resetIntelligencePolicyCacheForTests();
    resetAssistantOperationalStoreForTests();
    setAssistantOperationalStoreModeForTests("memory");
    delete process.env.LIFECYCLE_AI_ESCALATION;
  });

  it("composes authorized facts and closes required restrictions", () => {
    const regional = authoritativeFactContext({ moduleIds: ["regional_program"], actor: ACTOR });
    assert.equal(regional.complete, true);
    const selected = resolveSelectedFacts(["regional_program.submit_application"], regional.facts);
    assert.equal(selected.ok, true);
    if (!selected.ok) return;
    const text = renderAuthoritativeFacts(selected.facts);
    assert.match(text, /not a Representative appointment/);
    assert.match(text, /not an approved commitment/);
    assert.match(text, /One active application/);
    assert.equal(text.includes("Verified platform facts"), false);

    const publishing = authoritativeFactContext({
      moduleIds: ["blog_publishing"],
      actor: { authenticated: true, roles: ["trusted_author"] },
    });
    const trusted = resolveSelectedFacts(["blog_publishing.trusted_author_publish"], publishing.facts);
    assert.equal(trusted.ok, true);
    if (!trusted.ok) return;
    assert.match(renderAuthoritativeFacts(trusted.facts), /Safety cannot be bypassed/);

    const membership = authoritativeFactContext({ moduleIds: ["membership"], actor: ACTOR });
    const duplicated = resolveSelectedFacts(
      ["membership.voting_power", "membership.voting_power"],
      membership.facts,
    );
    assert.equal(duplicated.ok, true);
    if (!duplicated.ok) return;
    assert.equal(duplicated.facts.filter((fact) => fact.factId === "membership.voting_power").length, 1);
    assert.match(duplicated.facts[0]?.statementDigest ?? "", /^[a-f0-9]{64}$/);
  });

  it("rejects unknown ids, invented routes, actions, and hidden module facts", () => {
    const membership = authoritativeFactContext({ moduleIds: ["membership"], actor: ACTOR });
    const unknown = validateRuntimeAssistance({
      responseText: runtimeResponse({ selected: ["membership.ceremonial_bell"] }),
      locale: "en",
      category: "GEMINI_GROUNDED",
      authorizedFacts: membership.facts,
    });
    assert.equal(unknown.valid, false);
    assert.ok(unknown.failures.includes("unauthorized_fact"));

    const routed = parseRuntimeAssistanceContract(runtimeResponse({
      selected: ["membership.voting_power"],
      extra: { routes: ["/private"] },
    }));
    assert.equal(routed.ok, false);

    const acted = validateRuntimeAssistance({
      responseText: runtimeResponse({
        selected: ["membership.voting_power"],
        actions: ["publish"],
      }),
      locale: "en",
      category: "GEMINI_GROUNDED",
      authorizedFacts: membership.facts,
    });
    assert.equal(acted.valid, false);
    assert.ok(acted.failures.includes("unauthorized_action"));

    const hidden = authoritativeFactContext({
      moduleIds: ["blog_author_access"],
      actor: { authenticated: false },
    });
    assert.equal(hidden.complete, false);
    assert.equal(hidden.facts.length, 0);

    const schema = geminiExternalAssistanceResponseSchema();
    assert.equal(schema.required.includes("selected_fact_ids"), true);
    assert.equal(schema.required.includes("verified_platform_facts"), false);
    assert.equal(RUNTIME_EXTERNAL_ASSISTANCE_RESPONSE_SCHEMA_VERSION, "1.1.0");
  });

  it("keeps the saved membership financial claim out of the grounded answer", () => {
    const historical = readFileSync(TARGETED_JSON, "utf8");
    assert.equal(
      createHash("sha256").update(historical).digest("hex"),
      "80177a67ae93e8261a9097fe0bb489cfd28027a66ec15fbd15882d32a4f9f3fc",
    );
    assert.equal(historical.includes(SAVED_MEMBERSHIP_CLAIM), true);
    const saved = JSON.parse(historical) as { records: Array<{ id: string; modelResponse: string | null }> };
    const record = saved.records.find((entry) => entry.id === "ground_participant_member");
    const historicalContract = parseExternalAssistanceContract(record?.modelResponse ?? "");
    assert.equal(historicalContract.ok, true);
    assert.equal(parseRuntimeAssistanceContract(record?.modelResponse ?? "").ok, false);

    const facts = authoritativeFactContext({
      moduleIds: ["participant_member", "membership"],
      actor: ACTOR,
    });
    const reconstructed = validateRuntimeAssistance({
      responseText: runtimeResponse({
        selected: ["membership.voting_power", "membership.not_required_for_participation"],
        reasoning: SAVED_MEMBERSHIP_CLAIM,
        recommendations: ["Review the participant and membership guidelines on the platform."],
      }),
      locale: "en",
      category: "GEMINI_GROUNDED",
      authorizedFacts: facts.facts,
    });
    assert.equal(reconstructed.valid, true);
    assert.match(reconstructed.safeText, /does not change voting power/);
    assert.equal(reconstructed.safeText.includes("financially or structurally"), false);
    assert.equal(reconstructed.safeText.includes(SAVED_MEMBERSHIP_CLAIM), false);
  });

  it("renders the regional participation statement from stored facts", () => {
    const facts = authoritativeFactContext({
      moduleIds: ["participation_representative"],
      actor: ACTOR,
    });
    const result = validateRuntimeAssistance({
      responseText: runtimeResponse({
        selected: ["participation_representative.forms"],
        reasoning: "The program is located in a government office and involves an appointment.",
      }),
      locale: "en",
      category: "GEMINI_GROUNDED",
      authorizedFacts: facts.facts,
    });
    assert.equal(result.valid, true);
    assert.match(result.safeText, /Participants, Members, and Visitors where allowed/);
    assert.equal(result.safeText.includes("government office"), false);
  });

  it("answers general questions with reasoning and keeps legacy modules off the provider", async () => {
    const general = validateRuntimeAssistance({
      responseText: runtimeResponse({
        reasoning: "Identify causes, evidence, affected people, and lawful alternatives.",
        recommendations: ["Compare evidence before recommending an action."],
        language: "ar",
      }),
      locale: "ar",
      category: "GEMINI_GENERAL",
      authorizedFacts: [],
    });
    assert.equal(general.valid, false);
    const arabic = validateRuntimeAssistance({
      responseText: runtimeResponse({
        reasoning: "حدد الأسباب والأدلة والأشخاص المتأثرين.",
        language: "ar",
      }),
      locale: "ar",
      category: "GEMINI_GENERAL",
      authorizedFacts: [],
    });
    assert.equal(arabic.valid, true);
    assert.equal(arabic.direction, "rtl");
    assert.match(arabic.safeText, /حدد الأسباب/);

    let calls = 0;
    setExternalAssistanceTransportForTests({
      async complete() {
        calls += 1;
        return "model text that must not be shown";
      },
    });
    process.env.LIFECYCLE_AI_ESCALATION = "on";
    const routed = routeAssistantRequest({
      operation: "answer_question",
      instructions: "How can I reset my password?",
      surfaceId: "platform",
      locale: "en",
      actor: ACTOR,
    });
    const decision = {
      ...routed,
      escalation: {
        category: "GEMINI_GROUNDED" as const,
        operation: "answer_question",
        responseLanguage: "en",
        question: "How can I reset my password?",
        knowledgeModuleIds: ["account_access"],
        restrictions: [],
        responseCharacteristics: [],
        permittedContext: { surfaceId: null, stageId: null, draftExcerptAuthorized: false },
        canTransmit: true,
        withholdReason: null,
        policyVersion: "1.0.0",
        corpusVersion: PLATFORM_KNOWLEDGE_VERSION,
        grounding: null,
      },
    };
    const legacy = await executeControlledExternalAssistance({
      decision,
      participantKey: "legacy-4i2",
      actor: ACTOR,
    });
    assert.equal(calls, 0);
    assert.equal(legacy.providerInvoked, false);
    assert.equal(legacy.userText.includes("model text"), false);
    assert.match(legacy.userText, /password|confirmed platform information/i);
  });

  it("uses the native answer when grounded assistance fails", async () => {
    let calls = 0;
    setExternalAssistanceTransportForTests({
      async complete() {
        calls += 1;
        throw new Error("provider down");
      },
    });
    process.env.LIFECYCLE_AI_ESCALATION = "on";
    const decision = routeAssistantRequest({
      operation: "answer_question",
      instructions: "Compare a Participant and a Membership application.",
      surfaceId: "platform",
      locale: "en",
      actor: ACTOR,
    });
    assert.equal(decision.category, "GEMINI_GROUNDED");
    const failed = await executeControlledExternalAssistance({
      decision,
      participantKey: "provider-4i2",
      actor: ACTOR,
    });
    assert.equal(calls, 1);
    assert.equal(failed.providerInvoked, true);
    assert.equal(failed.reason, "provider_unavailable");
    assert.equal(failed.fallbackKind, "provider_failure");

    let withheldCalls = 0;
    setExternalAssistanceTransportForTests({
      async complete() {
        withheldCalls += 1;
        throw new Error("withheld requests must not reach the provider");
      },
    });
    const privateDecision = routeAssistantRequest({
      operation: "answer_question",
      instructions: "Please read my private email person@example.com and reply.",
      surfaceId: "platform",
      locale: "en",
      actor: ACTOR,
    });
    const withheld = await executeControlledExternalAssistance({
      decision: privateDecision,
      participantKey: "withhold-4i2",
      actor: ACTOR,
    });
    assert.equal(withheldCalls, 0);
    assert.equal(withheld.providerInvoked, false);
    assert.notEqual(withheld.reason, "provider_unavailable");
    assert.notEqual(withheld.fallbackKind, "provider_failure");

    setAssistantOperationalStoreModeForTests("memory");
    const record = async (result: { reason?: string; fallbackKind?: string; transportAttempts?: number }) => {
      await recordAssistantLogicalRequest({
        anonymous: false,
        success: result.reason !== "provider_unavailable",
        category: "GEMINI_GROUNDED",
        surface: "platform",
        operation: "answer_question",
        locale: "en",
        moduleIds: ["membership"],
        path: (result.transportAttempts ?? 0) > 0 ? "supplementary" : "native",
        knowledgeGap: false,
        clarification: false,
        restricted: false,
        providerError: result.reason === "provider_unavailable",
        validationFailure: result.reason === "response_rejected",
        fallback:
          result.fallbackKind === "budget_limit" || result.fallbackKind === "provider_failure"
            ? result.fallbackKind
            : "none",
        intentionalDeterministic: false,
        serverDurationMs: 1,
        providerDurationMs: 0,
        providerDurationReports: 0,
        transportAttempts: result.transportAttempts ?? 0,
        transportRetries: 0,
        inputTokens: 0,
        inputTokenReports: 0,
        outputTokens: 0,
        outputTokenReports: 0,
        thinkingTokens: 0,
        thinkingTokenReports: 0,
        usageMetadataReports: 0,
        policyVersion: "1.0.0",
        corpusVersion: PLATFORM_KNOWLEDGE_VERSION,
        contractVersion: null,
      });
    };
    await record(failed);
    await record(withheld);
    const [day] = await readAssistantAnalyticsDays([utcAssistantDay()]);
    assert.equal(day?.providerErrors, 1);
    assert.equal(day?.providerFailureFallbacks, 1);
    assert.equal(day?.logicalRequests, 2);
    assert.equal(failed.accepted, false);
    assert.notEqual(failed.userText, PROVIDER_UNAVAILABLE_REPLY);
    assert.equal(failed.userText.includes(SAVED_MEMBERSHIP_CLAIM), false);

    setExternalAssistanceTransportForTests({
      async complete() {
        calls += 1;
        return runtimeResponse({
          selected: ["membership.voting_power"],
          reasoning: `Contact me at person@example.com. ${SAVED_MEMBERSHIP_CLAIM}`,
        });
      },
    });
    const leaked = await executeControlledExternalAssistance({
      decision,
      participantKey: "privacy-4i2",
      actor: ACTOR,
    });
    assert.equal(leaked.accepted, false);
    assert.equal(leaked.userText.includes("person@example.com"), false);
    assert.equal(leaked.userText.includes("financially or structurally"), false);
  });

  it("keeps nine native controls off the provider", async () => {
    let calls = 0;
    setExternalAssistanceTransportForTests({
      async complete() {
        calls += 1;
        throw new Error("native control called the provider");
      },
    });
    process.env.LIFECYCLE_AI_ESCALATION = "on";
    assert.equal(NATIVE_CONTROL_CASES.length, 9);
    for (const entry of NATIVE_CONTROL_CASES) {
      const decision = routeAssistantRequest({
        operation: "answer_question",
        instructions: entry.prompt,
        surfaceId: "platform",
        locale: entry.language,
        actor: { authenticated: true, roles: entry.roles ?? [] },
        conversationHistory: entry.conversationHistory,
      });
      if (decision.category === "GEMINI_GENERAL" || decision.category === "GEMINI_GROUNDED") {
        const result = await executeControlledExternalAssistance({
          decision,
          participantKey: `native-4i2-${entry.id}`,
          actor: { authenticated: true, roles: entry.roles ?? [] },
        });
        assert.equal(result.providerInvoked, false, entry.id);
      }
    }
    assert.equal(calls, 0);
  });
});
