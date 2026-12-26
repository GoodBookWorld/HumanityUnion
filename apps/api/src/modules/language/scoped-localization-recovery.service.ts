import { randomUUID } from "node:crypto";
import type {
  LanguageRegistryRecord, LocalizationRecoveryIdentity, LocalizationRecoveryPreview, LocalizationRecoveryRun,
} from "@hu/types";
import { type ClientSession, MongoServerError } from "mongodb";

import { runMongoTransaction } from "../../infrastructure/mongodb/mongo-transaction.js";
import { AdministrationValidationError } from "../administration/administration.errors.js";
import { record as recordAudit } from "../administration/audit.service.js";
import { WebUiMessagePackRevisionConflictError } from "../web-ui-message-packs/web-ui-message-pack.errors.js";
import {
  fenceGeminiPricingForRecovery, readWebUiGeminiPricingSettings,
} from "../web-ui-message-packs/web-ui-gemini-pricing.js";
import {
  authorizeGroupedItemDispatchInTransaction,
  type GroupedRecoveryItemAuthorization,
} from "./grouped-localization-recovery-store.js";
import { LanguageRegistryNotFoundError } from "./language-registry/language-registry.errors.js";
import { loadAdminPersistedLanguageForDiagnostics } from "./language-registry/language-registry.service.js";
import { effectiveLocalizationProviderMinIntervalMs } from "./localization-provider-governor.js";
import {
  parseLocalizationRecoveryIdentity, RECOVERY_APPROVAL_TTL_MS, RECOVERY_CT_MAX_REQUESTS,
  RECOVERY_EXECUTION_TTL_MS, RECOVERY_MAX_ESTIMATED_MICROS, RECOVERY_MAX_OUTPUT_TOKENS,
  RECOVERY_MAX_REQUEST_BYTES, RECOVERY_MAX_REQUESTS, recoveryBasis, recoveryIdentityDigest,
  recoveryUsdMicros,
} from "./scoped-localization-recovery-contract.js";
import { approvedRecoveryModel, enqueueScopedRecovery, inspectScopedRecovery } from "./scoped-localization-recovery-evidence.js";
import {
  insertRecoveryRun, projectRecoveryRun, type RecoveryRunDocument,
  recoveryReadOptions, recoveryRuns, recoveryTransaction,
} from "./scoped-localization-recovery-store.js";

const STALE = "Recovery evidence, pricing, or approval changed. Run a fresh preview.";
const idPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const MAX_OFFERS = 64;

function minimumPlannedExecutionWindowMs(
  owner: LocalizationRecoveryIdentity["owner"],
  maxRequests: number,
  providerTimeoutMs: number,
): number {
  if (owner !== "ct" || maxRequests <= 1) return 0;
  return (maxRequests - 1) * effectiveLocalizationProviderMinIntervalMs() + providerTimeoutMs;
}

function isEligible(record: LanguageRegistryRecord): boolean {
  return record.enabled && record.contentTranslationEnabled && record.locale.toLowerCase() !== "en";
}

type RecoveryOffer = {
  actorUserId: string;
  languageId: string;
  registryRevision: string;
  identity: LocalizationRecoveryIdentity;
  basis: string;
  pricingRevision: string;
  expiresAt: number;
  maxOutputTokens: number;
  providerTimeoutMs: number;
  estimatedUsdMicros: number;
};

const offers = new Map<string, RecoveryOffer>();
const changed = (reason = STALE) => new WebUiMessagePackRevisionConflictError(reason);

type ScopedApprovalBeforeTxHook = (input: {
  runId: string;
  identity: LocalizationRecoveryIdentity;
  groupedAuthorization?: GroupedRecoveryItemAuthorization;
}) => Promise<void>;

type ScopedApprovalInsideTxHook = (input: {
  runId: string;
  identity: LocalizationRecoveryIdentity;
  attempt: number;
  phase: "before_authorize" | "before_commit";
  session: ClientSession;
  groupedAuthorization?: GroupedRecoveryItemAuthorization;
}) => Promise<void>;

let beforeApprovalTxHook: ScopedApprovalBeforeTxHook | null = null;
let insideApprovalTxHook: ScopedApprovalInsideTxHook | null = null;

/** Test-only hook invoked right after non-transactional checks and before the approval transaction. */
export function setBeforeScopedApprovalTxHookForTests(hook: ScopedApprovalBeforeTxHook | null): void {
  if (hook && process.env.NODE_TEST_ENV !== "true") {
    throw new Error("Scoped approval test hooks are unavailable outside test mode.");
  }
  beforeApprovalTxHook = hook;
}

