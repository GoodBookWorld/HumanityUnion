import type { LocalizationRecoveryIdentity, TranslatedContentRecord } from "@hu/types";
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
  loadScopedCtSource,
  planScopedCtRecovery,
  readScopedCtRegistryEligibility,
  scopedCtWarmEventId,
  validScopedCtRecoveryId,
} from "./content-translation-scoped-recovery.js";
import { buildContentTranslationWarmAggregateId } from "./content-translation-warm-enqueue.js";
import type { LoadedTranslatableSource } from "./content-translation.service.js";
import {
  classifyContentTranslationForReconciliation,
  isAuthoritativeManualTranslation,
} from "./content-translation-validity.js";
import { findContentTranslationMongo } from "./persistence/content-translation.mongo.repository.js";
import { buildPublicLocalizationRetryPreflight } from "./public-localization-retry-preflight.js";
import { refuseReadOnlyDiagnosticMutation } from "./read-only-diagnostic-guard.js";
import {
  recoveryTerminologyBasis,
  type ScopedCtRecoveryClassification,
  type ScopedRecoveryInspection,
} from "./scoped-localization-recovery-contract.js";
import { listPersistedTerminologyConcepts } from "./terminology-glossary/terminology-glossary.repository.js";
import { isContentTranslationFrozen } from "./translation.config.js";

function excluded(reason: string, classification: ScopedCtRecoveryClassification = "unsupported"): ScopedRecoveryInspection {
  return {
    state: "excluded", reason, operations: [], maxRequests: 0, estimatedInputTokens: 0, maxOutputTokens: 0,
    classification,
  };
}

function gapReason(classification: Exclude<ScopedCtRecoveryClassification, "no_action" | "unsupported">): string {
  if (classification === "create_missing") return "ct_exact_missing_translation_ready";
  if (classification === "refresh_stale") return "ct_exact_stale_translation_ready";
  return "ct_exact_invalid_translation_ready";
}

async function classifyExactRow(
  source: LoadedTranslatableSource,
  locale: string,
  translation: TranslatedContentRecord | null,
): Promise<ScopedCtRecoveryClassification> {
  if (!translation) return "create_missing";
  if (isAuthoritativeManualTranslation(translation)) return "unsupported";
  const concepts = await listPersistedTerminologyConcepts();
  const validity = classifyContentTranslationForReconciliation({
    translation,
    liveSourceVersion: source.sourceVersion,
    originalFields: source.fields,
    concepts,
  });
  if (validity.reconciliationState === "READY" && validity.presentationEligible) return "no_action";
  if (validity.reasons.some((reason) =>
    reason === "structurally_incomplete" || reason === "structured_content_malformed" ||
    reason === "substantive_prose_untranslated" || reason === "untranslated_source_equivalent" ||
    reason === "deterministic_placeholder" || reason === "unrecognized_provenance")) {
    return "repair_invalid";
  }
  if (validity.reconciliationState === "STALE") return "refresh_stale";
  if (validity.reconciliationState === "INVALID" || validity.workRemaining) return "repair_invalid";
  return "unsupported";
}

async function inspectRecoverableCt(
  identity: NonNullable<ReturnType<typeof exactScopedCtIdentity>>,
  source: LoadedTranslatableSource,
  translation: TranslatedContentRecord | null,
  classification: Exclude<ScopedCtRecoveryClassification, "no_action" | "unsupported">,
  warmHistoryAbsent: boolean,
): Promise<ScopedRecoveryInspection> {
  if (!source.isPublished || source.sourceKind !== identity.kind || source.sourceRecordId !== identity.sourceId ||
      source.sourceVersion !== identity.version) return excluded("ct_source_version_unavailable");
  const concepts = warmHistoryAbsent ? [] : await listPersistedTerminologyConcepts();
  const terminology = formatScopedCtTerminology(concepts, identity.locale);
  const budget = planScopedCtRecovery(source, terminology);
  if (!budget) return excluded("ct_request_group_unsupported");
  const preflight = await buildPublicLocalizationRetryPreflight({
    workItem: {
      sourceKind: identity.kind,
      sourceRecordId: identity.sourceId,
      sourceVersion: identity.version,
      targetLanguage: identity.locale,
      state: classification === "create_missing" ? "MISSING" : classification === "refresh_stale" ? "STALE" : "INVALID",
      autoNodeCount: 0,
      missingOrStaleNodeCount: 0,
      fallbackPaths: [],
    },
    persistedEvidence: {
      localeEligible: true,
      concepts,
      resolvedSource: source,
      strictAttemptHistory: true,
      ...(warmHistoryAbsent && { warmHistoryAbsent: true }),
    },
  });
  if (!preflight.activeWorkAbsent) return excluded("ct_warm_work_active");
  if (!preflight.sourceResolvable || !preflight.presentationValid || !preflight.localeEligible ||
      !preflight.ready || preflight.terminalFailureForCurrentVersion ||
      preflight.semanticRetryDeferred ||
      preflight.architectureRetryBasis === "CT_STRUCTURED_OUTPUT_SCHEMA_v1") {
    return excluded("ct_residual_not_ready");
  }
  if (classification === "create_missing" && !preflight.currentTranslationAbsent) {
    return excluded("ct_exact_translation_row_exists");
  }
  if (classification !== "create_missing" && translation && isAuthoritativeManualTranslation(translation)) {
    return excluded("ct_human_translation_protected");
  }
  return {
    state: "gap",
    reason: gapReason(classification),
    operations: ["generateContent"],
    classification,
    terminologyBasis: recoveryTerminologyBasis(terminology),
    ...budget,
  };
}

