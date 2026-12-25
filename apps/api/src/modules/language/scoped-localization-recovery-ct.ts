import type { LocalizationRecoveryIdentity } from "@hu/types";
import type { ClientSession } from "mongodb";

import { CATALOGUE_EVENTS } from "../../infrastructure/events/catalogue-events.js";
import { createDomainEvent } from "../../infrastructure/events/event-envelope.js";
import { getMongoCollection } from "../../infrastructure/mongodb/mongo-database.js";
import { MONGO_COLLECTIONS } from "../../infrastructure/mongodb/mongo-collections.js";
import { enqueueDomainEvent } from "../../infrastructure/outbox/index.js";
import { LanguageRegistryConflictError } from "./language-registry/language-registry.errors.js";
import {
  SCOPED_CT_AGGREGATE_TYPE,
  SCOPED_CT_WARM_REQUESTED,
  exactScopedCtIdentity,
  formatScopedCtTerminology,
  loadScopedCtBlogSource,
  planScopedCtRequest,
  readScopedCtRegistryEligibility,
  scopedCtWarmEventId,
  validScopedCtRecoveryId,
} from "./content-translation-scoped-recovery.js";
import { buildContentTranslationWarmAggregateId } from "./content-translation-warm-enqueue.js";
import type { LoadedTranslatableSource } from "./content-translation.service.js";
import { findContentTranslationMongo } from "./persistence/content-translation.mongo.repository.js";
import { buildPublicLocalizationRetryPreflight } from "./public-localization-retry-preflight.js";
import { refuseReadOnlyDiagnosticMutation } from "./read-only-diagnostic-guard.js";
import { recoveryTerminologyBasis, type ScopedRecoveryInspection } from "./scoped-localization-recovery-contract.js";
import { listPersistedTerminologyConcepts } from "./terminology-glossary/terminology-glossary.repository.js";
import { isContentTranslationFrozen } from "./translation.config.js";

function excluded(reason: string): ScopedRecoveryInspection {
  return { state: "excluded", reason, operations: [], maxRequests: 0, estimatedInputTokens: 0, maxOutputTokens: 0 };
}

async function inspectMissingBlog(
  identity: NonNullable<ReturnType<typeof exactScopedCtIdentity>>,
  source: LoadedTranslatableSource,
  warmHistoryAbsent: boolean,
): Promise<ScopedRecoveryInspection> {
  if (!source.isPublished || source.sourceKind !== identity.kind || source.sourceRecordId !== identity.sourceId ||
      source.sourceVersion !== identity.version) return excluded("ct_source_version_unavailable");
  const concepts = warmHistoryAbsent ? [] : await listPersistedTerminologyConcepts();
  const terminology = formatScopedCtTerminology(concepts, identity.locale);
  const budget = planScopedCtRequest(source, terminology);
  if (!budget) return excluded("ct_request_group_unsupported");
  const preflight = await buildPublicLocalizationRetryPreflight({
    workItem: {
      sourceKind: identity.kind,
      sourceRecordId: identity.sourceId,
      sourceVersion: identity.version,
      targetLanguage: identity.locale,
      state: "MISSING",
      autoNodeCount: 0,
      missingOrStaleNodeCount: 0,
      fallbackPaths: [],
    },
    persistedEvidence: {
      localeEligible: true,
      concepts,
      resolvedSource: source,
      currentVersionTranslationAbsent: true,
      strictAttemptHistory: true,
      ...(warmHistoryAbsent && { warmHistoryAbsent: true }),
    },
  });
  if (!preflight.activeWorkAbsent) return excluded("ct_warm_work_active");
  if (!preflight.sourceResolvable || !preflight.presentationValid || !preflight.localeEligible ||
      !preflight.currentTranslationAbsent || !preflight.ready || preflight.terminalFailureForCurrentVersion ||
      preflight.semanticRetryDeferred ||
      preflight.architectureRetryBasis === "CT_STRUCTURED_OUTPUT_SCHEMA_v1") {
    return excluded("ct_residual_not_ready");
  }
  return {
    state: "gap", reason: "ct_exact_missing_translation_ready", operations: ["generateContent"],
    maxRequests: 1, ...budget, terminologyBasis: recoveryTerminologyBasis(terminology),
  };
}