/** Test-only hook invoked inside the approval transaction after linkage/run creation/enqueue and before commit. */
export function setInsideScopedApprovalTxHookForTests(hook: ScopedApprovalInsideTxHook | null): void {
  if (hook && process.env.NODE_TEST_ENV !== "true") {
    throw new Error("Scoped approval test hooks are unavailable outside test mode.");
  }
  insideApprovalTxHook = hook;
}

export type QualifiedScopedRecovery = {
  readonly identity: LocalizationRecoveryIdentity;
  readonly state: LocalizationRecoveryPreview["state"];
  readonly reason: string;
  readonly basis?: string;
  readonly classification?: string;
  readonly maxRequests?: number;
  readonly estimatedUsdMicros?: number;
  readonly estimatedInputTokens?: number;
  readonly maxOutputTokens?: number;
  readonly operations?: readonly string[];
  readonly model?: string;
  readonly pricingRevision?: string;
  readonly languageId: string;
  readonly registryRevision: string;
  readonly locale: string;
};

export async function qualifyScopedLocalizationRecovery(input: {
  actorUserId: string; languageId: string; identity: unknown;
}): Promise<QualifiedScopedRecovery> {
  const { record } = await loadAdminPersistedLanguageForDiagnostics(input.actorUserId, input.languageId);
  const identity = parseLocalizationRecoveryIdentity(input.identity, record.locale);
  const base = {
    identity, languageId: record.languageId, registryRevision: record.updatedAt, locale: record.locale,
  };
  const config = approvedRecoveryModel();
  if (!isEligible(record) || !config) {
    return { ...base, state: "unavailable", reason: "Scoped recovery is unavailable for this locale or provider configuration." };
  }
  const pricing = await readWebUiGeminiPricingSettings();
  if (pricing.status !== "current" || !pricing.revision || pricing.policy.model !== config.geminiModel) {
    return { ...base, state: "unavailable", reason: "Verify Gemini pricing for the configured model before recovery." };
  }
  const evidence = await inspectScopedRecovery(identity);
  if (evidence.state !== "gap") return { ...base, state: "excluded", reason: evidence.reason };
  const plannedRequests = evidence.maxRequests;
  const outputLimit = evidence.maxOutputTokens;
  const inputEstimate = evidence.estimatedInputTokens;
  const requestLimit = identity.owner === "plp" ? RECOVERY_MAX_REQUESTS : RECOVERY_CT_MAX_REQUESTS;
  if (!Number.isSafeInteger(plannedRequests) || plannedRequests < 1 || plannedRequests > requestLimit ||
      evidence.operations.length === 0 ||
      !Number.isSafeInteger(inputEstimate) || inputEstimate < 1 ||
      inputEstimate > RECOVERY_MAX_REQUEST_BYTES * plannedRequests ||
      !Number.isSafeInteger(outputLimit) || outputLimit <= 0 || outputLimit > RECOVERY_MAX_OUTPUT_TOKENS ||
      (identity.owner === "plp" && outputLimit !== config.maxOutputTokens) ||
      (identity.owner === "ct" && outputLimit < config.maxOutputTokens)) {
    return { ...base, state: "excluded", reason: "This gap cannot be recovered within the supported execution limits." };
  }
  const estimatedUsdMicros = recoveryUsdMicros({
    ...pricing.policy, inputTokens: inputEstimate, generatedTokens: outputLimit * plannedRequests,
  });
  if (recoveryUsdMicros({
    ...pricing.policy, inputTokens: RECOVERY_MAX_REQUEST_BYTES, generatedTokens: outputLimit,
  }) > RECOVERY_MAX_ESTIMATED_MICROS) {
    return { ...base, state: "excluded", reason: "The configured rates and request limits exceed the recovery budget." };
  }
  const verifyByMs = Date.parse(pricing.policy.verifyBy);
  if (Date.now() >= verifyByMs) {
    return { ...base, state: "unavailable", reason: "Gemini pricing verification has expired." };
  }
  const availableExecutionMs = Math.min(RECOVERY_EXECUTION_TTL_MS, verifyByMs - Date.now());
  if (availableExecutionMs < minimumPlannedExecutionWindowMs(identity.owner, plannedRequests, config.timeoutMs)) {
    return { ...base, state: "excluded", reason: "Planned multi-request recovery exceeds the available authorization window." };
  }
  return {
    ...base, state: "ready", reason: evidence.reason, basis: recoveryBasis(evidence),
    classification: evidence.classification ?? evidence.reason, maxRequests: plannedRequests,
    estimatedUsdMicros, estimatedInputTokens: inputEstimate, maxOutputTokens: outputLimit,
    operations: evidence.operations, model: config.geminiModel, pricingRevision: pricing.revision,
  };
}

