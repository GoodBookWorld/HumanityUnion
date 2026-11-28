/**
 * HU-AI-06B — one logical Assistant aggregate per accepted invocation.
 * Transport totals are fields on that same increment. A retry is not another
 * logical request. Synthetic evaluation and analytics write failures do not
 * change the participant's answer.
 */
import type { AssistantAnalyticsPeriod, AssistantAnalyticsReport, AssistantCountRow } from "@hu/types";

import { ASSISTANT_EXPENDITURE_PRICE_VERSION, nanoUsdToUsd } from "./assistant-expenditure.js";
import {
  type AssistantLogicalIncrement,
  incrementAssistantLogicalDay,
  incrementAssistantRateLimitRejection,
  readAssistantAnalyticsDays,
  utcAssistantDay,
  assistantNow,
  type AssistantAnalyticsDay,
} from "./assistant-operational-store.js";
import { currentEvaluationLedger } from "./evaluation-transport-budget.js";
import { INTELLIGENCE_POLICY_VERSION, readIntelligencePolicyAvailability } from "./intelligence-policy.js";
import { RUNTIME_EXTERNAL_ASSISTANCE_RESPONSE_SCHEMA_VERSION } from "./external-assistance-response-contract.js";
import { PLATFORM_KNOWLEDGE_VERSION } from "./platform-knowledge/version.js";

const NATIVE_RATE_CATEGORIES = [
  "native_knowledge",
  "native_clarification",
  "knowledge_gap",
  "gemini_grounded",
  "gemini_general",
] as const;

export async function recordAssistantLogicalRequest(input: AssistantLogicalIncrement): Promise<void> {
  if (currentEvaluationLedger()) return;
  try {
    await incrementAssistantLogicalDay(input);
  } catch {
    // Analytics must not interrupt an ordinary answer.
  }
}

export async function recordAssistantRateLimitRejection(): Promise<void> {
  if (currentEvaluationLedger()) return;
  try {
    await incrementAssistantRateLimitRejection();
  } catch {
    // A limiter rejection still reaches the client if this write fails.
  }
}

