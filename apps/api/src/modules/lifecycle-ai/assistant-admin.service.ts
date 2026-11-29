/**
 * HU-AI-06B — administrator-only Assistant views and diagnostics.
 * The diagnostics projection never includes credentials or limiter identities.
 */
import type {
  AssistantAnalyticsPeriod,
  AssistantDiagnosticsView,
  AssistantOperationalSettingsInput,
} from "@hu/types";

import { record } from "../administration/audit.service.js";
import { AdministrationValidationError } from "../administration/administration.errors.js";
import { assertTrafficAnalyticsAdmin } from "../traffic-analytics/traffic-analytics.ingest.js";
import { loadAssistantAnalyticsReport } from "./assistant-analytics.js";
import { nanoUsdToUsd } from "./assistant-expenditure.js";
import { inspectPublishedKnowledgeTranslations } from "./knowledge-statement-localization.js";
import {
  readAssistantEstimatedNanoUsd,
  readAssistantLimitConsumption,
  readEffectiveAssistantOperations,
  saveAssistantOperationalSettings,
} from "./assistant-operational-store.js";
import { resolveEscalationModel } from "./execute-external-assistance.js";
import {
  loadIntelligencePolicy,
  readIntelligencePolicyAvailability,
} from "./intelligence-policy.js";
import { resolveLifecycleAiConfig } from "./lifecycle-ai.config.js";
import { PLATFORM_KNOWLEDGE_MODULES } from "./platform-knowledge/catalog.js";
import { knowledgeLocalizationEnglishLeaves } from "./platform-knowledge/localization-answer-key-manifest.js";
import { PLATFORM_KNOWLEDGE_VERSION } from "./platform-knowledge/version.js";
import { isExternalAssistanceEscalationEnabled } from "./prepare-external-assistance.js";

export async function getAssistantAnalyticsAdminReport(input: {
  readonly actorUserId: string;
  readonly period: AssistantAnalyticsPeriod;
}) {
  await assertTrafficAnalyticsAdmin(input.actorUserId);
  return loadAssistantAnalyticsReport(input.period);
}

export async function getAssistantDiagnosticsAdminView(input: {
  readonly actorUserId: string;
  readonly locale?: string | null;
}): Promise<AssistantDiagnosticsView> {
  await assertTrafficAnalyticsAdmin(input.actorUserId);
  const availability = readIntelligencePolicyAvailability();
  let text: string | null = null;
  if (availability.available) {
    try {
      text = loadIntelligencePolicy().markdown;
    } catch {
      text = null;
    }
  }
  const config = resolveLifecycleAiConfig();
  const consumption = await readAssistantLimitConsumption();
  const operations = await readEffectiveAssistantOperations();
  const estimatedNanoUsd = await readAssistantEstimatedNanoUsd();
  const registeredKnowledgeKeys = Object.keys(knowledgeLocalizationEnglishLeaves()).length;
  const requestedLocale = input.locale?.trim() ?? "";
  const inspection = requestedLocale
    ? await inspectPublishedKnowledgeTranslations(requestedLocale)
    : null;
  const remainingReservationUsd = consumption && operations.readable
    ? Math.max(0, operations.dailyBudgetUsd - nanoUsdToUsd(consumption.reservedNanoUsd))
    : null;
  const remainingAttempts = consumption && operations.readable
    ? Math.max(0, operations.globalAttemptsPerDay - consumption.attempts)
    : null;
  return {
    policy: {
      version: availability.version,
      loaded: availability.available && text !== null,
      status: availability.available && text !== null ? "loaded" : "unavailable",
      text,
    },
    corpusVersion: PLATFORM_KNOWLEDGE_VERSION,
    modules: PLATFORM_KNOWLEDGE_MODULES.map((module) => ({
      moduleId: module.moduleId,
      label: module.topicLabel,
      visibility: module.visibility,
      audiences: [...module.audiences],
      revision: module.revision,
      status: module.status,
      factCount: module.facts.length,
      facts: module.facts.map((fact) => ({
        factId: fact.factId,
        statement: fact.statement,
      })),
    })),
    localization: inspection
      ? {
          locale: inspection.locale,
          status: inspection.status,
          answerKeyCount: registeredKnowledgeKeys,
          published: inspection.published,
          registeredInEnglishCatalog: true,
          missingKeyCount: inspection.missing,
          staleKeyCount: inspection.stale,
          currentKeyCount: inspection.current,
        }
      : {
          locale: null,
          status: "not_inspected",
          answerKeyCount: registeredKnowledgeKeys,
          published: false,
          registeredInEnglishCatalog: true,
          missingKeyCount: null,
          staleKeyCount: null,
          currentKeyCount: null,
        },
    provider: {
      mode: config.provider,
      model: config.geminiModel,
      escalationEnabled: isExternalAssistanceEscalationEnabled(),
      escalationModel: resolveEscalationModel(),
    },
    limits: {
      globalAttemptsPerDay: operations.readable ? operations.globalAttemptsPerDay : config.externalMaxAttemptsPerDay,
      estimatedUsdPerDay: operations.readable ? operations.dailyBudgetUsd : config.externalMaxUsdPerDay,
      participantAttemptsPerDay: operations.readable
        ? operations.participantAttemptsPerDay
        : config.externalMaxAttemptsPerParticipantPerDay,
      anonymousRequestsPerDay: operations.readable
        ? operations.anonymousRequestsPerDay
        : config.anonymousMaxRequestsPerDay,
      todayAttempts: consumption ? consumption.attempts : null,
      todayReservedUsd: consumption ? nanoUsdToUsd(consumption.reservedNanoUsd) : null,
      todayAnonymousRequests: consumption ? consumption.anonymousRequests : null,
      consumptionAvailable: consumption !== null,
      serverGlobalAttemptsPerDay: operations.serverGlobalAttemptsPerDay,
      serverEstimatedUsdPerDay: operations.serverDailyBudgetUsd,
      serverParticipantAttemptsPerDay: operations.serverParticipantAttemptsPerDay,
      serverAnonymousRequestsPerDay: operations.serverAnonymousRequestsPerDay,
      todayEstimatedUsd: estimatedNanoUsd === null ? null : nanoUsdToUsd(estimatedNanoUsd),
      remainingReservationUsd,
      remainingAttempts,
      generativeEnabled: operations.generativeEnabled,
      supplementaryEnabled: operations.supplementaryEnabled,
      serverGenerativeAvailable: operations.serverGenerativeAvailable,
      serverSupplementaryAvailable: operations.serverSupplementaryAvailable,
      expenditureIsEstimate: true,
      reservationIsNotInvoice: true,
    },
  };
}