export async function previewScopedLocalizationRecovery(input: {
  actorUserId: string; languageId: string; identity: unknown;
}): Promise<LocalizationRecoveryPreview> {
  const qualified = await qualifyScopedLocalizationRecovery(input);
  if (qualified.state !== "ready" || !qualified.basis || !qualified.pricingRevision ||
      qualified.maxRequests == null || qualified.estimatedUsdMicros == null ||
      qualified.estimatedInputTokens == null || qualified.maxOutputTokens == null ||
      !qualified.operations || !qualified.model) {
    return { identity: qualified.identity, state: qualified.state, reason: qualified.reason };
  }
  const config = approvedRecoveryModel();
  if (!config) {
    return { identity: qualified.identity, state: "unavailable", reason: "Scoped recovery is unavailable for this locale or provider configuration." };
  }
  const pricing = await readWebUiGeminiPricingSettings();
  const token = randomUUID();
  const expiresAt = Math.min(Date.now() + RECOVERY_APPROVAL_TTL_MS, Date.parse(pricing.policy.verifyBy));
  if (expiresAt <= Date.now()) {
    return { identity: qualified.identity, state: "unavailable", reason: "Gemini pricing verification has expired." };
  }
  if (offers.size >= MAX_OFFERS) offers.delete(offers.keys().next().value!);
  offers.set(token, {
    actorUserId: input.actorUserId, languageId: qualified.languageId, registryRevision: qualified.registryRevision,
    identity: qualified.identity, basis: qualified.basis, pricingRevision: qualified.pricingRevision, expiresAt,
    maxOutputTokens: qualified.maxOutputTokens, providerTimeoutMs: config.timeoutMs,
    estimatedUsdMicros: qualified.estimatedUsdMicros,
  });
  const executionExpiresAt = Math.min(Date.now() + RECOVERY_EXECUTION_TTL_MS, Date.parse(pricing.policy.verifyBy));
  return {
    identity: qualified.identity, state: "ready", reason: qualified.reason, token, expiresAt: new Date(expiresAt).toISOString(),
    operations: qualified.operations, model: qualified.model,
    estimatedRequests: qualified.maxRequests, maxRequests: qualified.maxRequests, maxRetries: 0,
    estimatedInputTokens: qualified.estimatedInputTokens, maxOutputTokens: qualified.maxOutputTokens,
    maxRequestBytes: RECOVERY_MAX_REQUEST_BYTES,
    providerTimeoutMs: config.timeoutMs, executionWindowSeconds: RECOVERY_EXECUTION_TTL_MS / 1000,
    estimatedUsdMicros: qualified.estimatedUsdMicros, classification: qualified.classification,
    pricingRevision: qualified.pricingRevision, executionExpiresAt: new Date(executionExpiresAt).toISOString(),
  };
}

async function findRun(id: string) {
  return recoveryRuns().findOne({ _id: id, documentType: "run" }, recoveryReadOptions);
}

