import { randomUUID } from "node:crypto";

import type {
  HumanityUnionAssistantAssistResult,
  HumanityUnionAssistantConversationTurn,
  HumanityUnionAssistantSessionContext,
  HumanityUnionAssistantSurfaceId,
  InitiativeLifecycleAiAssistOperation,
  InitiativeLifecycleStageId,
  LifecycleAiProviderDiagnostics,
} from "@hu/types";
import {
  HUMANITY_UNION_ASSISTANT_PRODUCT_NAME,
  HUMANITY_UNION_ASSISTANT_SESSION_HISTORY_POLICY,
  INITIATIVE_LIFECYCLE_AI_ASSIST_OPERATIONS,
  isHumanityUnionAssistantSurfaceId,
} from "@hu/types";

import {
  buildAssistantCommunityIntelligenceContext,
  buildEmptyAssistantCommunityContext,
  checkDraftSimilarity,
  formatCommunityIntelligenceForAssistantPrompt,
  instructionsRequestCommunityIntelligence,
} from "../community-intelligence/index.js";
import { findPetitionWorkingDraft } from "../initiative-petition-drafts/petition-working-draft.repository.js";
import type { PetitionWorkingDraft } from "../initiative-petition-drafts/petition-working-draft.types.js";
import type { RequestIdentity } from "../initiatives/identity/request-identity.types.js";
import { isInitiativeOwnedBy } from "../initiatives/initiative-ownership.js";
import { getInitiativeById } from "../initiatives/initiative.store.js";
import { buildInitiativeLifecycleStageProjection } from "../initiatives/initiative-lifecycle-stage-projection.service.js";
import { assertAiPromptSafe } from "../lifecycle-safety/lifecycle-safety.service.js";
import {
  LifecycleSafetyNeedsReviewError,
  LifecycleSafetyRejectedError,
} from "../lifecycle-safety/lifecycle-safety.errors.js";
import { AuthenticationRequiredError } from "../auth/auth.errors.js";
import { resolveParticipantLanguageContext } from "../language/participant-language-context.js";
import { DEFAULT_PLATFORM_LANGUAGE, normalizeLanguageCode } from "@hu/types";

import {
  resolveAssistantSpecialization,
  surfaceIdFromLifecycleStage,
} from "./assistant-specialization.js";
import { canCreateBlogDraft, resolveBlogCapabilities } from "../blog/blog-permissions.js";
import { assignBlogAuthoringSuggestions } from "./blog-authoring-content.js";
import { selectBoundedDraftExcerpt } from "./bound-draft-excerpt.js";
import {
  BLOG_PUBLICATION_AUTHORING_OPS,
  blogAuthoringInstructionBlock,
  buildBlogAuthoringSourceContext,
  isBlogPublicationAuthoringPath,
  publicationLanguageFromExcerpt,
  readAuthoringPublicationLanguage,
} from "./blog-authoring-assistant.js";
import {
  boundConversationHistory,
  enforcePromptBudget,
  estimatePromptChars,
  estimatePromptTokens,
  logPromptSizeInDevelopment,
  truncateText,
} from "./assistant-context-optimizer.js";
import { resolveAssistantPromptVersions } from "./assistant-prompt-versions.js";
import { recordAssistantUsageMetric } from "./assistant-usage-metrics.js";
import { recordAssistantLogicalRequest, recordAssistantRateLimitRejection } from "./assistant-analytics.js";
import {
  consumeAssistantAnonymousRequest,
  readEffectiveAssistantOperations,
} from "./assistant-operational-store.js";
import { loadPublishedKnowledgeTranslations } from "./knowledge-statement-localization.js";
import { createAssistantTransportObservation } from "./assistant-transport-observation.js";
import { RUNTIME_EXTERNAL_ASSISTANCE_RESPONSE_SCHEMA_VERSION } from "./external-assistance-response-contract.js";
import {
  assertLifecycleAuthoringTarget,
  assignLifecycleAuthoringSuggestions,
  buildLifecycleAiPrompt,
} from "./build-lifecycle-ai-prompt.js";
import {
  buildLifecycleAiProviderContext,
  formatPetitionWorkingDraftExcerpt,
} from "./build-lifecycle-ai-provider-context.js";
import { resolveAssistantBehaviorGuard } from "./assistant-behavior-guards.js";
import { normalizeAssistantDraftId } from "./assistant-draft-id.js";
import {
  ASSISTANT_SAFETY_POLICY_SUMMARY,
  HUMANITY_UNION_PRINCIPLES,
  PLATFORM_KNOWLEDGE_TOPIC_LABELS,
  retrievePlatformKnowledge,
} from "./platform-ai-knowledge.js";
import { operationLabel, operationsForCapabilities } from "./lifecycle-ai-stage-instructions.js";
import { resolveLifecycleAiConfig } from "./lifecycle-ai.config.js";
import { LifecycleAiError } from "./lifecycle-ai.errors.js";
import {
  anonymousAssistantAssistAllowed,
  anonymousAssistantSessionAllowed,
  assistantRetrievalHint,
  resolveAssistantPageContext,
} from "./assistant-page-context.js";
import { routeAssistantRequest } from "./assistant-request-router.js";
import { executeControlledExternalAssistance } from "./execute-external-assistance.js";
import { INTELLIGENCE_POLICY_VERSION } from "./intelligence-policy.js";
import { ASSISTANT_UNKNOWN_PLATFORM_KNOWLEDGE_REPLY, PLATFORM_KNOWLEDGE_VERSION } from "./platform-knowledge/version.js";
import { recordAssistantRoutingDiagnostic } from "./assistant-routing-metrics.js";
import { PLATFORM_KNOWLEDGE_MODULES } from "./platform-knowledge/catalog.js";
import { isKnowledgeModuleVisible } from "./platform-knowledge/knowledge-visibility.js";
import { composeNativeKnowledgeAnswer, isPedagogicalGuidanceQuestion } from "./platform-knowledge/compose-native-knowledge-answer.js";
import { isExternalAssistanceEscalationEnabled } from "./prepare-external-assistance.js";
import { resolveLifecycleAiProvider } from "./resolve-lifecycle-ai-provider.js";
import { DeterministicLifecycleAiProvider } from "./providers/deterministic-lifecycle-ai-provider.js";
import { GeminiLifecycleAiProvider } from "./providers/gemini-lifecycle-ai-provider.js";