function addDays(day: string, offset: number): string {
  const date = new Date(`${day}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}

export function assistantAnalyticsPeriodDays(period: AssistantAnalyticsPeriod, now = assistantNow()): string[] {
  const end = utcAssistantDay(now);
  const count = period === "today" ? 1 : period === "7d" ? 7 : period === "30d" ? 30 : 90;
  const days: string[] = [];
  for (let offset = count - 1; offset >= 0; offset -= 1) {
    days.push(addDays(end, -offset));
  }
  return days;
}

function rows(map: Record<string, number>, restoreDots = false): AssistantCountRow[] {
  return Object.entries(map)
    .filter(([, count]) => count > 0)
    .map(([key, count]) => ({ key: restoreDots ? key.replaceAll("dot", ".") : key, count }))
    .sort((left, right) => right.count - left.count || left.key.localeCompare(right.key));
}

function sumMap(target: Record<string, number>, source: Record<string, number>): void {
  for (const [key, count] of Object.entries(source)) {
    target[key] = (target[key] ?? 0) + count;
  }
}

function emptyTotals(): AssistantAnalyticsDay {
  return {
    day: "",
    logicalRequests: 0,
    anonymousRequests: 0,
    authenticatedRequests: 0,
    successfulRequests: 0,
    unsuccessfulRequests: 0,
    knowledgeGaps: 0,
    clarifications: 0,
    restrictedRequests: 0,
    rateLimitRejections: 0,
    providerErrors: 0,
    validationFailures: 0,
    providerFailureFallbacks: 0,
    budgetLimitFallbacks: 0,
    intentionalDeterministic: 0,
    pathNative: 0,
    pathDeterministic: 0,
    pathSupplementary: 0,
    pathGenerative: 0,
    externalLogicalRequests: 0,
    transportAttempts: 0,
    transportRetries: 0,
    serverDurationMsSum: 0,
    serverDurationReports: 0,
    providerDurationMsSum: 0,
    providerDurationReports: 0,
    inputTokens: 0,
    inputTokenReports: 0,
    outputTokens: 0,
    outputTokenReports: 0,
    thinkingTokens: 0,
    thinkingTokenReports: 0,
    usageMetadataReports: 0,
    estimatedNanoUsd: 0,
    categories: {},
    surfaces: {},
    operations: {},
    locales: {},
    modules: {},
    policyVersions: {},
    corpusVersions: {},
    contractVersions: {},
  };
}

function addDay(total: AssistantAnalyticsDay, day: AssistantAnalyticsDay): void {
  total.logicalRequests += day.logicalRequests;
  total.anonymousRequests += day.anonymousRequests;
  total.authenticatedRequests += day.authenticatedRequests;
  total.successfulRequests += day.successfulRequests;
  total.unsuccessfulRequests += day.unsuccessfulRequests;
  total.knowledgeGaps += day.knowledgeGaps;
  total.clarifications += day.clarifications;
  total.restrictedRequests += day.restrictedRequests;
  total.rateLimitRejections += day.rateLimitRejections;
  total.providerErrors += day.providerErrors;
  total.validationFailures += day.validationFailures;
  total.providerFailureFallbacks += day.providerFailureFallbacks;
  total.budgetLimitFallbacks += day.budgetLimitFallbacks;
  total.intentionalDeterministic += day.intentionalDeterministic;
  total.pathNative += day.pathNative;
  total.pathDeterministic += day.pathDeterministic;
  total.pathSupplementary += day.pathSupplementary;
  total.pathGenerative += day.pathGenerative;
  total.externalLogicalRequests += day.externalLogicalRequests;
  total.transportAttempts += day.transportAttempts;
  total.transportRetries += day.transportRetries;
  total.serverDurationMsSum += day.serverDurationMsSum;
  total.serverDurationReports += day.serverDurationReports;
  total.providerDurationMsSum += day.providerDurationMsSum;
  total.providerDurationReports += day.providerDurationReports;
  total.inputTokens += day.inputTokens;
  total.inputTokenReports += day.inputTokenReports;
  total.outputTokens += day.outputTokens;
  total.outputTokenReports += day.outputTokenReports;
  total.thinkingTokens += day.thinkingTokens;
  total.thinkingTokenReports += day.thinkingTokenReports;
  total.usageMetadataReports += day.usageMetadataReports;
  total.estimatedNanoUsd += day.estimatedNanoUsd;
  sumMap(total.categories, day.categories);
  sumMap(total.surfaces, day.surfaces);
  sumMap(total.operations, day.operations);
  sumMap(total.locales, day.locales);
  sumMap(total.modules, day.modules);
  sumMap(total.policyVersions, day.policyVersions);
  sumMap(total.corpusVersions, day.corpusVersions);
  sumMap(total.contractVersions, day.contractVersions);
}

export function buildAssistantAnalyticsReport(
  period: AssistantAnalyticsPeriod,
  days: readonly AssistantAnalyticsDay[],
  now = assistantNow(),
): AssistantAnalyticsReport {
  const periodDays = assistantAnalyticsPeriodDays(period, now);
  const total = emptyTotals();
  for (const day of days) addDay(total, day);
  const numerator = total.categories.native_knowledge ?? 0;
  const denominator = NATIVE_RATE_CATEGORIES.reduce((sum, key) => sum + (total.categories[key] ?? 0), 0);
  const policy = readIntelligencePolicyAvailability();
  return {
    available: true,
    period,
    periodStart: `${periodDays[0]}T00:00:00.000Z`,
    periodEnd: `${addDays(periodDays[periodDays.length - 1] ?? utcAssistantDay(now), 1)}T00:00:00.000Z`,
    logicalRequests: total.logicalRequests,
    nativeResolutionRate: denominator > 0 ? numerator / denominator : null,
    nativeResolutionNumerator: denominator > 0 ? numerator : null,
    nativeResolutionDenominator: denominator > 0 ? denominator : null,
    restrictedRequests: total.restrictedRequests,
    externalGeminiRequests: total.externalLogicalRequests,
    estimatedUsd: total.usageMetadataReports > 0 ? nanoUsdToUsd(total.estimatedNanoUsd) : null,
    expenditurePriceVersion: ASSISTANT_EXPENDITURE_PRICE_VERSION,
    expenditureIsEstimate: true,
    translationExcluded: true,
    averageResponseDurationMs:
      total.serverDurationReports > 0 ? total.serverDurationMsSum / total.serverDurationReports : null,
    successfulRequests: total.successfulRequests,
    unsuccessfulRequests: total.unsuccessfulRequests,
    anonymousRequests: total.anonymousRequests,
    authenticatedRequests: total.authenticatedRequests,
    byLocale: rows(total.locales),
    bySurface: rows(total.surfaces),
    byOperation: rows(total.operations),
    byCategory: rows(total.categories),
    nativeRequests: total.pathNative,
    deterministicRequests: total.pathDeterministic,
    supplementaryRequests: total.pathSupplementary,
    generativeRequests: total.pathGenerative,
    moduleUsage: rows(total.modules),
    knowledgeGaps: total.knowledgeGaps,
    clarifications: total.clarifications,
    activeCorpusVersion: PLATFORM_KNOWLEDGE_VERSION,
    corpusVersionsSeen: rows(total.corpusVersions, true),
    transportAttempts: total.transportAttempts,
    transportRetries: total.transportRetries,
    inputTokens: total.inputTokenReports > 0 ? total.inputTokens : null,
    inputTokenReports: total.transportAttempts > 0 ? total.inputTokenReports : null,
    outputTokens: total.outputTokenReports > 0 ? total.outputTokens : null,
    outputTokenReports: total.transportAttempts > 0 ? total.outputTokenReports : null,
    thinkingTokens: total.thinkingTokenReports > 0 ? total.thinkingTokens : null,
    thinkingTokenReports: total.transportAttempts > 0 ? total.thinkingTokenReports : null,
    usageMetadataReports: total.transportAttempts > 0 ? total.usageMetadataReports : null,
    providerErrors: total.providerErrors,
    validationFailures: total.validationFailures,
    providerFailureFallbacks: total.providerFailureFallbacks,
    budgetLimitFallbacks: total.budgetLimitFallbacks,
    intentionalDeterministic: total.intentionalDeterministic,
    rateLimitRejections: total.rateLimitRejections,
    activePolicyVersion: policy.available ? policy.version ?? INTELLIGENCE_POLICY_VERSION : null,
    activeResponseContractVersion: RUNTIME_EXTERNAL_ASSISTANCE_RESPONSE_SCHEMA_VERSION,
    policyVersionsSeen: rows(total.policyVersions, true),
    contractVersionsSeen: rows(total.contractVersions, true),
  };
}

export async function loadAssistantAnalyticsReport(
  period: AssistantAnalyticsPeriod,
): Promise<AssistantAnalyticsReport> {
  const days = assistantAnalyticsPeriodDays(period);
  try {
    const stored = await readAssistantAnalyticsDays(days);
    return buildAssistantAnalyticsReport(period, stored);
  } catch {
    const unavailable = buildAssistantAnalyticsReport(period, []);
    return {
      ...unavailable,
      available: false,
      logicalRequests: null,
      nativeResolutionRate: null,
      nativeResolutionNumerator: null,
      nativeResolutionDenominator: null,
      restrictedRequests: null,
      externalGeminiRequests: null,
      estimatedUsd: null,
      averageResponseDurationMs: null,
      successfulRequests: null,
      unsuccessfulRequests: null,
      anonymousRequests: null,
      authenticatedRequests: null,
      byLocale: [],
      bySurface: [],
      byOperation: [],
      byCategory: [],
      nativeRequests: null,
      deterministicRequests: null,
      supplementaryRequests: null,
      generativeRequests: null,
      moduleUsage: [],
      knowledgeGaps: null,
      clarifications: null,
      corpusVersionsSeen: [],
      transportAttempts: null,
      transportRetries: null,
      inputTokens: null,
      inputTokenReports: null,
      outputTokens: null,
      outputTokenReports: null,
      thinkingTokens: null,
      thinkingTokenReports: null,
      usageMetadataReports: null,
      providerErrors: null,
      validationFailures: null,
      providerFailureFallbacks: null,
      budgetLimitFallbacks: null,
      intentionalDeterministic: null,
      rateLimitRejections: null,
      policyVersionsSeen: [],
      contractVersionsSeen: [],
    };
  }
}

export function isAssistantAnalyticsPeriod(value: unknown): value is AssistantAnalyticsPeriod {
  return value === "today" || value === "7d" || value === "30d" || value === "90d";
}