export async function approveScopedLocalizationRecovery(input: {
  actorUserId: string;
  languageId: string;
  token: unknown;
  /** Server-internal grouped execution ownership assertion. Never populated from client input. */
  groupedAuthorization?: GroupedRecoveryItemAuthorization;
}): Promise<LocalizationRecoveryRun> {
  const { record, participantId } = await loadAdminPersistedLanguageForDiagnostics(input.actorUserId, input.languageId);
  if (typeof input.token !== "string" || !idPattern.test(input.token)) {
    throw new AdministrationValidationError("Approve one current recovery preview.");
  }
  const id = input.token;
  const replay = (run: RecoveryRunDocument) => {
    if (run.languageId !== record.languageId || run.actorUserId !== input.actorUserId) throw changed();
    return projectRecoveryRun(run, Date.now());
  };
  const existing = await findRun(id);
  if (existing) return replay(existing);
  const offer = offers.get(id);
  const config = approvedRecoveryModel();
  if (!config || !offer || offer.actorUserId !== input.actorUserId || offer.languageId !== record.languageId ||
      offer.registryRevision !== record.updatedAt || offer.identity.locale !== record.locale || !isEligible(record) ||
      offer.expiresAt <= Date.now() || offer.providerTimeoutMs !== config.timeoutMs ||
      (offer.identity.owner === "plp" && offer.maxOutputTokens !== config.maxOutputTokens) ||
      (offer.identity.owner === "ct" && (offer.maxOutputTokens < config.maxOutputTokens ||
        offer.maxOutputTokens > RECOVERY_MAX_OUTPUT_TOKENS))) throw changed();
  const current = await inspectScopedRecovery(offer.identity);
  if (current.state !== "gap" || recoveryBasis(current) !== offer.basis) throw changed();

  if (beforeApprovalTxHook) {
    await beforeApprovalTxHook({
      runId: id,
      identity: offer.identity,
      groupedAuthorization: input.groupedAuthorization,
    });
  }

  let attempt = 0;
  try {
    const run = await runMongoTransaction(async (session) => {
      attempt += 1;
      const saved = await recoveryRuns().findOne({ _id: id, documentType: "run" }, { session });
      if (saved) return saved;
      const pricing = await fenceGeminiPricingForRecovery(offer.pricingRevision, session);
      // Always re-evaluate time-sensitive lease, offer expiry, and pricing windows on every retry.
      const now = Date.now();
      if (!pricing || now >= offer.expiresAt) throw changed();
      if (insideApprovalTxHook) {
        await insideApprovalTxHook({
          runId: id,
          identity: offer.identity,
          attempt,
          phase: "before_authorize",
          session,
          groupedAuthorization: input.groupedAuthorization,
        });
      }
      if (input.groupedAuthorization) {
        await authorizeGroupedItemDispatchInTransaction({
          authorization: input.groupedAuthorization,
          runId: id,
          identity: offer.identity,
          maxRequests: current.maxRequests,
          estimatedUsdMicros: offer.estimatedUsdMicros,
          now,
        }, session);
      }
      const dispatchBy = Math.min(now + RECOVERY_EXECUTION_TTL_MS, Date.parse(pricing.verifyBy));
      if (dispatchBy - now < minimumPlannedExecutionWindowMs(offer.identity.owner, current.maxRequests, offer.providerTimeoutMs)) {
        throw changed();
      }
      const newRun: RecoveryRunDocument = {
        _id: id, id, documentType: "run", actorUserId: input.actorUserId,
        languageId: record.languageId, registryRevision: record.updatedAt, identity: offer.identity,
        versionDigest: recoveryIdentityDigest(offer.identity),
        basis: offer.basis, pricing, pricingRevision: offer.pricingRevision,
        maxOutputTokens: offer.maxOutputTokens, maxRequestBytes: RECOVERY_MAX_REQUEST_BYTES,
        providerTimeoutMs: offer.providerTimeoutMs,
        dispatchBy: new Date(dispatchBy).toISOString(), settleBy: new Date(dispatchBy + 5 * 60_000).toISOString(),
        responseRecorded: false, completedRequests: 0, state: "queued",
        reason: "Approved and queued for exact-scope recovery.",
        requests: 0, maxRequests: current.maxRequests, inputTokens: null, generatedTokens: null,
        estimatedUsdMicros: offer.estimatedUsdMicros, observedUsdMicros: null, updatedAt: new Date(now).toISOString(),
      };
      await insertRecoveryRun(newRun, session, now);
      await enqueueScopedRecovery(newRun.identity, id, session);
      await recordAudit({
        actorParticipantId: participantId, action: "localization.scoped_recovery.approve",
        targetType: "localization_recovery", targetId: id,
        afterSummary: `owner=${newRun.identity.owner}; locale=${record.locale}; kind=${newRun.identity.kind}; maxRequests=${newRun.maxRequests}; maxRetries=0; pricingRevision=${offer.pricingRevision}; estimatedUsdMicros=${offer.estimatedUsdMicros}`,
      }, session);
      if (insideApprovalTxHook) {
        await insideApprovalTxHook({
          runId: id,
          identity: offer.identity,
          attempt,
          phase: "before_commit",
          session,
          groupedAuthorization: input.groupedAuthorization,
        });
      }
      return newRun;
    }, recoveryTransaction);
    offers.delete(id);
    return replay(run);
  } catch (error) {
    if (!(error instanceof MongoServerError && error.code === 11000)) throw error;
    const saved = await findRun(id);
    if (saved) return replay(saved);
    throw changed("Another approval already owns this recovery identity. Check the existing run.");
  }
}

export async function readScopedLocalizationRecovery(input: {
  actorUserId: string; languageId: string; id: string;
}): Promise<LocalizationRecoveryRun> {
  const { record } = await loadAdminPersistedLanguageForDiagnostics(input.actorUserId, input.languageId);
  const run = idPattern.test(input.id) ? await findRun(input.id) : null;
  if (!run || run.languageId !== record.languageId || run.identity.locale !== record.locale) {
    throw new LanguageRegistryNotFoundError("Recovery run not found.");
  }
  return projectRecoveryRun(run, Date.now());
}

export async function listScopedLocalizationRecovery(input: {
  actorUserId: string; languageId: string;
}): Promise<readonly LocalizationRecoveryRun[]> {
  const { record } = await loadAdminPersistedLanguageForDiagnostics(input.actorUserId, input.languageId);
  const runs = await recoveryRuns().find({
    documentType: "run", languageId: record.languageId, "identity.locale": record.locale,
  }, recoveryReadOptions).sort({ updatedAt: -1 }).limit(10).toArray();
  return runs.map((run) => projectRecoveryRun(run, Date.now()));
}