export interface PlatformAssistantSessionQuery {
  readonly surfaceId: HumanityUnionAssistantSurfaceId;
  readonly initiativeId?: string;
  readonly stageId?: InitiativeLifecycleStageId;
  readonly pagePath?: string;
}

export interface PlatformAssistantAssistBody {
  readonly surfaceId: HumanityUnionAssistantSurfaceId;
  readonly operation: InitiativeLifecycleAiAssistOperation;
  readonly initiativeId?: string;
  readonly stageId?: InitiativeLifecycleStageId;
  readonly pagePath?: string;
  readonly instructions?: string;
  readonly targetSectionId?: string;
  readonly currentDraftExcerpt?: string;
  readonly publicationLanguage?: string;
  readonly conversationHistory?: readonly HumanityUnionAssistantConversationTurn[];
  /**
   * HU-LC-05C.4B.2 — optional independent Petition working draft. The server
   * loads it (steward only) and its stored content replaces `currentDraftExcerpt`.
   */
  readonly draftId?: string;
}

/**
 * Draft operations available for a server-loaded Petition working draft. The
 * Petition stage without a draftId keeps its existing (generate-only) set.
 */
const PETITION_WORKING_DRAFT_OPERATIONS: readonly InitiativeLifecycleAiAssistOperation[] = [
  "generate_draft",
  "improve_wording",
  "regenerate_section",
  "identify_missing_information",
];

/**
 * Loads the selected Petition working draft for an Assistant request, or null
 * when no draftId was supplied. Petition surface only; steward of the named
 * Initiative only; the draft must belong to exactly that Initiative.
 */
async function resolveAssistantPetitionWorkingDraft(
  identity: RequestIdentity,
  body: PlatformAssistantAssistBody,
  surfaceId: HumanityUnionAssistantSurfaceId,
): Promise<PetitionWorkingDraft | null> {
  if (body.draftId === undefined || body.draftId === null) {
    return null;
  }

  const draftId = normalizeAssistantDraftId(body.draftId);
  const initiativeId = body.initiativeId?.trim() || "";

  if (!draftId) {
    throw new LifecycleAiError("bad_request", "draftId must be a non-empty string.");
  }

  if (surfaceId !== "petition" || (body.stageId !== undefined && body.stageId !== "petition")) {
    throw new LifecycleAiError("bad_request", "draftId is supported only for Petition drafts.");
  }

  if (!initiativeId) {
    throw new LifecycleAiError("bad_request", "initiativeId is required with draftId.");
  }

  const initiative = getInitiativeById(initiativeId);

  if (!initiative) {
    throw new LifecycleAiError("not_found", "Initiative not found.");
  }

  if (!isInitiativeOwnedBy(initiative, identity)) {
    throw new LifecycleAiError(
      "forbidden",
      "Only the Initiative steward may use a Petition draft.",
    );
  }

  const draft = await findPetitionWorkingDraft(initiativeId, draftId);

  if (!draft) {
    throw new LifecycleAiError("not_found", "Petition draft not found.");
  }

  return draft;
}

function isAssistOperation(value: unknown): value is InitiativeLifecycleAiAssistOperation {
  return (
    typeof value === "string" &&
    (INITIATIVE_LIFECYCLE_AI_ASSIST_OPERATIONS as readonly string[]).includes(value)
  );
}

function buildDiagnostics(input: {
  readonly activeProviderId: string;
  readonly knowledge?: {
    readonly platformKnowledgeVersion: string;
    readonly moduleIds: readonly string[];
  };
  readonly promptVersions?: readonly string[];
  readonly estimatedPromptChars?: number;
  readonly estimatedPromptTokens?: number;
  readonly retryCount?: number;
  readonly responseDurationMs?: number;
  readonly surfaceId?: string;
  readonly presentationMode?: string;
  readonly conversationHistoryTurns?: number;
  readonly routeCategory?: string;
  readonly routeReasonCode?: string;
  readonly routeLocale?: string;
}): LifecycleAiProviderDiagnostics | undefined {
  const config = resolveLifecycleAiConfig();
  if (!config.diagnosticsEnabled) {
    return undefined;
  }

  return {
    configuredProvider: config.provider,
    activeProviderId: input.activeProviderId,
    providerReady: config.provider === "deterministic" || Boolean(config.geminiApiKey),
    platformKnowledgeVersion: input.knowledge?.platformKnowledgeVersion,
    retrievedKnowledgeModuleIds: input.knowledge?.moduleIds,
    promptVersions: input.promptVersions,
    estimatedPromptChars: input.estimatedPromptChars,
    estimatedPromptTokens: input.estimatedPromptTokens,
    retryCount: input.retryCount,
    responseDurationMs: input.responseDurationMs,
    surfaceId: input.surfaceId,
    presentationMode: input.presentationMode,
    conversationHistoryTurns: input.conversationHistoryTurns,
    routeCategory: input.routeCategory,
    routeReasonCode: input.routeReasonCode,
    routeLocale: input.routeLocale,
  };
}

function firstName(displayName: string): string {
  const trimmed = displayName.trim();
  if (!trimmed) {
    return "there";
  }

  return trimmed.split(/\s+/)[0] ?? trimmed;
}

function publicAssistantTopicLabels(): readonly string[] {
  const anonymous = { authenticated: false as const, roles: [] };
  return Array.from(
    new Set(
      PLATFORM_KNOWLEDGE_MODULES.filter((module) => isKnowledgeModuleVisible(module, anonymous)).map(
        (module) => module.topicLabel,
      ),
    ),
  );
}

function buildGreeting(displayName: string, featureLabel: string): string {
  return `Hello, ${firstName(displayName)}. I can help you with ${featureLabel} or answer questions about Humanity Union.`;
}

function resolveSurfaceId(input: {
  surfaceId?: string;
  stageId?: string;
}): HumanityUnionAssistantSurfaceId {
  if (isHumanityUnionAssistantSurfaceId(input.surfaceId)) {
    return input.surfaceId;
  }

  if (input.stageId && typeof input.stageId === "string") {
    return surfaceIdFromLifecycleStage(input.stageId as InitiativeLifecycleStageId);
  }

  throw new LifecycleAiError("bad_request", "A valid Assistant surfaceId is required.");
}