/**
 * Fast status-only corroboration. Caller already read the publicly deliverable exact Blog,
 * the enabled Registry locale, and proved zero rows for both the exact translation and warm history.
 * The authorization path below independently reads durable evidence.
 */
export async function inspectFreshScopedCtBlogGap(
  identity: LocalizationRecoveryIdentity,
  source: LoadedTranslatableSource,
): Promise<ScopedRecoveryInspection> {
  const exact = exactScopedCtIdentity(identity, identity.locale);
  if (!exact || isContentTranslationFrozen()) return excluded("ct_recovery_unavailable");
  return inspectMissingBlog(exact, source, true);
}

export async function inspectScopedCtRecovery(identity: LocalizationRecoveryIdentity): Promise<ScopedRecoveryInspection> {
  const exact = exactScopedCtIdentity(identity, identity.locale);
  if (!exact) return excluded("ct_identity_unsupported");
  if (isContentTranslationFrozen()) return excluded("ct_translation_frozen");
  if (process.env.CONTENT_TRANSLATION_PERSISTENCE?.trim().toLowerCase() === "memory") {
    return excluded("ct_persisted_translation_store_unavailable");
  }
  try {
    const checked = await readCtGap(exact);
    return checked.ok ? await inspectMissingBlog(exact, checked.source, false) : excluded(checked.reason);
  } catch {
    return excluded("ct_inspection_unavailable");
  }
}

async function readCtGap(exact: NonNullable<ReturnType<typeof exactScopedCtIdentity>>, session?: ClientSession) {
  const source = await loadScopedCtBlogSource(exact.sourceId, session);
  if (!source || source.sourceVersion !== exact.version) return { ok: false as const, reason: "ct_source_version_unavailable" };
  if (!await readScopedCtRegistryEligibility(exact.locale, session)) return { ok: false as const, reason: "ct_locale_not_enabled" };
  const sourceIdentity = { sourceKind: exact.kind, sourceRecordId: exact.sourceId };
  if (await findContentTranslationMongo({
    ...sourceIdentity, sourceVersion: exact.version, targetLanguage: exact.locale,
  }, session)) return { ok: false as const, reason: "ct_exact_translation_row_exists" };
  // Ordinary warm work can reload the live version or fan out to this locale.
  const pending = await getMongoCollection(MONGO_COLLECTIONS.outbox).findOne({
    aggregateId: buildContentTranslationWarmAggregateId(sourceIdentity),
    eventName: CATALOGUE_EVENTS.contentTranslationWarmRequested, status: "pending",
  }, { session, projection: { _id: 1 }, maxTimeMS: 1_500 });
  return pending ? { ok: false as const, reason: "ct_warm_work_active" } : { ok: true as const, source };
}

export async function enqueueScopedCtRecovery(
  identity: LocalizationRecoveryIdentity,
  recoveryId: string,
  session: ClientSession,
): Promise<void> {
  const exact = exactScopedCtIdentity(identity, identity.locale);
  if (!exact || !validScopedCtRecoveryId(recoveryId) || !session.inTransaction()) {
    throw new Error("Scoped CT recovery requires an exact Blog identity and approval transaction.");
  }
  refuseReadOnlyDiagnosticMutation("enqueue scoped content-translation recovery");
  if (isContentTranslationFrozen() || !(await readCtGap(exact, session)).ok) {
    throw new LanguageRegistryConflictError("Current content changed. Run a fresh recovery preview.");
  }
  // Distinct deterministic IDs and aggregate keep the ordinary pending dedupe
  // and historical attempt basis untouched. No fallback to memory enqueue.
  await enqueueDomainEvent(createDomainEvent({
    eventId: scopedCtWarmEventId(recoveryId),
    eventName: CATALOGUE_EVENTS.contentTranslationWarmRequested,
    aggregateType: SCOPED_CT_AGGREGATE_TYPE,
    aggregateId: recoveryId,
    payload: { commandName: SCOPED_CT_WARM_REQUESTED, recoveryId, identity: exact },
  }), { session });
}