function requireFiniteNumber(value: unknown, field: string, maximum: number, integer: boolean): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > maximum) {
    throw new AdministrationValidationError(`${field} must be a finite number from 0 through ${maximum}.`);
  }
  if (integer && !Number.isInteger(value)) {
    throw new AdministrationValidationError(`${field} must be a whole number.`);
  }
  return value;
}

export async function updateAssistantOperationalSettings(input: {
  readonly actorUserId: string;
  readonly body: unknown;
  readonly locale?: string | null;
}): Promise<AssistantDiagnosticsView> {
  await assertTrafficAnalyticsAdmin(input.actorUserId);
  if (!input.body || typeof input.body !== "object" || Array.isArray(input.body)) {
    throw new AdministrationValidationError("Settings body must be an object.");
  }
  const body = input.body as Partial<AssistantOperationalSettingsInput>;
  if (body.confirm !== true) {
    throw new AdministrationValidationError("Explicit confirmation is required.");
  }
  const before = await readEffectiveAssistantOperations();
  if (!before.readable) {
    throw new AdministrationValidationError("Operational settings cannot be saved while enforcement is unavailable.");
  }
  const next = {
    dailyBudgetUsd: requireFiniteNumber(body.dailyBudgetUsd, "dailyBudgetUsd", before.serverDailyBudgetUsd, false),
    globalAttemptsPerDay: requireFiniteNumber(
      body.globalAttemptsPerDay,
      "globalAttemptsPerDay",
      before.serverGlobalAttemptsPerDay,
      true,
    ),
    participantAttemptsPerDay: requireFiniteNumber(
      body.participantAttemptsPerDay,
      "participantAttemptsPerDay",
      before.serverParticipantAttemptsPerDay,
      true,
    ),
    anonymousRequestsPerDay: requireFiniteNumber(
      body.anonymousRequestsPerDay,
      "anonymousRequestsPerDay",
      before.serverAnonymousRequestsPerDay,
      true,
    ),
    generativeEnabled: body.generativeEnabled === true,
    supplementaryEnabled: body.supplementaryEnabled === true,
  };
  if (typeof body.generativeEnabled !== "boolean" || typeof body.supplementaryEnabled !== "boolean") {
    throw new AdministrationValidationError("Assistance switches must be true or false.");
  }
  await saveAssistantOperationalSettings(next);
  await record({
    actorParticipantId: input.actorUserId,
    action: "assistant.operational_settings.update",
    targetType: "assistant.operational_settings",
    targetId: "platform",
    beforeSummary: `budgetUsd=${before.dailyBudgetUsd}; attempts=${before.globalAttemptsPerDay}; participantAttempts=${before.participantAttemptsPerDay}; anonymous=${before.anonymousRequestsPerDay}; generative=${before.generativeEnabled}; supplementary=${before.supplementaryEnabled}`,
    afterSummary: `budgetUsd=${next.dailyBudgetUsd}; attempts=${next.globalAttemptsPerDay}; participantAttempts=${next.participantAttemptsPerDay}; anonymous=${next.anonymousRequestsPerDay}; generative=${next.generativeEnabled}; supplementary=${next.supplementaryEnabled}`,
  });
  return getAssistantDiagnosticsAdminView({
    actorUserId: input.actorUserId,
    locale: input.locale,
  });
}