export async function getHumanityUnionAssistantSessionContext(
  identity: RequestIdentity,
  query: PlatformAssistantSessionQuery,
): Promise<HumanityUnionAssistantSessionContext> {
  const anonymous = !identity.participantId;
  if (anonymous && !anonymousAssistantSessionAllowed(query.pagePath)) {
    throw new AuthenticationRequiredError();
  }
  const pageContext = resolveAssistantPageContext(query.pagePath);
  const surfaceId = resolveSurfaceId(query);
  const specialization = resolveAssistantSpecialization(surfaceId);
  const provider = resolveLifecycleAiProvider();
  const config = resolveLifecycleAiConfig();
  const providerReady = anonymous
    ? false
    : config.provider === "deterministic" || Boolean(config.geminiApiKey);
  const displayName = anonymous ? "" : identity.displayName?.trim() || "Participant";
  const languageContext = await resolveParticipantLanguageContext(identity.participantId);

  const initiativeId: string | null = anonymous ? null : query.initiativeId?.trim() || null;
  let initiativeTitle: string | null = null;
  let stageId = specialization.stageId;
  let stageLabel: string | null = specialization.featureLabel;
  let presentationMode: HumanityUnionAssistantSessionContext["presentationMode"] = null;
  let viewerRole: HumanityUnionAssistantSessionContext["viewerRole"] = identity.participantId
    ? "participant"
    : "guest";
  let availableSourceLabels: readonly string[] = [];
  let allowedOperations = [...specialization.defaultOperations];
  let canApplySuggestionsToDraft = false;
  let sourceContentLanguage: HumanityUnionAssistantSessionContext["sourceContentLanguage"] = null;
  let specializationSummary = specialization.specializationSummary;
  let suggestedQuestions = specialization.suggestedQuestions;
  let pageLabel = specialization.pageLabel;
  let featureLabel = specialization.featureLabel;

  const blogAuthoring =
    !anonymous && surfaceId === "blog" && isBlogPublicationAuthoringPath(query.pagePath);
  if (blogAuthoring) {
    allowedOperations = [...BLOG_PUBLICATION_AUTHORING_OPS];
    canApplySuggestionsToDraft = true;
    presentationMode = "author_workspace";
    stageLabel = "Publication Authoring";
    pageLabel = "Publication editor";
    featureLabel = "Publication Authoring";
    specializationSummary =
      "Suggest title, wording, structure, SEO, and social preview improvements. Author must Apply or Dismiss — Assistant never publishes.";
    suggestedQuestions = [
      "Suggest a clearer title.",
      "Improve clarity and readability.",
      "Suggest structure improvements.",
      "Suggest an SEO title and meta description.",
      "Suggest keywords and topics.",
      "Suggest social preview title and description.",
    ];
  }

  if (initiativeId && !anonymous) {
    const initiative = getInitiativeById(initiativeId);
    if (!initiative) {
      throw new LifecycleAiError("not_found", "Initiative not found.");
    }

    initiativeTitle = initiative.title;
    sourceContentLanguage = normalizeLanguageCode(
      initiative.metadata?.language,
      DEFAULT_PLATFORM_LANGUAGE,
    );
    const projectionStageId =
      query.stageId ?? specialization.stageId ?? ("initiative" as InitiativeLifecycleStageId);

    const projection = await buildInitiativeLifecycleStageProjection({
      initiative,
      stageId: projectionStageId,
      viewerParticipantId: identity.participantId,
    });

    if (projection) {
      stageId = projection.stageId;
      stageLabel = projection.stageLabel;
      presentationMode = projection.presentationMode;
      viewerRole = projection.viewerRole;
      availableSourceLabels =
        projection.presentationMode === "author_workspace"
          ? (
              await buildLifecycleAiProviderContext({
                identity,
                initiative,
                stageId: projection.stageId,
                stageLabel: projection.stageLabel,
                presentationMode: projection.presentationMode,
                operation: "explain",
              })
            ).availableSourceLabels
          : [];

      if (projection.presentationMode === "author_workspace") {
        allowedOperations = Array.from(
          new Set<InitiativeLifecycleAiAssistOperation>([
            ...operationsForCapabilities(projection.aiCapabilities),
            "explain",
            "answer_question",
          ]),
        );
        canApplySuggestionsToDraft = specialization.canApplySuggestionsToDraft;
      } else {
        allowedOperations = ["explain", "answer_question"];
        canApplySuggestionsToDraft = false;
      }
    }
  }

  if (anonymous) {
    allowedOperations = ["explain", "answer_question"];
    canApplySuggestionsToDraft = false;
    viewerRole = "guest";
    initiativeTitle = null;
    availableSourceLabels = [];
    presentationMode = null;
  }

  return {
    assistantName: HUMANITY_UNION_ASSISTANT_PRODUCT_NAME,
    greeting: buildGreeting(displayName || "visitor", featureLabel),
    participantDisplayName: displayName,
    currentPageLabel: pageLabel,
    pageLabelKey: pageContext.labelKey,
    currentFeatureLabel: featureLabel,
    surfaceId,
    initiativeId,
    initiativeTitle,
    stageId,
    stageLabel,
    presentationMode,
    viewerRole,
    specializationSummary,
    suggestedQuestions,
    availableSourceLabels,
    allowedOperations,
    allowedActionLabels: allowedOperations.map(operationLabel),
    humanityUnionPrinciples: HUMANITY_UNION_PRINCIPLES,
    platformKnowledgeTopics: anonymous
      ? publicAssistantTopicLabels()
      : PLATFORM_KNOWLEDGE_TOPIC_LABELS,
    safetyPolicySummary: ASSISTANT_SAFETY_POLICY_SUMMARY,
    sessionHistoryPolicy: HUMANITY_UNION_ASSISTANT_SESSION_HISTORY_POLICY,
    canApplySuggestionsToDraft,
    providerId: provider.providerId,
    providerReady,
    interfaceLanguage: languageContext.interfaceLanguage,
    preferredResponseLanguage: languageContext.preferredReadingLanguage,
    sourceContentLanguage,
    diagnostics: buildDiagnostics({ activeProviderId: provider.providerId, surfaceId }),
  };
}

/**
 * Product policy: configured deterministic mode is not a fallback.
 * Budget-limit and provider-failure fallbacks are recorded separately.
 */