/**
 * Fast status-only corroboration. Caller already read the live source, the
 * enabled Registry locale, and proved zero rows for both the exact translation
 * and warm history. The authorization path below independently reads durable evidence.
 */
export async function inspectFreshScopedCtGap(
  identity: LocalizationRecoveryIdentity,
  source: LoadedTranslatableSource,
): Promise<ScopedRecoveryInspection> {
  const exact = exactScopedCtIdentity(identity, identity.locale);
  if (!exact || isContentTranslationFrozen()) return excluded("ct_recovery_unavailable");
  return inspectRecoverableCt(exact, source, null, "create_missing", true);
}

/** @deprecated Use inspectFreshScopedCtGap. Kept for the existing Blog status path. */
export const inspectFreshScopedCtBlogGap = inspectFreshScopedCtGap;

export async function inspectScopedCtRecovery(identity: LocalizationRecoveryIdentity): Promise<ScopedRecoveryInspection> {
  const exact = exactScopedCtIdentity(identity, identity.locale);
  if (!exact) return excluded("ct_identity_unsupported");
  if (isContentTranslationFrozen()) return excluded("ct_translation_frozen");
  if (process.env.CONTENT_TRANSLATION_PERSISTENCE?.trim().toLowerCase() === "memory") {
    return excluded("ct_persisted_translation_store_unavailable");
  }
  try {
    const checked = await readCtGap(exact);
    return checked.ok
      ? await inspectRecoverableCt(exact, checked.source, checked.translation, checked.classification, false)
      : excluded(checked.reason, checked.classification);
  } catch {
    return excluded("ct_inspection_unavailable");
  }
}

async function readCtGap(exact: NonNullable<ReturnType<typeof exactScopedCtIdentity>>, session?: ClientSession) {
  const source = await loadScopedCtSource(exact.kind, exact.sourceId, session);
  if (!source || source.sourceRecordId !== exact.sourceId || source.sourceVersion !== exact.version) {
    return { ok: false as const, reason: "ct_source_version_unavailable", classification: "unsupported" as const };
  }
  if (!source.isPublished) {
    return { ok: false as const, reason: "ct_source_not_applicable", classification: "unsupported" as const };
  }
  if (!await readScopedCtRegistryEligibility(exact.locale, session)) {
    return { ok: false as const, reason: "ct_locale_not_enabled", classification: "unsupported" as const };
  }
  const translation = await findContentTranslationMongo({
    sourceKind: exact.kind, sourceRecordId: exact.sourceId, sourceVersion: exact.version, targetLanguage: exact.locale,
  }, session);
  const classification = await classifyExactRow(source, exact.locale, translation);
  if (classification === "no_action") {
    return { ok: false as const, reason: "ct_exact_translation_current", classification };
  }
  if (classification === "unsupported") {
    return {
      ok: false as const,
      reason: translation && isAuthoritativeManualTranslation(translation)
        ? "ct_human_translation_protected"
        : "ct_insufficient_evidence",
      classification,
    };
  }
  const sourceIdentity = { sourceKind: exact.kind, sourceRecordId: exact.sourceId };
  const pending = await getMongoCollection(MONGO_COLLECTIONS.outbox).findOne({
    aggregateId: buildContentTranslationWarmAggregateId(sourceIdentity),
    eventName: CATALOGUE_EVENTS.contentTranslationWarmRequested, status: "pending",
  }, { session, projection: { _id: 1 }, maxTimeMS: 1_500 });
  return pending
    ? { ok: false as const, reason: "ct_warm_work_active", classification: "unsupported" as const }
    : { ok: true as const, source, translation, classification };
}

export async function enqueueScopedCtRecovery(
  identity: LocalizationRecoveryIdentity,
  recoveryId: string,
  session: ClientSession,
): Promise<void> {
  const exact = exactScopedCtIdentity(identity, identity.locale);
  if (!exact || !validScopedCtRecoveryId(recoveryId) || !session.inTransaction()) {
    throw new Error("Scoped CT recovery requires an exact supported identity and approval transaction.");
  }
  refuseReadOnlyDiagnosticMutation("enqueue scoped content-translation recovery");
  if (isContentTranslationFrozen() || !(await readCtGap(exact, session)).ok) {
    throw new LanguageRegistryConflictError("Current content changed. Run a fresh recovery preview.");
  }
  await enqueueDomainEvent(createDomainEvent({
    eventId: scopedCtWarmEventId(recoveryId),
    eventName: CATALOGUE_EVENTS.contentTranslationWarmRequested,
    aggregateType: SCOPED_CT_AGGREGATE_TYPE,
    aggregateId: recoveryId,
    payload: { commandName: SCOPED_CT_WARM_REQUESTED, recoveryId, identity: exact },
  }), { session });
}
