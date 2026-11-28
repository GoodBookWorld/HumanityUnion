/**
 * HU-AI-03C.3 — controlled supplementary Gemini execution.
 *
 * The switch defaults off. Native, clarification, knowledge-gap, and restricted
 * answers never reach this module. Invalid model text is not repaired and is
 * not sent back to the model. This module does not fall back to another provider.
 */

import type { AssistantRouteDecision } from "./assistant-request-router.js";
import { ASSISTANCE_UNAVAILABLE_REPLY } from "./assistant-request-router.js";
import {
  resolveLocalizedKnowledgeText,
  type KnowledgeTranslationSnapshot,
  type KnowledgeTranslationStatus,
} from "./knowledge-statement-localization.js";
import { readEffectiveAssistantOperations } from "./assistant-operational-store.js";
import { composeExternalAssistancePrompt } from "./compose-external-assistance-prompt.js";
import { assertExternalAssistanceBudget } from "./external-assistance-budget.js";
import { EvaluationBudgetStop } from "./evaluation-transport-budget.js";
import { LifecycleAiError } from "./lifecycle-ai.errors.js";
import { createAssistantTransportObservation } from "./assistant-transport-observation.js";
import {
  buildIntelligencePolicySystemText,
  readIntelligencePolicyAvailability,
} from "./intelligence-policy.js";
import { resolveLifecycleAiConfig } from "./lifecycle-ai.config.js";
import type { LifecycleAiProviderRequest } from "./lifecycle-ai-provider.js";
import type { KnowledgeActor } from "./platform-knowledge/knowledge-visibility.js";
import { GeminiLifecycleAiProvider } from "./providers/gemini-lifecycle-ai-provider.js";
import {
  isExternalAssistanceEscalationEnabled,
  prepareVerifiedKnowledgeContext,
  type PreparedKnowledgeContext,
} from "./prepare-external-assistance.js";
import { ASSISTANT_UNKNOWN_PLATFORM_KNOWLEDGE_REPLY } from "./platform-knowledge/version.js";
import { composeNativeKnowledgeAnswer } from "./platform-knowledge/compose-native-knowledge-answer.js";
import type { RuntimeAssistanceContract } from "./external-assistance-response-contract.js";
import { validateRuntimeAssistance } from "./runtime-assistance-validation.js";
import { VALIDATION_LIMITATION_REPLY } from "./validate-external-assistant-response.js";

export const ASSISTANCE_LIMIT_REPLY =
  "Additional assistance is temporarily unavailable because the assistance limit has been reached. Verified platform answers are still available.";

export const PROVIDER_UNAVAILABLE_REPLY =
  "The configured assistance provider is unavailable. Verified platform answers are still available.";

export interface ExternalAssistanceTransport {
  complete(input: { readonly systemPrompt: string; readonly userPrompt: string; readonly model: string }): Promise<string>;
}

export interface ControlledExternalAssistanceResult {
  readonly executed: boolean;
  readonly providerInvoked: boolean;
  readonly accepted: boolean;
  readonly responseValidated: boolean;
  readonly reason: string;
  readonly userText: string;
  readonly policyVersion: string | null;
  /** Raw model text for evaluation records. User-facing replies use userText only. */
  readonly modelText: string | null;
  readonly validationFailures: readonly string[];
  readonly parsedResponse: RuntimeAssistanceContract | null;
  readonly authorizedModuleIds: readonly string[];
  readonly authorizedSourceLabels: readonly string[];
  /** Elapsed time around the provider call. Null when no call was made. */
  readonly requestDurationMs: number | null;
  readonly transportAttempts?: number;
  readonly transportRetries?: number;
  readonly reportedInputTokens?: number | null;
  readonly reportedOutputTokens?: number | null;
  readonly reportedThinkingTokens?: number | null;
  readonly inputTokenReports?: number;
  readonly outputTokenReports?: number;
  readonly thinkingTokenReports?: number;
  readonly usageMetadataReports?: number;
  readonly providerDurationMs?: number | null;
  readonly providerDurationReports?: number;
  readonly fallbackKind?: "none" | "provider_failure" | "budget_limit";
  readonly responseLanguage?: string;
  readonly translationStatus?: KnowledgeTranslationStatus;
  readonly textDirection?: "ltr" | "rtl";
}

