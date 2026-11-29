/**
 * HU-AI-06B — Admin read models for Assistant aggregates.
 * Counts are daily totals. They are not unique users, countries, or invoices.
 */

export type AssistantAnalyticsPeriod = "today" | "7d" | "30d" | "90d";

export interface AssistantCountRow {
  readonly key: string;
  readonly count: number;
}

export interface AssistantAnalyticsReport {
  readonly available: boolean;
  readonly period: AssistantAnalyticsPeriod;
  readonly periodStart: string;
  readonly periodEnd: string;
  readonly logicalRequests: number | null;
  readonly nativeResolutionRate: number | null;
  readonly nativeResolutionNumerator: number | null;
  readonly nativeResolutionDenominator: number | null;
  readonly restrictedRequests: number | null;
  readonly externalGeminiRequests: number | null;
  readonly estimatedUsd: number | null;
  readonly expenditurePriceVersion: string;
  readonly expenditureIsEstimate: true;
  readonly translationExcluded: true;
  readonly averageResponseDurationMs: number | null;
  readonly successfulRequests: number | null;
  readonly unsuccessfulRequests: number | null;
  readonly anonymousRequests: number | null;
  readonly authenticatedRequests: number | null;
  readonly byLocale: readonly AssistantCountRow[];
  readonly bySurface: readonly AssistantCountRow[];
  readonly byOperation: readonly AssistantCountRow[];
  readonly byCategory: readonly AssistantCountRow[];
  readonly nativeRequests: number | null;
  readonly deterministicRequests: number | null;
  readonly supplementaryRequests: number | null;
  readonly generativeRequests: number | null;
  readonly moduleUsage: readonly AssistantCountRow[];
  readonly knowledgeGaps: number | null;
  readonly clarifications: number | null;
  readonly activeCorpusVersion: string;
  readonly corpusVersionsSeen: readonly AssistantCountRow[];
  readonly transportAttempts: number | null;
  readonly transportRetries: number | null;
  readonly inputTokens: number | null;
  readonly inputTokenReports: number | null;
  readonly outputTokens: number | null;
  readonly outputTokenReports: number | null;
  readonly thinkingTokens: number | null;
  readonly thinkingTokenReports: number | null;
  readonly usageMetadataReports: number | null;
  readonly providerErrors: number | null;
  readonly validationFailures: number | null;
  readonly providerFailureFallbacks: number | null;
  readonly budgetLimitFallbacks: number | null;
  readonly intentionalDeterministic: number | null;
  readonly rateLimitRejections: number | null;
  readonly activePolicyVersion: string | null;
  readonly activeResponseContractVersion: string;
  readonly policyVersionsSeen: readonly AssistantCountRow[];
  readonly contractVersionsSeen: readonly AssistantCountRow[];
}

export interface AssistantDiagnosticsFact {
  readonly factId: string;
  readonly statement: string;
}

export interface AssistantDiagnosticsModule {
  readonly moduleId: string;
  readonly label: string;
  readonly visibility: string;
  readonly audiences: readonly string[];
  readonly revision: number;
  readonly status: string;
  readonly factCount: number;
  readonly facts: readonly AssistantDiagnosticsFact[];
}

export interface AssistantDiagnosticsView {
  readonly policy: {
    readonly version: string | null;
    readonly loaded: boolean;
    readonly status: "loaded" | "unavailable";
    readonly text: string | null;
  };
  readonly corpusVersion: string;
  readonly modules: readonly AssistantDiagnosticsModule[];
  readonly localization: {
    readonly locale: string | null;
    readonly status:
      | "not_inspected"
      | "source_locale"
      | "unavailable"
      | "no_published_pack"
      | "published";
    readonly answerKeyCount: number;
    readonly published: boolean;
    readonly registeredInEnglishCatalog: true;
    readonly missingKeyCount: number | null;
    readonly staleKeyCount: number | null;
    readonly currentKeyCount: number | null;
  };
  readonly provider: {
    readonly mode: "deterministic" | "gemini";
    readonly model: string;
    readonly escalationEnabled: boolean;
    readonly escalationModel: string;
  };
  readonly limits: {
    readonly globalAttemptsPerDay: number;
    readonly estimatedUsdPerDay: number;
    readonly participantAttemptsPerDay: number;
    readonly anonymousRequestsPerDay: number;
    readonly todayAttempts: number | null;
    readonly todayReservedUsd: number | null;
    readonly todayAnonymousRequests: number | null;
    readonly consumptionAvailable: boolean;
    readonly serverGlobalAttemptsPerDay: number;
    readonly serverEstimatedUsdPerDay: number;
    readonly serverParticipantAttemptsPerDay: number;
    readonly serverAnonymousRequestsPerDay: number;
    readonly todayEstimatedUsd: number | null;
    readonly remainingReservationUsd: number | null;
    readonly remainingAttempts: number | null;
    readonly generativeEnabled: boolean;
    readonly supplementaryEnabled: boolean;
    readonly serverGenerativeAvailable: boolean;
    readonly serverSupplementaryAvailable: boolean;
    readonly expenditureIsEstimate: true;
    readonly reservationIsNotInvoice: true;
  };
}

export interface AssistantOperationalSettingsInput {
  readonly confirm: true;
  readonly dailyBudgetUsd: number;
  readonly globalAttemptsPerDay: number;
  readonly participantAttemptsPerDay: number;
  readonly anonymousRequestsPerDay: number;
  readonly generativeEnabled: boolean;
  readonly supplementaryEnabled: boolean;
}