function geminiAssistanceFallback(error: unknown): "budget_limit" | "provider_failure" | null {
  if (!(error instanceof LifecycleAiError)) return "provider_failure";
  if (error.code === "budget_exceeded" || error.code === "budget_unavailable") return "budget_limit";
  if (
    error.code === "timeout" ||
    error.code === "network_failure" ||
    error.code === "unavailable" ||
    error.code === "rate_limited" ||
    error.code === "malformed_response"
  ) {
    return "provider_failure";
  }
  return null;
}

export async function requestHumanityUnionAssistantAssist(
  identity: RequestIdentity,
  body: PlatformAssistantAssistBody,
): Promise<HumanityUnionAssistantAssistResult> {
  const startedAt = Date.now();
  let retryCount = 0;
  let estimatedPromptTokens: number | null = null;
  let safetyRejected = false;
  let activeProviderId = "deterministic";
  let invokedProviderRoute = false;
  let stageForMetrics: string | null = body.stageId ?? null;
  const surfaceIdEarly = isHumanityUnionAssistantSurfaceId(body.surfaceId)
    ? body.surfaceId
    : "workspace";
  let analyticsRecorded = false;
  let routedAnalytics: {
    category: string;
    locale: string;
    moduleIds: readonly string[];
    surface: string;
    operation: string;
    anonymous: boolean;
  } | null = null;

  const recordFailure = (error: unknown) => {
    const code = error instanceof LifecycleAiError ? error.code : "unavailable";
    recordAssistantUsageMetric({
      provider: activeProviderId,
      operation: typeof body.operation === "string" ? body.operation : "unknown",
      stage: stageForMetrics,
      surfaceId: surfaceIdEarly,
      success: false,
      responseDurationMs: Date.now() - startedAt,
      estimatedPromptTokens,
      retryCount,
      safetyRejected: safetyRejected || code === "safety_rejected" || code === "safety_refusal",
      rateLimited: code === "rate_limited",
      errorCode: code,
    });
    if (!analyticsRecorded && routedAnalytics && code !== "rate_limited") {
      analyticsRecorded = true;
      void recordAssistantLogicalRequest({
        anonymous: routedAnalytics.anonymous,
        success: false,
        category: routedAnalytics.category,
        surface: routedAnalytics.surface,
        operation: routedAnalytics.operation,
        locale: routedAnalytics.locale,
        moduleIds: routedAnalytics.moduleIds,
        path: "native",
        knowledgeGap: routedAnalytics.category === "KNOWLEDGE_GAP",
        clarification: routedAnalytics.category === "NATIVE_CLARIFICATION",
        restricted: routedAnalytics.category === "RESTRICTED",
        providerError: code !== "budget_exceeded" && code !== "budget_unavailable",
        validationFailure: false,
        fallback: code === "budget_exceeded" || code === "budget_unavailable" ? "budget_limit" : "provider_failure",
        intentionalDeterministic: false,
        serverDurationMs: Date.now() - startedAt,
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
        policyVersion: INTELLIGENCE_POLICY_VERSION,
        corpusVersion: PLATFORM_KNOWLEDGE_VERSION,
        contractVersion: null,
      });
    }
  };

  try {
    if (!isAssistOperation(body.operation)) {
      throw new LifecycleAiError("bad_request", "Unknown Assistant operation.");
    }
    const anonymous = !identity.participantId;
    if (
      anonymous &&
      !anonymousAssistantAssistAllowed({
        pagePath: body.pagePath,
        operation: body.operation,
        draftId: body.draftId,
        currentDraftExcerpt: body.currentDraftExcerpt,
      })
    ) {
      throw new AuthenticationRequiredError();
    }
    if (anonymous) {
      const admission = await consumeAssistantAnonymousRequest();
      if (admission === "denied") {
        void recordAssistantRateLimitRejection();
        throw new LifecycleAiError("rate_limited", "global anonymous assistant limit");
      }
    }

    const surfaceId = resolveSurfaceId(body);
    const specialization = resolveAssistantSpecialization(surfaceId);
    const displayName = anonymous ? "" : identity.displayName?.trim() || "Participant";
    const config = resolveLifecycleAiConfig();
    const petitionWorkingDraft = await resolveAssistantPetitionWorkingDraft(
      identity,
      body,
      surfaceId,
    );
    const serverDraftExcerpt = petitionWorkingDraft
      ? formatPetitionWorkingDraftExcerpt(petitionWorkingDraft)
      : undefined;

    const behaviorGuard = resolveAssistantBehaviorGuard(body.instructions);
    if (behaviorGuard) {
      activeProviderId = "deterministic";
      const result: HumanityUnionAssistantAssistResult = {
        requestId: randomUUID(),
        surfaceId,
        initiativeId: body.initiativeId?.trim() || null,
        stageId: body.stageId ?? specialization.stageId,
        operation: body.operation,
        generatedAt: new Date().toISOString(),
        suggestions: [
          {
            suggestionId: `${surfaceId}-policy-${behaviorGuard.kind}`,
            targetSectionId: null,
            suggestedText: behaviorGuard.reply,
            provenanceNote: behaviorGuard.provenanceNote,
          },
        ],
        providerId: "deterministic",
        isPlaceholder: false,
        autoApplied: false,
        autoPublished: false,
        outOfScope: behaviorGuard.outOfScope,
        diagnostics: buildDiagnostics({
          activeProviderId: "deterministic",
          promptVersions: resolveAssistantPromptVersions({
            stageId: body.stageId ?? specialization.stageId,
            surfaceId,
          }),
          responseDurationMs: Date.now() - startedAt,
          surfaceId,
          retryCount: 0,
        }),
      };
      recordAssistantUsageMetric({
        provider: "deterministic",
        operation: body.operation,
        stage: result.stageId,
        surfaceId,
        success: true,
        responseDurationMs: Date.now() - startedAt,
        estimatedPromptTokens: 0,
        retryCount: 0,
        safetyRejected: false,
        rateLimited: false,
      });
      recordAssistantRoutingDiagnostic({
        category: behaviorGuard.kind === "out_of_scope" ? "OUT_OF_SCOPE" : "RESTRICTED",
        reasonCode: `behavior_${behaviorGuard.kind}`,
        corpusVersion: PLATFORM_KNOWLEDGE_VERSION,
        locale: "en",
        surfaceId,
        operation: body.operation,
        providerInvoked: false,
        providerFailure: false,
        policyVersion: INTELLIGENCE_POLICY_VERSION,
        escalationPrepared: false,
        privacyRejected: false,
        providerAvailable: true,
      });
      if (!analyticsRecorded) {
        analyticsRecorded = true;
        void recordAssistantLogicalRequest({
          anonymous,
          success: true,
          category: behaviorGuard.kind === "out_of_scope" ? "OUT_OF_SCOPE" : "RESTRICTED",
          surface: surfaceId,
          operation: body.operation,
          locale: "en",
          moduleIds: [],
          path: "native",
          knowledgeGap: false,
          clarification: false,
          restricted: behaviorGuard.kind !== "out_of_scope",
          providerError: false,
          validationFailure: false,
          fallback: "none",
          intentionalDeterministic: false,
          serverDurationMs: Date.now() - startedAt,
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
          policyVersion: INTELLIGENCE_POLICY_VERSION,
          corpusVersion: PLATFORM_KNOWLEDGE_VERSION,
          contractVersion: null,
        });
      }
      return result;
    }

    const safetyText =
      [
        body.instructions,
        petitionWorkingDraft ? serverDraftExcerpt : body.currentDraftExcerpt,
        petitionWorkingDraft?.recipients.join("\n"),
      ]
        .filter(Boolean)
        .join("\n\n") || body.operation;

    try {
      await assertAiPromptSafe({
        initiativeId: body.initiativeId?.trim() || "platform",
        actorParticipantId: identity.participantId,
        prompt: safetyText,
      });
    } catch (error) {
      if (
        error instanceof LifecycleSafetyRejectedError ||
        error instanceof LifecycleSafetyNeedsReviewError
      ) {
        safetyRejected = true;
        throw new LifecycleAiError("safety_rejected", error.message);
      }
      throw error;
    }

    const initiativeId = anonymous ? "" : body.initiativeId?.trim() || "";
    let initiativeTitle = "Humanity Union";
    let stageId: InitiativeLifecycleStageId | null =
      body.stageId ?? specialization.stageId ?? (initiativeId ? "initiative" : null);
    let stageLabel = specialization.featureLabel;
    let presentationMode = "public";
    let availableSourceLabels: readonly string[] = [];
    let sourceContextSummary =
      `Surface: ${surfaceId}. Feature: ${specialization.featureLabel}. ` +
      specialization.specializationSummary;
    let allowedOperations = [...specialization.defaultOperations];
    let lifecycleProfile: string | undefined;
    let specializationInstructions = specialization.instructionBlock;
    let providerDraftExcerpt: string | undefined;
    const blogAuthoring =
      !anonymous && surfaceId === "blog" && isBlogPublicationAuthoringPath(body.pagePath);

    if (blogAuthoring) {
      if (body.operation !== "answer_question") {
        const capabilities = await resolveBlogCapabilities({
          participantId: identity.participantId,
          role: identity.role,
        });
        if (!canCreateBlogDraft(capabilities)) {
          throw new LifecycleAiError(
            "forbidden",
            "Blog authoring assistance requires Author, Trusted Author, Editor, or Administrator capability.",
          );
        }
      }
      allowedOperations = [...BLOG_PUBLICATION_AUTHORING_OPS];
      presentationMode = "author_workspace";
      stageLabel = "Publication Authoring";
      specializationInstructions = blogAuthoringInstructionBlock(specialization.instructionBlock);
      sourceContextSummary = buildBlogAuthoringSourceContext({
        pagePath: body.pagePath,
        draftExcerpt: body.currentDraftExcerpt
          ? selectBoundedDraftExcerpt(body.currentDraftExcerpt, config.maxDraftExcerptChars)
          : undefined,
      });
      availableSourceLabels = ["Author-provided publication draft excerpt"];
      initiativeTitle =
        body.currentDraftExcerpt?.match(/^title:\s*(.+)$/im)?.[1]?.trim() || "Publication draft";
    }

    if (initiativeId) {
      const initiative = getInitiativeById(initiativeId);
      if (!initiative) {
        throw new LifecycleAiError("not_found", "Initiative not found.");
      }

      initiativeTitle = initiative.title;
      lifecycleProfile = initiative.lifecycleProfile ?? "STANDARD";
      const projection = await buildInitiativeLifecycleStageProjection({
        initiative,
        stageId: stageId ?? "initiative",
        viewerParticipantId: identity.participantId,
      });

      if (!projection) {
        throw new LifecycleAiError("not_found", "Lifecycle stage not found.");
      }

      stageId = projection.stageId;
      stageLabel = projection.stageLabel;
      presentationMode = projection.presentationMode;
      stageForMetrics = stageId;

      if (projection.presentationMode === "author_workspace") {
        allowedOperations = Array.from(
          new Set<InitiativeLifecycleAiAssistOperation>([
            ...operationsForCapabilities(projection.aiCapabilities),
            ...(petitionWorkingDraft ? PETITION_WORKING_DRAFT_OPERATIONS : []),
            "explain",
            "answer_question",
          ]),
        );
        const providerContext = await buildLifecycleAiProviderContext({
          identity,
          initiative,
          stageId: projection.stageId,
          stageLabel: projection.stageLabel,
          presentationMode: projection.presentationMode,
          operation: body.operation,
          instructions: body.instructions,
          currentDraftExcerpt: body.currentDraftExcerpt,
          targetSectionId: body.targetSectionId,
          petitionWorkingDraft: petitionWorkingDraft ?? undefined,
        });
        availableSourceLabels = providerContext.availableSourceLabels;
        lifecycleProfile = providerContext.lifecycleProfile;
        providerDraftExcerpt = providerContext.currentDraftExcerpt;
        // Context minimization: only attach source snapshot when needed.
        const isPlatformOrientation =
          body.operation === "answer_question" &&
          body.instructions &&
          /\b(save draft|preferences|active ally|notification|workspace|what is)\b/i.test(
            body.instructions,
          );
        sourceContextSummary = isPlatformOrientation
          ? `${specialization.featureLabel}. Platform orientation question — stage snapshot omitted.`
          : truncateText(providerContext.sourceContextSummary, config.maxSourceContextChars);
      } else {
        if (petitionWorkingDraft) {
          throw new LifecycleAiError(
            "forbidden",
            "Petition drafts are only available in Author Workspace.",
          );
        }
        allowedOperations = ["explain", "answer_question"];
        if (!allowedOperations.includes(body.operation)) {
          throw new LifecycleAiError(
            "forbidden",
            "Draft assistance is only available in Author Workspace.",
          );
        }
      }
    } else if (blogAuthoring) {
      // Pack 16D — publication editor may use draft ops without an Initiative id.
      if (!allowedOperations.includes(body.operation)) {
        throw new LifecycleAiError(
          "bad_request",
          `Operation "${body.operation}" is not allowed for Blog publication authoring.`,
        );
      }
    } else if (!specialization.defaultOperations.includes(body.operation)) {
      throw new LifecycleAiError(
        "bad_request",
        `Operation "${body.operation}" is not available on ${specialization.featureLabel}.`,
      );
    }

    if (!allowedOperations.includes(body.operation)) {
      throw new LifecycleAiError(
        "bad_request",
        `Operation "${body.operation}" is not allowed for this Assistant context.`,
      );
    }

    const conversationHistory = boundConversationHistory(
      body.conversationHistory,
      config.maxConversationHistoryTurns,
      config.maxConversationTurnChars,
    );
    // With a draftId, only the server-loaded draft content reaches the provider.
    const excerptSource = petitionWorkingDraft ? providerDraftExcerpt : body.currentDraftExcerpt;
    const currentDraftExcerpt = excerptSource
      ? selectBoundedDraftExcerpt(excerptSource, config.maxDraftExcerptChars)
      : undefined;

    const knowledgeActor = {
      authenticated: Boolean(identity.participantId),
      roles: identity.participantId && identity.role ? [identity.role] : [],
    };
    const pageHint = assistantRetrievalHint({
      instructions: body.instructions,
      pagePath: body.pagePath,
      stageId,
    });
    const retrievedKnowledge = retrievePlatformKnowledge({
      instructions: body.instructions,
      surfaceId,
      stageId,
      operation: body.operation,
      actor: knowledgeActor,
      pageModuleIds: pageHint.pageModuleIds,
    });

    if (
      !anonymous &&
      body.instructions &&
      instructionsRequestCommunityIntelligence(body.instructions)
    ) {
      let communityContext = await buildAssistantCommunityIntelligenceContext({
        initiativeId: initiativeId || null,
        participantId: identity.participantId,
        includePersonalized: Boolean(identity.participantId),
      });

      // Creation-context grounding: when no Initiative id is present, reuse the
      // Author's draft excerpt for a bounded public similarity check.
      const similarityExcerpt = petitionWorkingDraft
        ? serverDraftExcerpt
        : body.currentDraftExcerpt;
      if (communityContext.relatedInitiatives.length === 0 && similarityExcerpt?.trim()) {
        const excerpt = similarityExcerpt.trim();
        const draftCheck = await checkDraftSimilarity({
          title: excerpt.slice(0, 120) || "Untitled draft",
          description: excerpt,
          excludeInitiativeId: initiativeId || undefined,
        });
        if (draftCheck.items.length > 0) {
          communityContext = buildEmptyAssistantCommunityContext(
            draftCheck.providerId,
            initiativeId || null,
            draftCheck.items,
            [],
          );
        }
      }

      const communityBlock = formatCommunityIntelligenceForAssistantPrompt(communityContext);
      sourceContextSummary = truncateText(
        `${sourceContextSummary}\n\n${communityBlock}`,
        config.maxSourceContextChars,
      );
    }

    const languageContext = await resolveParticipantLanguageContext(identity.participantId);
    const requestedPublicationLanguage = blogAuthoring
      ? readAuthoringPublicationLanguage(body.publicationLanguage) ??
        publicationLanguageFromExcerpt(body.currentDraftExcerpt)
      : null;
    const sourceContentLanguage = requestedPublicationLanguage
      ? requestedPublicationLanguage
      : initiativeId
        ? normalizeLanguageCode(
            getInitiativeById(initiativeId)?.metadata?.language,
            DEFAULT_PLATFORM_LANGUAGE,
          )
        : null;

    const knowledgeTranslations = await loadPublishedKnowledgeTranslations(
      languageContext.preferredReadingLanguage,
    );
    const routeDecision = routeAssistantRequest({
      operation: body.operation,
      instructions: body.instructions,
      surfaceId,
      stageId,
      actor: knowledgeActor,
      locale: languageContext.preferredReadingLanguage,
      blogAuthoring,
      pagePath: body.pagePath,
      conversationHistory,
      knowledgeTranslations,
    });
    routedAnalytics = {
      category: routeDecision.category,
      locale: routeDecision.locale,
      moduleIds: retrievedKnowledge.moduleIds,
      surface: surfaceId,
      operation: body.operation,
      anonymous,
    };
    const externalResult =
      !anonymous &&
      !routeDecision.invokeProvider &&
      (routeDecision.category === "GEMINI_GENERAL" || routeDecision.category === "GEMINI_GROUNDED") &&
      isExternalAssistanceEscalationEnabled()
        ? await executeControlledExternalAssistance({
            knowledgeTranslations,
            decision: routeDecision,
            actor: knowledgeActor,
            participantKey: identity.participantId,
          })
        : null;
    recordAssistantRoutingDiagnostic({
      category: routeDecision.category,
      reasonCode: externalResult?.reason ?? routeDecision.reasonCode,
      corpusVersion: routeDecision.corpusVersion,
      locale: routeDecision.locale,
      surfaceId,
      operation: body.operation,
      providerInvoked: anonymous ? false : (externalResult?.providerInvoked ?? routeDecision.invokeProvider),
      providerFailure: externalResult?.reason === "provider_unavailable",
      policyVersion: externalResult?.policyVersion ?? routeDecision.escalation?.policyVersion ?? INTELLIGENCE_POLICY_VERSION,
      escalationPrepared: routeDecision.escalation !== null,
      privacyRejected: routeDecision.reasonCode === "privacy_rejected" || externalResult?.reason === "privacy",
      contextValidated: routeDecision.escalation?.grounding?.contextValid === true,
      responseValidated: externalResult?.responseValidated === true,
      providerAvailable: externalResult?.reason !== "provider_unavailable",
    });

    if (!anonymous && routeDecision.invokeProvider) {
      invokedProviderRoute = true;
    }

    if (anonymous || !routeDecision.invokeProvider) {
      activeProviderId = externalResult?.providerInvoked ? "gemini" : "deterministic";
      const responseDurationMs = Date.now() - startedAt;
      recordAssistantUsageMetric({
        provider: activeProviderId,
        operation: body.operation,
        stage: stageId,
        surfaceId,
        success: externalResult?.reason !== "provider_unavailable",
        responseDurationMs,
        estimatedPromptTokens: 0,
        retryCount: 0,
        safetyRejected: false,
        rateLimited: externalResult?.reason === "assistance_limit" || externalResult?.reason === "budget_exceeded",
      });
      if (!analyticsRecorded && routedAnalytics) {
        analyticsRecorded = true;
        const attempts = externalResult?.transportAttempts ?? 0;
        void recordAssistantLogicalRequest({
          anonymous: routedAnalytics.anonymous,
          success: externalResult?.reason !== "provider_unavailable",
          category: routedAnalytics.category,
          surface: routedAnalytics.surface,
          operation: routedAnalytics.operation,
          locale: routedAnalytics.locale,
          moduleIds: routedAnalytics.moduleIds,
          path: attempts > 0 ? "supplementary" : "native",
          knowledgeGap: routedAnalytics.category === "KNOWLEDGE_GAP",
          clarification: routedAnalytics.category === "NATIVE_CLARIFICATION",
          restricted: routedAnalytics.category === "RESTRICTED",
          providerError: externalResult?.reason === "provider_unavailable",
          validationFailure: externalResult?.reason === "response_rejected",
          fallback:
            externalResult?.fallbackKind === "budget_limit" || externalResult?.fallbackKind === "provider_failure"
              ? externalResult.fallbackKind
              : "none",
          intentionalDeterministic: false,
          serverDurationMs: responseDurationMs,
          providerDurationMs: externalResult?.providerDurationMs ?? 0,
          providerDurationReports: externalResult?.providerDurationReports ?? 0,
          transportAttempts: attempts,
          transportRetries: externalResult?.transportRetries ?? 0,
          inputTokens: externalResult?.reportedInputTokens ?? 0,
          inputTokenReports: externalResult?.inputTokenReports ?? 0,
          outputTokens: externalResult?.reportedOutputTokens ?? 0,
          outputTokenReports: externalResult?.outputTokenReports ?? 0,
          thinkingTokens: externalResult?.reportedThinkingTokens ?? 0,
          thinkingTokenReports: externalResult?.thinkingTokenReports ?? 0,
          usageMetadataReports: externalResult?.usageMetadataReports ?? 0,
          policyVersion: externalResult?.policyVersion ?? INTELLIGENCE_POLICY_VERSION,
          corpusVersion: PLATFORM_KNOWLEDGE_VERSION,
          contractVersion: attempts > 0 ? RUNTIME_EXTERNAL_ASSISTANCE_RESPONSE_SCHEMA_VERSION : null,
        });
      }
      return {
        requestId: randomUUID(),
        surfaceId,
        initiativeId: initiativeId || null,
        stageId,
        operation: body.operation,
        generatedAt: new Date().toISOString(),
        suggestions: [
          {
            suggestionId: `${stageId ?? "platform"}-${body.operation}-route`,
            targetSectionId: null,
            suggestedText:
              externalResult?.userText ??
              (routeDecision.userText || ASSISTANT_UNKNOWN_PLATFORM_KNOWLEDGE_REPLY),
            provenanceNote: routeDecision.sourceLabels.length
              ? `Sources: ${routeDecision.sourceLabels.join(", ")}`
              : `Humanity Union Assistant${externalResult?.policyVersion ? ` (policy ${externalResult.policyVersion})` : ""}`,
          },
        ],
        providerId: activeProviderId,
        isPlaceholder: externalResult ? !externalResult.accepted : routeDecision.isPlaceholder,
        autoApplied: false,
        autoPublished: false,
        outOfScope: false,
        responseLanguage: externalResult?.responseLanguage ?? routeDecision.responseLanguage,
        translationStatus: externalResult?.translationStatus ?? routeDecision.translationStatus,
        textDirection: externalResult?.textDirection ?? routeDecision.textDirection,
        diagnostics: buildDiagnostics({
          activeProviderId,
          knowledge: {
            platformKnowledgeVersion: retrievedKnowledge.platformKnowledgeVersion,
            moduleIds: retrievedKnowledge.moduleIds,
          },
          promptVersions: resolveAssistantPromptVersions({
            stageId,
            surfaceId,
            platformKnowledgeVersion: retrievedKnowledge.platformKnowledgeVersion,
          }),
          estimatedPromptChars: routeDecision.userText.length,
          estimatedPromptTokens: 0,
          responseDurationMs,
          surfaceId,
          presentationMode,
          conversationHistoryTurns: conversationHistory.length,
          routeCategory: routeDecision.category,
          routeReasonCode: routeDecision.reasonCode,
          routeLocale: routeDecision.locale,
        }),
      };
    }

    const nativeGuidance =
      !blogAuthoring &&
      (body.operation === "answer_question" || body.operation === "explain") &&
      body.instructions?.trim() &&
      !isPedagogicalGuidanceQuestion(body.instructions)
        ? composeNativeKnowledgeAnswer({
            instructions: body.instructions,
            surfaceId,
            stageId,
            operation: body.operation,
            actor: knowledgeActor,
            locale: languageContext.preferredReadingLanguage,
            pageModuleIds: pageHint.pageModuleIds,
            pageFocus: pageHint.pageFocus,
          })
        : undefined;

    const promptVersions = resolveAssistantPromptVersions({
      stageId,
      surfaceId,
      platformKnowledgeVersion: retrievedKnowledge.platformKnowledgeVersion,
    });

    const providerRequestBase = {
      initiativeId: initiativeId || "platform",
      stageId,
      stageLabel,
      operation: body.operation,
      participantDisplayName: displayName,
      initiativeTitle,
      lifecycleProfile,
      presentationMode,
      availableSourceLabels,
      instructions: body.instructions,
      currentDraftExcerpt,
      targetSectionId: body.targetSectionId,
      sourceContextSummary,
      surfaceId,
      featureLabel: blogAuthoring ? "Publication Authoring" : specialization.featureLabel,
      specializationInstructions,
      platformKnowledgePrompt: retrievedKnowledge.promptBlock,
      platformKnowledgeVersion: retrievedKnowledge.platformKnowledgeVersion,
      interfaceLanguage: languageContext.interfaceLanguage,
      preferredResponseLanguage: languageContext.preferredReadingLanguage,
      sourceContentLanguage,
      conversationHistory,
      nativeGuidance,
    };

    if (!blogAuthoring) {
      assertLifecycleAuthoringTarget({
        stageId,
        operation: body.operation,
        requestedSectionId: body.targetSectionId,
      });
    }

    const rawPrompt = buildLifecycleAiPrompt(providerRequestBase);
    const prompt = enforcePromptBudget(rawPrompt, config);
    const estimatedPromptChars = estimatePromptChars(prompt);
    estimatedPromptTokens = estimatePromptTokens(prompt);
    logPromptSizeInDevelopment({
      estimatedPromptChars,
      estimatedPromptTokens,
      surfaceId,
      stageId,
    });

    const provider = resolveLifecycleAiProvider();
    activeProviderId = provider.providerId;

    let providerResult: {
      readonly suggestions: HumanityUnionAssistantAssistResult["suggestions"];
      readonly isPlaceholder: boolean;
    };
    const observation = createAssistantTransportObservation();
    let assistanceFallback: "none" | "provider_failure" | "budget_limit" = "none";
    let intentionalDeterministic = false;

    if (provider instanceof GeminiLifecycleAiProvider) {
      const operations = await readEffectiveAssistantOperations();
      if (!operations.readable || (operations.serverGenerativeAvailable && !operations.generativeEnabled)) {
        assistanceFallback = "budget_limit";
        const deterministic = new DeterministicLifecycleAiProvider();
        providerResult = await deterministic.assist({
          ...providerRequestBase,
          prompt,
        });
        activeProviderId = "deterministic";
      } else try {
        const geminiResult = await provider.assistWithRetries({
          ...providerRequestBase,
          prompt,
          externalBudgetSubject: identity.participantId,
          transportObservation: observation,
        });
        retryCount = geminiResult.retryCount;
        providerResult = {
          suggestions: geminiResult.suggestions,
          isPlaceholder: geminiResult.isPlaceholder,
        };
      } catch (error) {
        assistanceFallback = geminiAssistanceFallback(error) ?? "none";
        if (assistanceFallback === "none") throw error;
        const deterministic = new DeterministicLifecycleAiProvider();
        providerResult = await deterministic.assist({
          ...providerRequestBase,
          prompt,
        });
        activeProviderId = "deterministic";
        retryCount = observation.retries;
      }
    } else {
      intentionalDeterministic = true;
      providerResult = await provider.assist({
        ...providerRequestBase,
        prompt,
      });
    }

    const suggestions = blogAuthoring
      ? assignBlogAuthoringSuggestions({
          requestedSectionId: body.targetSectionId,
          suggestions: providerResult.suggestions,
        })
      : assignLifecycleAuthoringSuggestions({
          stageId,
          operation: body.operation,
          requestedSectionId: body.targetSectionId,
          suggestions: providerResult.suggestions,
        });

    const responseDurationMs = Date.now() - startedAt;
    recordAssistantUsageMetric({
      provider: activeProviderId,
      operation: body.operation,
      stage: stageId,
      surfaceId,
      success: true,
      responseDurationMs,
      estimatedPromptTokens,
      retryCount,
      safetyRejected: false,
      rateLimited: false,
    });
    if (!analyticsRecorded && routedAnalytics) {
      analyticsRecorded = true;
      void recordAssistantLogicalRequest({
        anonymous: routedAnalytics.anonymous,
        success: true,
        category: routedAnalytics.category,
        surface: routedAnalytics.surface,
        operation: routedAnalytics.operation,
        locale: routedAnalytics.locale,
        moduleIds: routedAnalytics.moduleIds,
        path: assistanceFallback === "none" && observation.attempts > 0 ? "generative" : "deterministic",
        knowledgeGap: false,
        clarification: false,
        restricted: false,
        providerError: assistanceFallback === "provider_failure",
        validationFailure: false,
        fallback: assistanceFallback,
        intentionalDeterministic,
        serverDurationMs: responseDurationMs,
        providerDurationMs: observation.providerDurationMs,
        providerDurationReports: observation.providerDurationReports,
        transportAttempts: observation.attempts,
        transportRetries: observation.retries,
        inputTokens: observation.inputTokens,
        inputTokenReports: observation.inputTokenReports,
        outputTokens: observation.outputTokens,
        outputTokenReports: observation.outputTokenReports,
        thinkingTokens: observation.thinkingTokens,
        thinkingTokenReports: observation.thinkingTokenReports,
        usageMetadataReports: observation.usageMetadataReports,
        policyVersion: INTELLIGENCE_POLICY_VERSION,
        corpusVersion: PLATFORM_KNOWLEDGE_VERSION,
        contractVersion: null,
      });
    }

    return {
      requestId: randomUUID(),
      surfaceId,
      initiativeId: initiativeId || null,
      stageId,
      operation: body.operation,
      generatedAt: new Date().toISOString(),
      suggestions,
      providerId: activeProviderId,
      isPlaceholder: providerResult.isPlaceholder,
      autoApplied: false,
      autoPublished: false,
      outOfScope: false,
      diagnostics: buildDiagnostics({
        activeProviderId,
        knowledge: {
          platformKnowledgeVersion: retrievedKnowledge.platformKnowledgeVersion,
          moduleIds: retrievedKnowledge.moduleIds,
        },
        promptVersions,
        estimatedPromptChars,
        estimatedPromptTokens,
        retryCount,
        responseDurationMs,
        surfaceId,
        presentationMode,
        conversationHistoryTurns: conversationHistory.length,
      }),
    };
  } catch (error) {
    if (invokedProviderRoute) {
      recordAssistantRoutingDiagnostic({
        category: "GEMINI_GENERATIVE",
        reasonCode: "provider_unavailable",
        corpusVersion: PLATFORM_KNOWLEDGE_VERSION,
        locale: "en",
        surfaceId: surfaceIdEarly,
        operation: typeof body.operation === "string" ? body.operation : "unknown",
        providerInvoked: true,
        providerFailure: true,
        policyVersion: INTELLIGENCE_POLICY_VERSION,
        providerAvailable: false,
      });
    }
    recordFailure(error);
    throw error;
  }
}

/** Compatibility: map legacy lifecycle session opens onto the platform Assistant. */
export function lifecycleStageToAssistantSurface(
  stageId: InitiativeLifecycleStageId,
): HumanityUnionAssistantSurfaceId {
  return surfaceIdFromLifecycleStage(stageId);
}