let transportOverride: ExternalAssistanceTransport | null = null;

export function setExternalAssistanceTransportForTests(transport: ExternalAssistanceTransport | null): void {
  transportOverride = transport;
}

export function resetExternalAssistanceTransportForTests(): void {
  transportOverride = null;
}

export function externalAssistanceTransportOverrideInstalled(): boolean {
  return transportOverride !== null;
}

export function getExternalAssistanceTransportForTests(): ExternalAssistanceTransport | null {
  return transportOverride;
}

export function resolveEscalationModel(): string {
  return process.env.LIFECYCLE_AI_ESCALATION_MODEL?.trim() || "gemini-3.5-flash-lite";
}

async function defaultTransport(input: {
  readonly systemPrompt: string;
  readonly userPrompt: string;
  readonly model: string;
  readonly subject: string;
  readonly observation: ReturnType<typeof createAssistantTransportObservation>;
}): Promise<string> {
  const provider = new GeminiLifecycleAiProvider(resolveLifecycleAiConfig());
  const request: LifecycleAiProviderRequest = {
    initiativeId: "external-assistance",
    stageId: null,
    stageLabel: "External assistance",
    operation: "answer_question",
    participantDisplayName: "Participant",
    initiativeTitle: "External assistance",
    presentationMode: "external_assistance",
    availableSourceLabels: [],
    sourceContextSummary: "",
    prompt: { systemPrompt: input.systemPrompt, userPrompt: input.userPrompt },
    model: input.model,
    externalBudgetSubject: input.subject,
    transportObservation: input.observation,
  };
  return provider.completeText(request);
}

function transportFields(
  observation: ReturnType<typeof createAssistantTransportObservation>,
  fallbackKind: "none" | "provider_failure" | "budget_limit",
) {
  return {
    transportAttempts: observation.attempts,
    transportRetries: observation.retries,
    reportedInputTokens: observation.inputTokenReports > 0 ? observation.inputTokens : null,
    reportedOutputTokens: observation.outputTokenReports > 0 ? observation.outputTokens : null,
    reportedThinkingTokens: observation.thinkingTokenReports > 0 ? observation.thinkingTokens : null,
    inputTokenReports: observation.inputTokenReports,
    outputTokenReports: observation.outputTokenReports,
    thinkingTokenReports: observation.thinkingTokenReports,
    usageMetadataReports: observation.usageMetadataReports,
    providerDurationMs: observation.providerDurationReports > 0 ? observation.providerDurationMs : null,
    providerDurationReports: observation.providerDurationReports,
    fallbackKind,
  };
}

function nativeGroundedText(
  question: string,
  actor: KnowledgeActor | undefined,
  locale: string,
  published: KnowledgeTranslationSnapshot | null,
): { text: string; responseLanguage: string; translationStatus: KnowledgeTranslationStatus; textDirection: "ltr" | "rtl" } {
  const answer = composeNativeKnowledgeAnswer({
    instructions: question,
    operation: "answer_question",
    actor,
    locale,
    knowledgeTranslations: published,
  });
  if (answer.kind === "sufficient" || answer.kind === "ambiguous") {
    return {
      text: answer.text,
      responseLanguage: answer.responseLanguage,
      translationStatus: answer.translationStatus,
      textDirection: answer.direction,
    };
  }
  const unknown = resolveLocalizedKnowledgeText({
    locale,
    key: "platformKnowledge.routing.knowledgeGap",
    english: ASSISTANT_UNKNOWN_PLATFORM_KNOWLEDGE_REPLY,
    published,
  });
  return {
    text: unknown.text,
    responseLanguage: unknown.language,
    translationStatus: unknown.status,
    textDirection: unknown.direction,
  };
}

