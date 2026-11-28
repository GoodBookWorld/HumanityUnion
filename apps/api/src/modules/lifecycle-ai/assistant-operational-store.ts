/**
 * HU-AI-06B — daily Assistant aggregates and shared external limits.
 *
 * Analytics documents contain counters only. Limiter documents are a separate
 * collection and are not returned to Admin except as global totals.
 * Memory mode is the local stand-in when Mongo is not configured. Production
 * without Mongo fails closed for external reservation.
 */
import { createHash } from "node:crypto";

import { MONGO_COLLECTIONS } from "../../infrastructure/mongodb/mongo-collections.js";
import { isMongoConfigured } from "../../infrastructure/mongodb/mongo-config.js";
import { connectMongoClient } from "../../infrastructure/mongodb/mongo-connection.js";
import { getMongoCollection } from "../../infrastructure/mongodb/mongo-database.js";
import { nanoUsdFromReportedTokens, reserveNanoUsdForAttempt } from "./assistant-expenditure.js";
import { readIntelligencePolicyAvailability } from "./intelligence-policy.js";
import { resolveLifecycleAiConfig } from "./lifecycle-ai.config.js";

export type AssistantAnalyticsPath = "native" | "deterministic" | "supplementary" | "generative";
export type AssistantFallbackKind = "none" | "provider_failure" | "budget_limit";

export interface AssistantLogicalIncrement {
  readonly anonymous: boolean;
  readonly success: boolean;
  readonly category: string;
  readonly surface: string;
  readonly operation: string;
  readonly locale: string;
  readonly moduleIds: readonly string[];
  readonly path: AssistantAnalyticsPath;
  readonly knowledgeGap: boolean;
  readonly clarification: boolean;
  readonly restricted: boolean;
  readonly providerError: boolean;
  readonly validationFailure: boolean;
  readonly fallback: AssistantFallbackKind;
  readonly intentionalDeterministic: boolean;
  readonly serverDurationMs: number;
  readonly providerDurationMs: number;
  readonly providerDurationReports: number;
  readonly transportAttempts: number;
  readonly transportRetries: number;
  readonly inputTokens: number;
  readonly inputTokenReports: number;
  readonly outputTokens: number;
  readonly outputTokenReports: number;
  readonly thinkingTokens: number;
  readonly thinkingTokenReports: number;
  readonly usageMetadataReports: number;
  readonly policyVersion: string | null;
  readonly corpusVersion: string | null;
  readonly contractVersion: string | null;
}

export interface AssistantAnalyticsDay {
  readonly day: string;
  logicalRequests: number;
  anonymousRequests: number;
  authenticatedRequests: number;
  successfulRequests: number;
  unsuccessfulRequests: number;
  knowledgeGaps: number;
  clarifications: number;
  restrictedRequests: number;
  rateLimitRejections: number;
  providerErrors: number;
  validationFailures: number;
  providerFailureFallbacks: number;
  budgetLimitFallbacks: number;
  intentionalDeterministic: number;
  pathNative: number;
  pathDeterministic: number;
  pathSupplementary: number;
  pathGenerative: number;
  externalLogicalRequests: number;
  transportAttempts: number;
  transportRetries: number;
  serverDurationMsSum: number;
  serverDurationReports: number;
  providerDurationMsSum: number;
  providerDurationReports: number;
  inputTokens: number;
  inputTokenReports: number;
  outputTokens: number;
  outputTokenReports: number;
  thinkingTokens: number;
  thinkingTokenReports: number;
  usageMetadataReports: number;
  estimatedNanoUsd: number;
  categories: Record<string, number>;
  surfaces: Record<string, number>;
  operations: Record<string, number>;
  locales: Record<string, number>;
  modules: Record<string, number>;
  policyVersions: Record<string, number>;
  corpusVersions: Record<string, number>;
  contractVersions: Record<string, number>;
}

export interface AssistantLimitSnapshot {
  readonly attempts: number;
  readonly reservedNanoUsd: number;
  readonly anonymousRequests: number;
}

type LimitDecision = "allowed" | "denied" | "unavailable";

interface LimitDocument {
  _id: string;
  kind: "global" | "participant" | "anonymous";
  day: string;
  attempts: number;
  reservedNanoUsd: number;
  expireAt: Date;
}

const memoryDays = new Map<string, AssistantAnalyticsDay>();
const memoryLimits = new Map<string, LimitDocument>();
let memoryMutex: Promise<void> = Promise.resolve();
let forceMemory = false;
let analyticsWritesFail = false;
let budgetUnavailable = false;
let nowOverride: Date | null = null;