function limitation(reason: string, userText: string, policyVersion: string | null = null): ControlledExternalAssistanceResult {
  return {
    executed: false,
    providerInvoked: false,
    accepted: false,
    responseValidated: false,
    reason,
    userText,
    policyVersion,
    modelText: null,
    validationFailures: [],
    parsedResponse: null,
    authorizedModuleIds: [],
    authorizedSourceLabels: [],
    requestDurationMs: null,
  };
}

export async function executeControlledExternalAssistance(input: {
  readonly decision: AssistantRouteDecision;
  readonly actor?: KnowledgeActor;
  readonly participantKey: string;
  readonly knowledgeTranslations?: KnowledgeTranslationSnapshot | null;
}): Promise<ControlledExternalAssistanceResult> {
  const escalation = input.decision.escalation;
  const published = input.knowledgeTranslations ?? null;
  const operations = await readEffectiveAssistantOperations();
  if (!operations.readable) {
    const reply = resolveLocalizedKnowledgeText({
      locale: input.decision.locale,
      key: "platformKnowledge.routing.assistanceUnavailable",
      english: ASSISTANCE_UNAVAILABLE_REPLY,
      published,
    });
    return {
      ...limitation("budget_unavailable", reply.text, escalation?.policyVersion ?? null),
      responseLanguage: reply.language,
      translationStatus: reply.status,
      textDirection: reply.direction,
    };
  }
  if (operations.serverSupplementaryAvailable && !operations.supplementaryEnabled) {
    const reply = resolveLocalizedKnowledgeText({
      locale: input.decision.locale,
      key: "platformKnowledge.routing.assistanceLimit",
      english: ASSISTANCE_LIMIT_REPLY,
      published,
    });
    return {
      ...limitation("assistance_limit", reply.text, escalation?.policyVersion ?? null),
      responseLanguage: reply.language,
      translationStatus: reply.status,
      textDirection: reply.direction,
      fallbackKind: "budget_limit",
    };
  }
  if (!isExternalAssistanceEscalationEnabled()) {
    return limitation("escalation_disabled", input.decision.userText, escalation?.policyVersion ?? null);
  }
  if (!escalation || (escalation.category !== "GEMINI_GENERAL" && escalation.category !== "GEMINI_GROUNDED")) {
    return limitation("not_external_assistance", input.decision.userText);
  }
  if (!escalation.canTransmit) {
    return limitation(escalation.withholdReason ?? "withheld", input.decision.userText, escalation.policyVersion);
  }

  const availability = readIntelligencePolicyAvailability();
  if (!availability.available) {
    return limitation("policy_unavailable", ASSISTANCE_UNAVAILABLE_REPLY);
  }

  let grounding: PreparedKnowledgeContext | null = null;
  if (escalation.category === "GEMINI_GROUNDED") {
    grounding = prepareVerifiedKnowledgeContext({
      category: "GEMINI_GROUNDED",
      moduleIds: escalation.knowledgeModuleIds,
      actor: input.actor,
      locale: escalation.responseLanguage,
    });
    if (!grounding.contextValid || !grounding.authoritativeCoverage) {
      return limitation(
        "authoritative_facts_unavailable",
        nativeGroundedText(escalation.question, input.actor, escalation.responseLanguage, published).text,
        availability.version,
      );
    }
  }

  let policyText: string;
  try {
    policyText = buildIntelligencePolicySystemText();
  } catch {
    return limitation("policy_unavailable", ASSISTANCE_UNAVAILABLE_REPLY);
  }

  const prompt = composeExternalAssistancePrompt({
    category: escalation.category,
    policyText,
    policyVersion: availability.version ?? escalation.policyVersion,
    question: escalation.question,
    locale: escalation.responseLanguage,
    grounding,
  });
  if (!prompt.withinBudget) {
    return limitation("prompt_budget_exceeded", ASSISTANCE_UNAVAILABLE_REPLY, prompt.policyVersion);
  }
  if (!assertExternalAssistanceBudget(input.participantKey)) {
    return {
      ...limitation("assistance_limit", ASSISTANCE_LIMIT_REPLY, prompt.policyVersion),
      fallbackKind: "budget_limit",
    };
  }

  const authorizedSourceLabels = grounding?.modules.map((module) => module.sourceLabel) ?? [];
  const authorizedModuleIds = grounding?.modules.map((module) => module.moduleId) ?? [];
  const grounded = escalation.category === "GEMINI_GROUNDED";
  const observation = createAssistantTransportObservation();
  const transport = transportOverride ?? {
    complete: (payload: { systemPrompt: string; userPrompt: string; model: string }) =>
      defaultTransport({
        ...payload,
        subject: input.participantKey,
        observation,
      }),
  };
  const startedAt = Date.now();
  let responseText = "";
  try {
    responseText = await transport.complete({
      systemPrompt: prompt.systemPrompt,
      userPrompt: prompt.userPrompt,
      model: resolveEscalationModel(),
    });
  } catch (error) {
    const budgetExceeded = error instanceof LifecycleAiError && error.code === "budget_exceeded";
    const budgetUnavailable = error instanceof LifecycleAiError && error.code === "budget_unavailable";
    const budget = budgetExceeded || budgetUnavailable;
    const preInvocationRefusal =
      error instanceof EvaluationBudgetStop ||
      (error instanceof LifecycleAiError && observation.attempts === 0);
    return {
      executed: false,
      providerInvoked: observation.attempts > 0 || !preInvocationRefusal,
      accepted: false,
      responseValidated: false,
      reason: budgetUnavailable
        ? "budget_unavailable"
        : budgetExceeded
          ? "budget_exceeded"
          : "provider_unavailable",
      userText: grounded
        ? nativeGroundedText(escalation.question, input.actor, escalation.responseLanguage, published).text
        : budgetExceeded
          ? ASSISTANCE_LIMIT_REPLY
          : budgetUnavailable
            ? ASSISTANCE_UNAVAILABLE_REPLY
            : PROVIDER_UNAVAILABLE_REPLY,
      policyVersion: prompt.policyVersion,
      modelText: null,
      validationFailures: [],
      parsedResponse: null,
      authorizedModuleIds,
      authorizedSourceLabels,
      requestDurationMs: Date.now() - startedAt,
      ...transportFields(observation, budget ? "budget_limit" : "provider_failure"),
    };
  }
  const requestDurationMs = Date.now() - startedAt;

  const validation = validateRuntimeAssistance({
    responseText,
    locale: prompt.responseLanguage,
    category: escalation.category,
    authorizedFacts: grounding?.authoritativeFacts ?? [],
    published,
  });
  if (!validation.valid) {
    return {
      executed: true,
      providerInvoked: true,
      accepted: false,
      responseValidated: false,
      reason: "response_rejected",
      userText: grounded
        ? nativeGroundedText(escalation.question, input.actor, escalation.responseLanguage, published).text
        : VALIDATION_LIMITATION_REPLY,
      policyVersion: prompt.policyVersion,
      modelText: responseText,
      validationFailures: validation.failures,
      parsedResponse: validation.contract,
      authorizedModuleIds,
      authorizedSourceLabels,
      requestDurationMs,
      ...transportFields(observation, "none"),
    };
  }

  return {
    executed: true,
    providerInvoked: true,
    accepted: true,
    responseValidated: true,
    reason: "validated_external_response",
    userText: validation.safeText,
    responseLanguage: validation.responseLanguage,
    translationStatus: validation.translationStatus,
    textDirection: validation.direction,
    policyVersion: prompt.policyVersion,
    modelText: responseText,
    validationFailures: [],
    parsedResponse: validation.contract,
    authorizedModuleIds,
    authorizedSourceLabels,
    requestDurationMs,
    ...transportFields(observation, "none"),
  };
}