function withMemoryMutex<T>(fn: () => T): Promise<T> {
  const run = memoryMutex.then(fn, fn);
  memoryMutex = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

export function utcAssistantDay(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}

export function assistantNow(): Date {
  return nowOverride ?? new Date();
}

export function setAssistantOperationalNowForTests(value: Date | null): void {
  nowOverride = value;
}

export function setAssistantOperationalStoreModeForTests(mode: "memory" | "auto"): void {
  forceMemory = mode === "memory";
}

export function setAssistantAnalyticsWritesFailForTests(value: boolean): void {
  analyticsWritesFail = value;
}

export function setAssistantBudgetUnavailableForTests(value: boolean): void {
  budgetUnavailable = value;
}

export function resetAssistantOperationalStoreForTests(): void {
  memoryDays.clear();
  memoryLimits.clear();
  memoryOperationalSettings = null;
  forceMemory = false;
  analyticsWritesFail = false;
  budgetUnavailable = false;
  operationsUnreadable = false;
  nowOverride = null;
}

export function readAssistantAnalyticsDaysForTests(): readonly AssistantAnalyticsDay[] {
  return [...memoryDays.values()];
}

function useMemoryStore(): boolean {
  if (forceMemory) return true;
  if (isMongoConfigured()) return false;
  return process.env.NODE_ENV !== "production" || process.env.NODE_TEST_ENV === "true";
}

function emptyDay(day: string): AssistantAnalyticsDay {
  return {
    day,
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

export function sanitizeAssistantDimension(value: string, fallback: string): string {
  const cleaned = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, "")
    .slice(0, 80);
  return cleaned || fallback;
}

/** Dots cannot appear in a Mongo field path. `1.1.0` is stored as `1dot1dot0`. */
export function assistantVersionKey(value: string): string {
  return sanitizeAssistantDimension(value.replaceAll(".", "dot"), "unknown");
}

function addMap(target: Record<string, number>, key: string, amount = 1): void {
  target[key] = (target[key] ?? 0) + amount;
}

function applyLogical(day: AssistantAnalyticsDay, input: AssistantLogicalIncrement): void {
  day.logicalRequests += 1;
  if (input.anonymous) day.anonymousRequests += 1;
  else day.authenticatedRequests += 1;
  if (input.success) day.successfulRequests += 1;
  else day.unsuccessfulRequests += 1;
  if (input.knowledgeGap) day.knowledgeGaps += 1;
  if (input.clarification) day.clarifications += 1;
  if (input.restricted) day.restrictedRequests += 1;
  if (input.providerError) day.providerErrors += 1;
  if (input.validationFailure) day.validationFailures += 1;
  if (input.fallback === "provider_failure") day.providerFailureFallbacks += 1;
  if (input.fallback === "budget_limit") day.budgetLimitFallbacks += 1;
  if (input.intentionalDeterministic) day.intentionalDeterministic += 1;
  if (input.path === "native") day.pathNative += 1;
  if (input.path === "deterministic") day.pathDeterministic += 1;
  if (input.path === "supplementary") day.pathSupplementary += 1;
  if (input.path === "generative") day.pathGenerative += 1;
  if (input.transportAttempts > 0) day.externalLogicalRequests += 1;
  day.transportAttempts += input.transportAttempts;
  day.transportRetries += input.transportRetries;
  day.serverDurationMsSum += Math.max(0, input.serverDurationMs);
  day.serverDurationReports += 1;
  if (input.providerDurationReports > 0) {
    day.providerDurationMsSum += Math.max(0, input.providerDurationMs);
    day.providerDurationReports += input.providerDurationReports;
  }
  if (input.inputTokenReports > 0) {
    day.inputTokens += input.inputTokens;
    day.inputTokenReports += input.inputTokenReports;
  }
  if (input.outputTokenReports > 0) {
    day.outputTokens += input.outputTokens;
    day.outputTokenReports += input.outputTokenReports;
  }
  if (input.thinkingTokenReports > 0) {
    day.thinkingTokens += input.thinkingTokens;
    day.thinkingTokenReports += input.thinkingTokenReports;
  }
  if (input.usageMetadataReports > 0) {
    day.usageMetadataReports += input.usageMetadataReports;
    day.estimatedNanoUsd += nanoUsdFromReportedTokens({
      inputTokens: input.inputTokenReports > 0 ? input.inputTokens : 0,
      outputTokens: input.outputTokenReports > 0 ? input.outputTokens : 0,
      thinkingTokens: input.thinkingTokenReports > 0 ? input.thinkingTokens : 0,
    });
  }
  addMap(day.categories, sanitizeAssistantDimension(input.category, "unknown"));
  addMap(day.surfaces, sanitizeAssistantDimension(input.surface, "unknown"));
  addMap(day.operations, sanitizeAssistantDimension(input.operation, "unknown"));
  addMap(day.locales, sanitizeAssistantDimension(input.locale, "und"));
  const seen = new Set<string>();
  for (const moduleId of input.moduleIds) {
    const key = sanitizeAssistantDimension(moduleId, "");
    if (!key || seen.has(key)) continue;
    seen.add(key);
    addMap(day.modules, key);
  }
  if (input.policyVersion) addMap(day.policyVersions, assistantVersionKey(input.policyVersion));
  if (input.corpusVersion) addMap(day.corpusVersions, assistantVersionKey(input.corpusVersion));
  if (input.contractVersion) addMap(day.contractVersions, assistantVersionKey(input.contractVersion));
}

function logicalIncrements(input: AssistantLogicalIncrement): Record<string, number> {
  const inc: Record<string, number> = { logicalRequests: 1, serverDurationReports: 1 };
  inc.serverDurationMsSum = Math.max(0, input.serverDurationMs);
  if (input.anonymous) inc.anonymousRequests = 1;
  else inc.authenticatedRequests = 1;
  if (input.success) inc.successfulRequests = 1;
  else inc.unsuccessfulRequests = 1;
  if (input.knowledgeGap) inc.knowledgeGaps = 1;
  if (input.clarification) inc.clarifications = 1;
  if (input.restricted) inc.restrictedRequests = 1;
  if (input.providerError) inc.providerErrors = 1;
  if (input.validationFailure) inc.validationFailures = 1;
  if (input.fallback === "provider_failure") inc.providerFailureFallbacks = 1;
  if (input.fallback === "budget_limit") inc.budgetLimitFallbacks = 1;
  if (input.intentionalDeterministic) inc.intentionalDeterministic = 1;
  if (input.path === "native") inc.pathNative = 1;
  if (input.path === "deterministic") inc.pathDeterministic = 1;
  if (input.path === "supplementary") inc.pathSupplementary = 1;
  if (input.path === "generative") inc.pathGenerative = 1;
  if (input.transportAttempts > 0) inc.externalLogicalRequests = 1;
  if (input.transportAttempts > 0) inc.transportAttempts = input.transportAttempts;
  if (input.transportRetries > 0) inc.transportRetries = input.transportRetries;
  if (input.providerDurationReports > 0) {
    inc.providerDurationMsSum = Math.max(0, input.providerDurationMs);
    inc.providerDurationReports = input.providerDurationReports;
  }
  if (input.inputTokenReports > 0) {
    inc.inputTokens = input.inputTokens;
    inc.inputTokenReports = input.inputTokenReports;
  }
  if (input.outputTokenReports > 0) {
    inc.outputTokens = input.outputTokens;
    inc.outputTokenReports = input.outputTokenReports;
  }
  if (input.thinkingTokenReports > 0) {
    inc.thinkingTokens = input.thinkingTokens;
    inc.thinkingTokenReports = input.thinkingTokenReports;
  }
  if (input.usageMetadataReports > 0) {
    inc.usageMetadataReports = input.usageMetadataReports;
    inc.estimatedNanoUsd = nanoUsdFromReportedTokens({
      inputTokens: input.inputTokenReports > 0 ? input.inputTokens : 0,
      outputTokens: input.outputTokenReports > 0 ? input.outputTokens : 0,
      thinkingTokens: input.thinkingTokenReports > 0 ? input.thinkingTokens : 0,
    });
  }
  const category = sanitizeAssistantDimension(input.category, "unknown");
  const surface = sanitizeAssistantDimension(input.surface, "unknown");
  const operation = sanitizeAssistantDimension(input.operation, "unknown");
  const locale = sanitizeAssistantDimension(input.locale, "und");
  inc[`categories.${category}`] = 1;
  inc[`surfaces.${surface}`] = 1;
  inc[`operations.${operation}`] = 1;
  inc[`locales.${locale}`] = 1;
  const seen = new Set<string>();
  for (const moduleId of input.moduleIds) {
    const key = sanitizeAssistantDimension(moduleId, "");
    if (!key || seen.has(key)) continue;
    seen.add(key);
    inc[`modules.${key}`] = (inc[`modules.${key}`] ?? 0) + 1;
  }
  if (input.policyVersion) inc[`policyVersions.${assistantVersionKey(input.policyVersion)}`] = 1;
  if (input.corpusVersion) inc[`corpusVersions.${assistantVersionKey(input.corpusVersion)}`] = 1;
  if (input.contractVersion) inc[`contractVersions.${assistantVersionKey(input.contractVersion)}`] = 1;
  return inc;
}

function analyticsCollection() {
  return getMongoCollection<AssistantAnalyticsDay & { _id: string }>(
    MONGO_COLLECTIONS.assistantAnalyticsDaily,
  );
}

function limitsCollection() {
  return getMongoCollection<LimitDocument>(MONGO_COLLECTIONS.assistantExternalLimits);
}

async function ensureMongo(): Promise<boolean> {
  if (useMemoryStore()) return false;
  if (!isMongoConfigured()) return false;
  await connectMongoClient();
  return true;
}

export async function incrementAssistantLogicalDay(input: AssistantLogicalIncrement): Promise<void> {
  if (analyticsWritesFail) {
    throw new Error("Assistant analytics write failed.");
  }
  const day = utcAssistantDay(assistantNow());
  if (!(await ensureMongo())) {
    await withMemoryMutex(() => {
      const current = memoryDays.get(day) ?? emptyDay(day);
      applyLogical(current, input);
      memoryDays.set(day, current);
    });
    return;
  }
  await analyticsCollection().updateOne(
    { _id: day },
    {
      $inc: logicalIncrements(input),
      $set: { day, updatedAt: new Date().toISOString() },
      $setOnInsert: { createdAt: new Date().toISOString() },
    },
    { upsert: true },
  );
}

export async function incrementAssistantRateLimitRejection(): Promise<void> {
  if (analyticsWritesFail) {
    throw new Error("Assistant analytics write failed.");
  }
  const day = utcAssistantDay(assistantNow());
  if (!(await ensureMongo())) {
    await withMemoryMutex(() => {
      const current = memoryDays.get(day) ?? emptyDay(day);
      current.rateLimitRejections += 1;
      memoryDays.set(day, current);
    });
    return;
  }
  await analyticsCollection().updateOne(
    { _id: day },
    {
      $inc: { rateLimitRejections: 1 },
      $set: { day, updatedAt: new Date().toISOString() },
      $setOnInsert: { createdAt: new Date().toISOString() },
    },
    { upsert: true },
  );
}

export async function readAssistantAnalyticsDays(days: readonly string[]): Promise<AssistantAnalyticsDay[]> {
  if (!(await ensureMongo())) {
    return days.flatMap((day) => {
      const found = memoryDays.get(day);
      return found ? [found] : [];
    });
  }
  const docs = await analyticsCollection()
    .find({ _id: { $in: [...days] } })
    .toArray();
  return docs.map((doc) => normalizeMongoDay(doc));
}

function mapCount(value: unknown): Record<string, number> {
  if (!value || typeof value !== "object") return {};
  const out: Record<string, number> = {};
  for (const [key, count] of Object.entries(value as Record<string, unknown>)) {
    if (typeof count === "number" && Number.isFinite(count)) out[key] = count;
  }
  return out;
}

function numberField(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function normalizeMongoDay(doc: AssistantAnalyticsDay & { _id: string }): AssistantAnalyticsDay {
  const base = emptyDay(String(doc.day || doc._id));
  return {
    ...base,
    logicalRequests: numberField(doc.logicalRequests),
    anonymousRequests: numberField(doc.anonymousRequests),
    authenticatedRequests: numberField(doc.authenticatedRequests),
    successfulRequests: numberField(doc.successfulRequests),
    unsuccessfulRequests: numberField(doc.unsuccessfulRequests),
    knowledgeGaps: numberField(doc.knowledgeGaps),
    clarifications: numberField(doc.clarifications),
    restrictedRequests: numberField(doc.restrictedRequests),
    rateLimitRejections: numberField(doc.rateLimitRejections),
    providerErrors: numberField(doc.providerErrors),
    validationFailures: numberField(doc.validationFailures),
    providerFailureFallbacks: numberField(doc.providerFailureFallbacks),
    budgetLimitFallbacks: numberField(doc.budgetLimitFallbacks),
    intentionalDeterministic: numberField(doc.intentionalDeterministic),
    pathNative: numberField(doc.pathNative),
    pathDeterministic: numberField(doc.pathDeterministic),
    pathSupplementary: numberField(doc.pathSupplementary),
    pathGenerative: numberField(doc.pathGenerative),
    externalLogicalRequests: numberField(doc.externalLogicalRequests),
    transportAttempts: numberField(doc.transportAttempts),
    transportRetries: numberField(doc.transportRetries),
    serverDurationMsSum: numberField(doc.serverDurationMsSum),
    serverDurationReports: numberField(doc.serverDurationReports),
    providerDurationMsSum: numberField(doc.providerDurationMsSum),
    providerDurationReports: numberField(doc.providerDurationReports),
    inputTokens: numberField(doc.inputTokens),
    inputTokenReports: numberField(doc.inputTokenReports),
    outputTokens: numberField(doc.outputTokens),
    outputTokenReports: numberField(doc.outputTokenReports),
    thinkingTokens: numberField(doc.thinkingTokens),
    thinkingTokenReports: numberField(doc.thinkingTokenReports),
    usageMetadataReports: numberField(doc.usageMetadataReports),
    estimatedNanoUsd: numberField(doc.estimatedNanoUsd),
    categories: mapCount(doc.categories),
    surfaces: mapCount(doc.surfaces),
    operations: mapCount(doc.operations),
    locales: mapCount(doc.locales),
    modules: mapCount(doc.modules),
    policyVersions: mapCount(doc.policyVersions),
    corpusVersions: mapCount(doc.corpusVersions),
    contractVersions: mapCount(doc.contractVersions),
  };
}

function limitExpiry(day: string): Date {
  const start = new Date(`${day}T00:00:00.000Z`);
  start.setUTCDate(start.getUTCDate() + 3);
  return start;
}

function hashSubject(subject: string): string {
  return createHash("sha256").update(subject).digest("hex").slice(0, 32);
}

function freshLimit(id: string): LimitDocument | null {
  const doc = memoryLimits.get(id);
  if (!doc) return null;
  if (doc.expireAt.getTime() <= assistantNow().getTime()) {
    memoryLimits.delete(id);
    return null;
  }
  return doc;
}

async function claimMemoryLimit(input: {
  readonly id: string;
  readonly kind: LimitDocument["kind"];
  readonly day: string;
  readonly attempts: number;
  readonly reservedNanoUsd: number;
  readonly maxAttempts: number;
  readonly maxReservedNanoUsd: number | null;
}): Promise<boolean> {
  return withMemoryMutex(() => {
    const existing = freshLimit(input.id);
    const attempts = existing?.attempts ?? 0;
    const reserved = existing?.reservedNanoUsd ?? 0;
    if (attempts + input.attempts > input.maxAttempts) return false;
    if (
      input.maxReservedNanoUsd !== null &&
      reserved + input.reservedNanoUsd > input.maxReservedNanoUsd
    ) {
      return false;
    }
    memoryLimits.set(input.id, {
      _id: input.id,
      kind: input.kind,
      day: input.day,
      attempts: attempts + input.attempts,
      reservedNanoUsd: reserved + input.reservedNanoUsd,
      expireAt: limitExpiry(input.day),
    });
    return true;
  });
}

function isDuplicateKey(error: unknown): boolean {
  return Boolean(
    error &&
      typeof error === "object" &&
      "code" in error &&
      (error as { code?: number }).code === 11000,
  );
}

async function claimMongoLimit(input: {
  readonly id: string;
  readonly kind: LimitDocument["kind"];
  readonly day: string;
  readonly attempts: number;
  readonly reservedNanoUsd: number;
  readonly maxAttempts: number;
  readonly maxReservedNanoUsd: number | null;
}): Promise<boolean> {
  const filter: Record<string, unknown> = {
    _id: input.id,
    attempts: { $lte: input.maxAttempts - input.attempts },
  };
  if (input.maxReservedNanoUsd !== null) {
    filter.reservedNanoUsd = { $lte: input.maxReservedNanoUsd - input.reservedNanoUsd };
  }
  const update = {
    $inc: { attempts: input.attempts, reservedNanoUsd: input.reservedNanoUsd },
    $setOnInsert: {
      kind: input.kind,
      day: input.day,
      expireAt: limitExpiry(input.day),
    },
  };
  const attempt = (upsert: boolean) =>
    limitsCollection().findOneAndUpdate(filter, update, { upsert, returnDocument: "after" });
  try {
    const first = await attempt(true);
    if (first) return true;
    const current = await limitsCollection().findOne({ _id: input.id });
    if (!current) return false;
    if ((current.attempts ?? 0) + input.attempts > input.maxAttempts) return false;
    if (
      input.maxReservedNanoUsd !== null &&
      (current.reservedNanoUsd ?? 0) + input.reservedNanoUsd > input.maxReservedNanoUsd
    ) {
      return false;
    }
    return Boolean(await attempt(false));
  } catch (error) {
    if (!isDuplicateKey(error)) throw error;
    return Boolean(await attempt(false));
  }
}

async function releaseLimit(id: string, attempts: number, reservedNanoUsd: number): Promise<void> {
  if (!(await ensureMongo())) {
    await withMemoryMutex(() => {
      const existing = freshLimit(id);
      if (!existing) return;
      existing.attempts = Math.max(0, existing.attempts - attempts);
      existing.reservedNanoUsd = Math.max(0, existing.reservedNanoUsd - reservedNanoUsd);
    });
    return;
  }
  await limitsCollection().updateOne(
    { _id: id },
    { $inc: { attempts: -attempts, reservedNanoUsd: -reservedNanoUsd } },
  );
}

const OPERATIONAL_SETTINGS_ID = "operational-settings";

export interface AssistantOperationalSettingsUpdate {
  readonly dailyBudgetUsd: number;
  readonly globalAttemptsPerDay: number;
  readonly participantAttemptsPerDay: number;
  readonly anonymousRequestsPerDay: number;
  readonly generativeEnabled: boolean;
  readonly supplementaryEnabled: boolean;
}

export interface EffectiveAssistantOperations {
  readonly readable: boolean;
  readonly dailyBudgetUsd: number;
  readonly globalAttemptsPerDay: number;
  readonly participantAttemptsPerDay: number;
  readonly anonymousRequestsPerDay: number;
  readonly generativeEnabled: boolean;
  readonly supplementaryEnabled: boolean;
  readonly serverDailyBudgetUsd: number;
  readonly serverGlobalAttemptsPerDay: number;
  readonly serverParticipantAttemptsPerDay: number;
  readonly serverAnonymousRequestsPerDay: number;
  readonly serverGenerativeAvailable: boolean;
  readonly serverSupplementaryAvailable: boolean;
}

interface StoredOperationalSettings extends AssistantOperationalSettingsUpdate {
  readonly updatedAt: string;
}

let memoryOperationalSettings: StoredOperationalSettings | null = null;
let operationsUnreadable = false;

export function setAssistantOperationsUnreadableForTests(value: boolean): void {
  operationsUnreadable = value;
}

function serverGenerativeAvailable(): boolean {
  const config = resolveLifecycleAiConfig();
  return (
    config.provider === "gemini" &&
    Boolean(config.geminiApiKey) &&
    readIntelligencePolicyAvailability().available
  );
}

function serverSupplementaryAvailable(): boolean {
  const raw = (process.env.LIFECYCLE_AI_ESCALATION ?? "").trim().toLowerCase();
  const escalation = raw === "on" || raw === "true" || raw === "1";
  return serverGenerativeAvailable() && escalation;
}

function clampToCeiling(value: number, ceiling: number): number {
  if (!Number.isFinite(value) || value < 0) return ceiling;
  return Math.min(value, ceiling);
}

async function readStoredOperationalSettings(): Promise<StoredOperationalSettings | null> {
  if (operationsUnreadable) throw new Error("operational settings unreadable");
  const mongoReady = await ensureMongo();
  if (!useMemoryStore() && !mongoReady) throw new Error("operational settings store unavailable");
  if (!mongoReady) return memoryOperationalSettings;
  const doc = await limitsCollection().findOne({ _id: OPERATIONAL_SETTINGS_ID });
  if (!doc || doc.kind === "global" || doc.kind === "participant" || doc.kind === "anonymous") return null;
  const record = doc as unknown as { settings?: StoredOperationalSettings };
  return record.settings ?? null;
}

export async function readEffectiveAssistantOperations(): Promise<EffectiveAssistantOperations> {
  const config = resolveLifecycleAiConfig();
  const serverGenerative = serverGenerativeAvailable();
  const serverSupplementary = serverSupplementaryAvailable();
  const ceiling = {
    dailyBudgetUsd: config.externalMaxUsdPerDay,
    globalAttemptsPerDay: config.externalMaxAttemptsPerDay,
    participantAttemptsPerDay: config.externalMaxAttemptsPerParticipantPerDay,
    anonymousRequestsPerDay: config.anonymousMaxRequestsPerDay,
    serverGenerativeAvailable: serverGenerative,
    serverSupplementaryAvailable: serverSupplementary,
  };
  try {
    const stored = await readStoredOperationalSettings();
    return {
      readable: true,
      dailyBudgetUsd: stored ? clampToCeiling(stored.dailyBudgetUsd, ceiling.dailyBudgetUsd) : ceiling.dailyBudgetUsd,
      globalAttemptsPerDay: stored ? clampToCeiling(stored.globalAttemptsPerDay, ceiling.globalAttemptsPerDay) : ceiling.globalAttemptsPerDay,
      participantAttemptsPerDay: stored
        ? clampToCeiling(stored.participantAttemptsPerDay, ceiling.participantAttemptsPerDay)
        : ceiling.participantAttemptsPerDay,
      anonymousRequestsPerDay: stored
        ? clampToCeiling(stored.anonymousRequestsPerDay, ceiling.anonymousRequestsPerDay)
        : ceiling.anonymousRequestsPerDay,
      generativeEnabled: serverGenerative && (stored?.generativeEnabled ?? true),
      supplementaryEnabled: serverSupplementary && (stored?.supplementaryEnabled ?? true),
      serverDailyBudgetUsd: ceiling.dailyBudgetUsd,
      serverGlobalAttemptsPerDay: ceiling.globalAttemptsPerDay,
      serverParticipantAttemptsPerDay: ceiling.participantAttemptsPerDay,
      serverAnonymousRequestsPerDay: ceiling.anonymousRequestsPerDay,
      serverGenerativeAvailable: serverGenerative,
      serverSupplementaryAvailable: serverSupplementary,
    };
  } catch {
    return {
      readable: false,
      dailyBudgetUsd: 0,
      globalAttemptsPerDay: 0,
      participantAttemptsPerDay: 0,
      anonymousRequestsPerDay: ceiling.anonymousRequestsPerDay,
      generativeEnabled: false,
      supplementaryEnabled: false,
      serverDailyBudgetUsd: ceiling.dailyBudgetUsd,
      serverGlobalAttemptsPerDay: ceiling.globalAttemptsPerDay,
      serverParticipantAttemptsPerDay: ceiling.participantAttemptsPerDay,
      serverAnonymousRequestsPerDay: ceiling.anonymousRequestsPerDay,
      serverGenerativeAvailable: serverGenerative,
      serverSupplementaryAvailable: serverSupplementary,
    };
  }
}

export async function saveAssistantOperationalSettings(
  update: AssistantOperationalSettingsUpdate,
): Promise<EffectiveAssistantOperations> {
  const effectiveCeiling = await readEffectiveAssistantOperations();
  if (!effectiveCeiling.readable) throw new Error("operational settings store unavailable");
  const next: StoredOperationalSettings = {
    dailyBudgetUsd: clampToCeiling(update.dailyBudgetUsd, effectiveCeiling.serverDailyBudgetUsd),
    globalAttemptsPerDay: clampToCeiling(update.globalAttemptsPerDay, effectiveCeiling.serverGlobalAttemptsPerDay),
    participantAttemptsPerDay: clampToCeiling(
      update.participantAttemptsPerDay,
      effectiveCeiling.serverParticipantAttemptsPerDay,
    ),
    anonymousRequestsPerDay: clampToCeiling(
      update.anonymousRequestsPerDay,
      effectiveCeiling.serverAnonymousRequestsPerDay,
    ),
    generativeEnabled: update.generativeEnabled,
    supplementaryEnabled: update.supplementaryEnabled,
    updatedAt: new Date().toISOString(),
  };
  const mongoReady = await ensureMongo();
  if (!useMemoryStore() && !mongoReady) throw new Error("operational settings store unavailable");
  if (!mongoReady) {
    memoryOperationalSettings = next;
    return readEffectiveAssistantOperations();
  }
  await limitsCollection().updateOne(
    { _id: OPERATIONAL_SETTINGS_ID },
    { $set: { kind: "settings", settings: next } as never },
    { upsert: true },
  );
  return readEffectiveAssistantOperations();
}

export async function readAssistantEstimatedNanoUsd(): Promise<number | null> {
  const day = utcAssistantDay(assistantNow());
  try {
    const mongoReady = await ensureMongo();
    if (!useMemoryStore() && !mongoReady) return null;
    if (!mongoReady) {
      const stored = memoryDays.get(day);
      if (!stored || stored.usageMetadataReports <= 0) return null;
      return stored.estimatedNanoUsd;
    }
    const doc = await analyticsCollection().findOne({ _id: day });
    if (!doc || numberField(doc.usageMetadataReports) <= 0) return null;
    return numberField(doc.estimatedNanoUsd);
  } catch {
    return null;
  }
}

export async function reserveAssistantExternalAttempt(input: {
  readonly subject: string;
  readonly promptChars: number;
  readonly maxOutputTokens: number;
}): Promise<Exclude<LimitDecision, "allowed"> | "reserved"> {
  if (budgetUnavailable) return "unavailable";
  const operations = await readEffectiveAssistantOperations();
  if (!operations.readable) return "unavailable";
  const day = utcAssistantDay(assistantNow());
  const reservedNanoUsd = reserveNanoUsdForAttempt(input.promptChars, input.maxOutputTokens);
  const maxNano = Math.round(operations.dailyBudgetUsd * 1_000_000_000);
  const subject = input.subject.trim();
  if (!subject && process.env.NODE_ENV === "production" && process.env.NODE_TEST_ENV !== "true") {
    return "denied";
  }
  let mongoReady = false;
  try {
    mongoReady = await ensureMongo();
  } catch {
    return "unavailable";
  }
  if (!useMemoryStore() && !mongoReady) return "unavailable";

  const participantId = subject ? `participant:${hashSubject(subject)}:${day}` : "";
  const globalId = `global:${day}`;
  const claim = mongoReady ? claimMongoLimit : claimMemoryLimit;
  try {
    if (participantId) {
      const participantOk = await claim({
        id: participantId,
        kind: "participant",
        day,
        attempts: 1,
        reservedNanoUsd: 0,
        maxAttempts: operations.participantAttemptsPerDay,
        maxReservedNanoUsd: null,
      });
      if (!participantOk) return "denied";
    }
    const globalOk = await claim({
      id: globalId,
      kind: "global",
      day,
      attempts: 1,
      reservedNanoUsd,
      maxAttempts: operations.globalAttemptsPerDay,
      maxReservedNanoUsd: maxNano,
    });
    if (!globalOk) {
      if (participantId) await releaseLimit(participantId, 1, 0);
      return "denied";
    }
    return "reserved";
  } catch {
    return "unavailable";
  }
}

export async function consumeAssistantAnonymousRequest(): Promise<LimitDecision> {
  const operations = await readEffectiveAssistantOperations();
  const config = resolveLifecycleAiConfig();
  const anonymousMax = operations.readable
    ? operations.anonymousRequestsPerDay
    : config.anonymousMaxRequestsPerDay;
  const day = utcAssistantDay(assistantNow());
  const id = `anonymous:${day}`;
  try {
    const mongoReady = await ensureMongo();
    if (!useMemoryStore() && !mongoReady) return "unavailable";
    const claim = mongoReady ? claimMongoLimit : claimMemoryLimit;
    const ok = await claim({
      id,
      kind: "anonymous",
      day,
      attempts: 1,
      reservedNanoUsd: 0,
      maxAttempts: anonymousMax,
      maxReservedNanoUsd: null,
    });
    return ok ? "allowed" : "denied";
  } catch {
    return "unavailable";
  }
}

export async function readAssistantLimitConsumption(): Promise<AssistantLimitSnapshot | null> {
  const day = utcAssistantDay(assistantNow());
  try {
    const mongoReady = await ensureMongo();
    if (!useMemoryStore() && !mongoReady) return null;
    if (!mongoReady) {
      const global = freshLimit(`global:${day}`);
      const anonymous = freshLimit(`anonymous:${day}`);
      return {
        attempts: global?.attempts ?? 0,
        reservedNanoUsd: global?.reservedNanoUsd ?? 0,
        anonymousRequests: anonymous?.attempts ?? 0,
      };
    }
    const docs = await limitsCollection()
      .find({ _id: { $in: [`global:${day}`, `anonymous:${day}`] } })
      .toArray();
    const global = docs.find((doc) => doc.kind === "global");
    const anonymous = docs.find((doc) => doc.kind === "anonymous");
    return {
      attempts: global?.attempts ?? 0,
      reservedNanoUsd: global?.reservedNanoUsd ?? 0,
      anonymousRequests: anonymous?.attempts ?? 0,
    };
  } catch {
    return null;
  }
}
