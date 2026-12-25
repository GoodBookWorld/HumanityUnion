import {
  CONTENT_TRANSLATION_WARM_REQUESTED,
  LANGUAGE_ACTIVATION_CT_OWNED_KINDS,
  normalizeLanguageRegistryLocaleKey,
  type ContentTranslationSourceKind,
  type LanguageCode,
} from "@hu/types";
import type { ClientSession, Db, Document } from "mongodb";

import { CATALOGUE_EVENTS } from "../../infrastructure/events/catalogue-events.js";
import { MONGO_COLLECTIONS as collections } from "../../infrastructure/mongodb/mongo-collections.js";
import { isMongoConfigured } from "../../infrastructure/mongodb/mongo-config.js";
import { getMongoDatabase } from "../../infrastructure/mongodb/mongo-database.js";
import { isBlogPostPubliclyDeliverable } from "../blog/blog-publication-delivery.service.js";
import { findBlogPostById } from "../blog/persistence/blog.repository.js";
import { getArchiveVersionById } from "../initiative-civic-archive-lifecycle/initiative-civic-archive-version.store.js";
import { buildBlogPostTranslatableSource } from "./content-translation-blog-source.js";
import { CIVIC_MEDIA_RECORD_ID } from "./content-translation-civic-loaders.js";
import {
  SCOPED_CT_AGGREGATE_TYPE,
  isScopedCtRecoveryKind,
  parseScopedCtWarmPayload,
} from "./content-translation-scoped-recovery.js";
import { loadNoSeedCivicMediaTranslationSource } from "./language-localization-activation/activation-status-ct-sources.js";
import {
  assertCanonicalSourceEligibleForTranslation,
  isRedundantTargetLanguage,
  sanitizeFieldsForAutomaticTranslation,
} from "./content-translation-eligibility.js";
import {
  parseContentTranslationFailureMetadata,
  resolveLocaleFailureFromMetadata,
} from "./content-translation-failure-metadata.js";
import type { LoadedTranslatableSource } from "./content-translation.service.js";
import {
  classifyContentTranslationForReconciliation,
  type AttemptedCurrentInputFailure,
} from "./content-translation-validity.js";
import type {
  ContentStatusIdentity,
  ContentStatusLive,
  ContentStatusObserved,
  ContentStatusPage,
  ContentStatusReader,
} from "./localization-content-status.types.js";
import { findContentTranslationMongo } from "./persistence/content-translation.mongo.repository.js";
import { listPersistedTerminologyConcepts } from "./terminology-glossary/terminology-glossary.repository.js";

type SourcePlan = {
  kind: ContentTranslationSourceKind;
  collection: string;
  id: string;
  match?: Document;
};

// These Mongo records enumerate candidates only. Their runtime CT loaders still
// determine the live version, publication and (for child records) parent visibility.
const SOURCE_PLANS: readonly SourcePlan[] = [
  { kind: "blog_post", collection: collections.blogPosts, id: "postId",
    match: { status: "published", administrativelyBlocked: { $ne: true } } },
  { kind: "initiative", collection: collections.initiatives, id: "initiativeId",
    match: { lifecyclePhase: "projected", "visibility.policy": "public", administrativelyBlocked: { $ne: true } } },
  { kind: "collaborative_analysis", collection: collections.initiativeAnalyses, id: "analysisId",
    match: { status: "published" } },
  { kind: "discussion_comment", collection: collections.initiativeComments, id: "commentId",
    match: { status: "approved" } },
  { kind: "initiative_revision", collection: collections.initiativeVersionRevisions, id: "revisionId" },
  { kind: "decision_session", collection: collections.decisionSessions, id: "sessionId",
    match: { status: { $in: ["published", "closed"] } } },
  { kind: "collective_decision", collection: collections.initiativeCollectiveDecisions, id: "decisionId",
    match: { status: { $in: ["opened", "closed", "cancelled"] } } },
  { kind: "implementation_commitment", collection: collections.initiativeImplementationCommitments, id: "commitmentId",
    match: { status: { $in: ["published", "withdrawn", "completed"] } } },
  { kind: "implementation_tracking", collection: collections.initiativeImplementationTrackings, id: "trackingId",
    match: { status: { $in: ["active", "completed", "archived"] } } },
  { kind: "official_response", collection: collections.officialResponses, id: "responseId",
    match: { publicationStatus: { $ne: "draft" } } },
  { kind: "official_response", collection: collections.initiativeOfficialResponsePackageRecords, id: "responseId" },
  { kind: "official_response", collection: collections.initiativeOfficialResponsePackages, id: "packageId",
    match: { status: "published", outcomeKind: "no_official_response_received" } },
  { kind: "public_impact", collection: collections.initiativePublicImpacts, id: "impactId",
    match: { status: { $in: ["published", "verified", "archived"] } } },
  { kind: "public_impact", collection: collections.initiativePublicImpactReports, id: "reportId",
    match: { status: "published" } },
  { kind: "civic_archive", collection: collections.initiativeCivicArchiveVersions, id: "archiveVersionId",
    match: { status: "published" } },
];
const INSPECTABLE_KINDS = new Map<string, ContentTranslationSourceKind>(SOURCE_PLANS.map(({ kind }) => [kind, kind]));
INSPECTABLE_KINDS.set("improvement_proposal", "improvement_proposal"); // Known ids only.
INSPECTABLE_KINDS.set("civic_media", "civic_media");
const UNCOVERED_SOURCES = [
  "petition", // The loader assembles the petition with all of its signatures.
  "improvement_proposal", // Nested Part D identities do not have a document-level keyset.
  "civic_archive_legacy", // Legacy projection assembles an entire civic lifecycle.
];

const QUERY_TIMEOUT_MS = 1_500;
const MAX_PAGE_SIZE = 50;
const FAILURE_LOOKBACK_MS = 30 * 24 * 60 * 60 * 1_000;
const IDENTITY_ATTEMPT_LIMIT = 12;
// Match the dispatcher consumer and five-minute renewable processing lease.
const CLAIM_STALE_MS = 5 * 60_000;
const CT_CONSUMER_ID = "content-translation-warm-v1";
const OUTBOX_TYPE = "ContentTranslationSource";
const OUTBOX_EVENT = CATALOGUE_EVENTS.contentTranslationWarmRequested;
const OUTBOX_PROJECTION = {
  _id: 0, eventId: 1, aggregateId: 1, aggregateType: 1, status: 1, createdAt: 1, envelope: 1, lastError: 1,
};

function boundedLimit(limit: number): number {
  return Number.isFinite(limit) ? Math.min(MAX_PAGE_SIZE, Math.max(1, Math.floor(limit))) : 1;
}

function token(value: unknown): string | null {
  return typeof value === "string" && value.trim() === value && value.length > 0 && value.length <= 256
    ? value
    : null;
}

function versionToken(value: unknown): string | null {
  const parsed = token(value);
  return parsed && parsed !== "unloaded" && /^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(parsed) ? parsed : null;
}

function readCursor(cursor: string, length: number): unknown[] {
  if (cursor.length > 4_096) throw new Error("Invalid CT status cursor.");
  const parsed: unknown = JSON.parse(cursor);
  if (!Array.isArray(parsed) || parsed.length !== length) throw new Error("Invalid CT status cursor.");
  return parsed;
}

function unavailable<T>(reason: string): ContentStatusPage<T> {
  return { items: [], nextCursor: null, unmeasured: [reason] };
}

function database(): Db | null {
  if (!isMongoConfigured()) return null;
  try {
    // Use the application's existing connection; don't run bootstrap/hydration.
    return getMongoDatabase();
  } catch {
    return null;
  }
}

async function listSources(_locale: string, cursor: string | null, limit: number): Promise<ContentStatusPage<ContentStatusIdentity>> {
  const db = database();
  if (!db) return unavailable("ct_mongo_unavailable");
  const [offset, after] = cursor === null ? [0, ""] : readCursor(cursor, 2);
  if (typeof offset !== "number" || !Number.isInteger(offset) || offset < 0 ||
      offset > SOURCE_PLANS.length || typeof after !== "string") {
    throw new Error("Invalid CT source cursor.");
  }
  const unmeasured = new Set(UNCOVERED_SOURCES);
  const items: ContentStatusIdentity[] = [];
  const budget = boundedLimit(limit);
  const appendCivicMedia = async () => {
    try {
      const source = await loadNoSeedCivicMediaTranslationSource();
      if (source?.sourceRecordId === CIVIC_MEDIA_RECORD_ID) {
        items.push({ kind: "civic_media", sourceId: CIVIC_MEDIA_RECORD_ID });
      } else {
        unmeasured.add("civic_media");
      }
    } catch {
      unmeasured.add("civic_media");
    }
  };
  if (offset === SOURCE_PLANS.length) {
    await appendCivicMedia();
    return { items, nextCursor: null, unmeasured: [...unmeasured] };
  }
  for (let index = offset; index < SOURCE_PLANS.length; index += 1) {
    const plan = SOURCE_PLANS[index]!;
    const lastId = index === offset ? after : "";
    const remaining = budget - items.length;
    try {
      const rows = await db.collection(plan.collection).find({
        ...plan.match,
        [plan.id]: { $type: "string", $gt: lastId },
      }, {
        projection: { _id: 0, [plan.id]: 1 },
        maxTimeMS: QUERY_TIMEOUT_MS,
      }).sort({ [plan.id]: 1 }).limit(remaining + 1).toArray();
      for (const row of rows.slice(0, remaining)) {
        const sourceId = token(row[plan.id]);
        if (sourceId) items.push({ kind: plan.kind, sourceId });
        else unmeasured.add(plan.kind);
      }
      if (rows.length > remaining) {
        return { items, nextCursor: JSON.stringify([index, rows[remaining - 1]![plan.id]]), unmeasured: [...unmeasured] };
      }
    } catch {
      unmeasured.add(plan.kind);
    }
    if (items.length >= budget && index + 1 < SOURCE_PLANS.length) {
      return { items, nextCursor: JSON.stringify([index + 1, ""]), unmeasured: [...unmeasured] };
    }
  }
  if (items.length >= budget) {
    return { items, nextCursor: JSON.stringify([SOURCE_PLANS.length, ""]), unmeasured: [...unmeasured] };
  }
  await appendCivicMedia();
  return { items, nextCursor: null, unmeasured: [...unmeasured] };
}

type AttemptRow = {
  eventId: string;
  aggregateId: string;
  aggregateType?: string;
  status: "pending" | "failed" | "published";
  createdAt: string;
  envelope?: string;
  lastError?: string | null;
};

function rawPayloadFor(row: AttemptRow): Record<string, unknown> | null {
  try {
    const { payload } = JSON.parse(row.envelope ?? "") as { payload?: Record<string, unknown> };
    return payload ?? null;
  } catch {
    return null;
  }
}

function payloadFor(row: AttemptRow): Record<string, unknown> | null {
  const payload = rawPayloadFor(row);
  return payload?.commandName === CONTENT_TRANSLATION_WARM_REQUESTED ? payload : null;
}

function scopedIdentityFor(row: AttemptRow) {
  const payload = rawPayloadFor(row);
  return payload ? parseScopedCtWarmPayload(payload, row.aggregateId, row.eventId)?.identity ?? null : null;
}

function attemptIdentity(kind: unknown, sourceId: unknown, row: AttemptRow): ContentStatusIdentity | null {
  const id = token(sourceId);
  // Only surface known public CT identity kinds and corroborate them with the
  // outbox's aggregate reference. A corrupted envelope cannot invent an id.
  if (typeof kind !== "string" ||
      !(INSPECTABLE_KINDS.has(kind) || kind === "civic_media" || kind === "petition" || kind === "public_news") ||
      !id || row.aggregateId !== `${kind}::${id}`) return null;
  return { kind, sourceId: id };
}

function attemptEvidence(row: AttemptRow, locale: string) {
  const payload = payloadFor(row);
  const scope = Array.isArray(payload?.targetLocales) && payload.targetLocales.every((value) => token(value))
    ? [...new Set<string>(payload.targetLocales)]
    : [];
  const metadata = row.status === "failed" ? parseContentTranslationFailureMetadata(row.lastError) : null;
  const metadataScopesLocale = metadata?.targetLocale === locale ||
    metadata?.localeFailures?.some((failure) => failure.targetLocale === locale) === true;
  const metadataScoped = Boolean(metadata?.targetLocale || metadata?.localeFailures?.length);
  if ((scope.length && !scope.includes(locale)) || (metadataScoped && !metadataScopesLocale)) return null;

  const payloadIdentity = attemptIdentity(payload?.sourceKind, payload?.sourceRecordId, row);
  const metadataIdentity = attemptIdentity(metadata?.sourceKind, metadata?.sourceRecordId, row);
  const attributed = row.status === "failed"
    ? metadataScopesLocale || (scope.length === 1 && scope[0] === locale)
    : scope.includes(locale);
  // A multi-locale envelope proves a request, not which locale failed. Malformed
  // structured metadata and conflicts are not grounds for legacy fallback.
  if (!attributed || (row.status === "failed" &&
      ((metadata && !metadataIdentity) || (!metadata && row.lastError?.startsWith("CT_FAIL_META_V1:")))) ||
      (payload && !payloadIdentity)) return { identity: null, version: null, metadata: null };
  const identity = metadataIdentity ?? payloadIdentity;
  const metadataVersion = versionToken(metadata?.sourceVersion);
  const payloadVersion = versionToken(payload?.sourceVersion);
  // The consumer reloads the source when it runs. The version in an attributed
  // structured failure records what it actually saw, not what the enqueuer saw.
  const version = metadata ? metadataVersion : payloadVersion;
  return { identity, version: identity ? version : null, metadata };
}

/** Privacy-safe output for one persisted CT outbox row. */
export function projectCtStatusObservation(
  row: AttemptRow,
  locale: string,
  hasRecentClaim: boolean,
): ContentStatusObserved | "active_locale_unproven" | null {
  if (row.status !== "pending" && row.status !== "failed") return null;
  const scoped = row.aggregateType === SCOPED_CT_AGGREGATE_TYPE;
  const scopedIdentity = scoped ? scopedIdentityFor(row) : null;
  if (scopedIdentity && scopedIdentity.locale !== locale) return null;
  const evidence = scoped ? {
    identity: scopedIdentity && { kind: scopedIdentity.kind, sourceId: scopedIdentity.sourceId },
    version: scopedIdentity?.version ?? null,
  } : attemptEvidence(row, locale);
  if (!evidence) return null;
  // A broad queued event may fan out, but isn't activity proven for this locale.
  if (row.status === "pending" && !evidence.identity) return "active_locale_unproven";
  const state = row.status === "pending" && hasRecentClaim ? "running" : row.status;
  return {
    identity: evidence.identity, version: evidence.version, state,
    reason: !evidence.identity ? "ct_work_locale_or_identity_unproven"
      : !evidence.version ? "ct_work_version_unproven"
      : state === "running" ? "ct_recent_processing_claim"
      : state === "pending" ? "ct_outbox_pending" : "ct_outbox_failed",
  };
}

async function listObserved(locale: string, cursor: string | null, limit: number): Promise<ContentStatusPage<ContentStatusObserved>> {
  const db = database();
  if (!db) return unavailable("ct_mongo_unavailable");
  const [phase, afterTime, afterId, asOf] = cursor === null
    ? ["pending", "", "", new Date().toISOString()]
    : readCursor(cursor, 4);
  if ((phase !== "pending" && phase !== "failed") || typeof afterTime !== "string" ||
      typeof afterId !== "string" || typeof asOf !== "string" || !Number.isFinite(Date.parse(asOf))) {
    throw new Error("Invalid CT work cursor.");
  }
  const cutoff = new Date(Date.parse(asOf) - FAILURE_LOOKBACK_MS).toISOString();
  const items: ContentStatusObserved[] = [];
  const unmeasured = new Set<string>();
  const budget = boundedLimit(limit);
  let scanned = 0;
  for (const status of (phase === "pending" ? ["pending", "failed"] : ["failed"]) as ("pending" | "failed")[]) {
    const remaining = budget - scanned;
    if (!remaining) return { items, nextCursor: JSON.stringify([status, "", "", asOf]), unmeasured: [...unmeasured] };
    const filter: Document = {
      eventName: OUTBOX_EVENT, aggregateType: { $in: [OUTBOX_TYPE, SCOPED_CT_AGGREGATE_TYPE] }, status,
      createdAt: { $type: "string", $lte: asOf },
    };
    if (status === phase && afterTime) {
      filter.$or = [{ createdAt: { $lt: afterTime } }, { createdAt: afterTime, eventId: { $lt: afterId } }];
    }
    if (status === "failed") {
      filter.$and = [{ $or: [
        { failedAt: { $gte: cutoff, $lte: asOf } },
        { failedAt: null, createdAt: { $gte: cutoff } },
      ] }];
    }
    try {
      const rows = await db.collection<AttemptRow>(collections.outbox).find(filter, {
        projection: OUTBOX_PROJECTION, maxTimeMS: QUERY_TIMEOUT_MS,
      }).sort({ createdAt: -1, eventId: -1 }).limit(remaining + 1).toArray();
      const page = rows.slice(0, remaining);
      scanned += page.length;
      const claims = new Set<string>();
      if (status === "pending" && page.length) {
        try {
          const now = Date.now();
          const active = await db.collection<{ eventId: string }>(collections.processedEvents).find({
            consumerId: CT_CONSUMER_ID,
            status: "processing",
            eventId: { $in: page.map(({ eventId }) => eventId) },
            claimedAt: { $gt: new Date(now - CLAIM_STALE_MS).toISOString(), $lte: new Date(now).toISOString() },
          }, {
            projection: { _id: 0, eventId: 1 }, maxTimeMS: QUERY_TIMEOUT_MS,
          }).limit(page.length).toArray();
          for (const { eventId } of active) claims.add(eventId);
        } catch {
          unmeasured.add("ct_running_claims");
        }
      }
      for (const row of page) {
        const observation = projectCtStatusObservation(row, locale, claims.has(row.eventId));
        if (observation === "active_locale_unproven") unmeasured.add("ct_active_locale_unproven");
        else if (observation) items.push(observation);
      }
      if (rows.length > remaining) {
        const last = page[page.length - 1]!;
        return { items, nextCursor: JSON.stringify([status, last.createdAt, last.eventId, asOf]), unmeasured: [...unmeasured] };
      }
    } catch {
      unmeasured.add(status === "pending" ? "ct_pending_and_running" : "ct_recent_failures");
    }
  }
  return { items, nextCursor: null, unmeasured: [...unmeasured] };
}

function status(state: ContentStatusLive["state"], reason: string, version: string | null = null): ContentStatusLive {
  return { state, version, reason };
}

/**
 * Runtime loaders for Decision Session and Collaborative Analysis depend on
 * process-hydrated stores. A missing live source is not recovery evidence.
 * Durable records can still distinguish unpublished content from unavailable
 * runtime evidence. Recovery remains unauthorized until the authoritative
 * loader can produce a live version.
 */
async function unresolvedLiveSourceStatus(
  db: Db,
  sourceKind: ContentTranslationSourceKind,
  sourceId: string,
): Promise<ContentStatusLive> {
  try {
    if (sourceKind === "decision_session") {
      const row = await db.collection<{ _id: string; sessionId?: string; status?: string }>(collections.decisionSessions).findOne({
        $or: [{ sessionId: sourceId }, { _id: sourceId }],
      }, { projection: { _id: 0, status: 1 }, maxTimeMS: QUERY_TIMEOUT_MS });
      if (!row) return status("unknown", "ct_live_source_unresolved");
      if (row.status !== "published" && row.status !== "closed") {
        return status("ineligible", "ct_source_not_applicable");
      }
      return status("unknown", "ct_runtime_source_unavailable");
    }
    if (sourceKind === "collaborative_analysis") {
      const row = await db.collection<{ _id: string; analysisId?: string; status?: string }>(collections.initiativeAnalyses).findOne({
        $or: [{ analysisId: sourceId }, { _id: sourceId }],
      }, { projection: { _id: 0, status: 1 }, maxTimeMS: QUERY_TIMEOUT_MS });
      if (!row) return status("unknown", "ct_live_source_unresolved");
      if (row.status !== "published") return status("ineligible", "ct_source_not_applicable");
      return status("unknown", "ct_runtime_source_unavailable");
    }
  } catch {
    return status("unknown", "ct_inspection_unavailable");
  }
  return status("unknown", "ct_live_source_unresolved");
}

async function inspect(locale: string, identity: ContentStatusIdentity): Promise<ContentStatusLive> {
  const db = database();
  if (!db) return status("unknown", "ct_mongo_unavailable");
  if (process.env.CONTENT_TRANSLATION_PERSISTENCE?.trim().toLowerCase() === "memory") {
    return status("unknown", "ct_persisted_translation_store_unavailable");
  }
  if (identity.kind === "public_news" || identity.kind === "lifecycle_stage") {
    return status("ineligible", "ct_not_owned");
  }
  const sourceKind = INSPECTABLE_KINDS.get(identity.kind);
  if (!sourceKind || !token(identity.sourceId)) return status("unknown", "ct_source_unmeasured");
  const input = { sourceKind, sourceRecordId: identity.sourceId };
  try {
    const registry = await db.collection(collections.languageRegistry).findOne({ locale }, {
      projection: { _id: 0, enabled: 1, contentTranslationEnabled: 1 }, maxTimeMS: QUERY_TIMEOUT_MS,
    });
    if (!registry) return status("unknown", "ct_locale_unmeasured");
    if (registry.enabled !== true || registry.contentTranslationEnabled !== true) return status("ineligible", "ct_locale_not_enabled");

    // The CT Blog builder only checks status; also enforce the actual Blog
    // publication time and administrative block gate before using its version.
    let source: LoadedTranslatableSource | null;
    if (sourceKind === "blog_post") {
      const post = await findBlogPostById(identity.sourceId);
      if (post && !isBlogPostPubliclyDeliverable(post)) return status("ineligible", "ct_blog_not_deliverable");
      source = post ? buildBlogPostTranslatableSource(post) : null;
    } else if (sourceKind === "civic_media") {
      source = identity.sourceId === CIVIC_MEDIA_RECORD_ID
        ? await loadNoSeedCivicMediaTranslationSource()
        : null;
      if (!source) return status("unknown", "ct_civic_media_evidence_unavailable");
    } else {
      if (sourceKind === "civic_archive" && getArchiveVersionById(identity.sourceId)?.status !== "published") {
        return status("unknown", "ct_archive_live_version_unmeasured");
      }
      const { loadTranslatableSource } = await import("./content-translation.service.js");
      source = await loadTranslatableSource(input);
    }
    if (!source || source.sourceRecordId !== identity.sourceId) {
      return unresolvedLiveSourceStatus(db, sourceKind, identity.sourceId);
    }
    if (!source.isPublished || isRedundantTargetLanguage({ sourceLanguage: source.sourceLanguage, targetLanguage: locale as LanguageCode })) {
      return status("ineligible", "ct_source_not_applicable");
    }
    const version = versionToken(source.sourceVersion);
    if (!version) return status("unknown", "ct_live_version_unresolved");
    try {
      assertCanonicalSourceEligibleForTranslation({ source: { ...source, safetyCleared: true }, intent: "automatic_warm" });
      if (!Object.values(sanitizeFieldsForAutomaticTranslation(source)).some((value) => value.trim())) {
        return status("ineligible", "ct_source_has_no_translatable_text", version);
      }
    } catch {
      return status("ineligible", "ct_source_not_eligible", version);
    }
    const targetLanguage = locale as LanguageCode;
    const [translation, attempts] = await Promise.all([
      findContentTranslationMongo({ ...input, sourceVersion: version, targetLanguage }),
      db.collection<AttemptRow>(collections.outbox).find({
        eventName: OUTBOX_EVENT, aggregateType: OUTBOX_TYPE, aggregateId: `${sourceKind}::${identity.sourceId}`,
      }, { projection: OUTBOX_PROJECTION, maxTimeMS: QUERY_TIMEOUT_MS })
        .sort({ createdAt: -1, eventId: -1 }).limit(IDENTITY_ATTEMPT_LIMIT).toArray(),
    ]);
    const exactEvidence = attempts.map((row) => attemptEvidence(row, locale))
      .filter((evidence) => evidence?.identity && evidence.version === version);
    // Absence is proved by the live source version and the exact current
    // translation row. Historical attempts do not have to exist, and they do
    // not prove that the current-version row is present.
    if (!translation) {
      if (isScopedCtRecoveryKind(sourceKind)) {
        const { inspectScopedCtRecovery } = await import("./scoped-localization-recovery-ct.js");
        const recovery = await inspectScopedCtRecovery({
          owner: "ct", locale, kind: sourceKind, sourceId: identity.sourceId, version,
        });
        if (recovery.state === "gap") return status("gap", recovery.reason, version);
      }
      return status("gap", "ct_exact_missing_translation", version);
    }

    const concepts = await listPersistedTerminologyConcepts();
    if (translation) {
      const metadata = exactEvidence.find((evidence) => evidence?.metadata)?.metadata;
      const failure = resolveLocaleFailureFromMetadata(metadata ?? null, locale);
      const validity = classifyContentTranslationForReconciliation({
        translation,
        liveSourceVersion: version,
        originalFields: source.fields,
        concepts,
        attemptedCurrentInputFailure: metadata && failure.attributed ? {
          failureReasonCode: failure.failureReasonCode,
          sourceVersion: metadata.sourceVersion,
          localizationInputVersion: metadata.localizationInputVersion ?? null,
          targetLocale: locale,
          ...(metadata.localeFailures ? { localeFailures: metadata.localeFailures } : {}),
        } : null,
      });
      if (validity.localizedCoverage) return status("current", "ct_exact_translation_current", version);
      if (validity.reconciliationState === "NOT_APPLICABLE") return status("unknown", "ct_translation_identity_inconsistent", version);
      if (validity.reasons.some((reason) =>
        reason === "structurally_incomplete" || reason === "structured_content_malformed" ||
        reason === "substantive_prose_untranslated" || reason === "untranslated_source_equivalent" ||
        reason === "deterministic_placeholder" || reason === "unrecognized_provenance") ||
          validity.reconciliationState === "INVALID") {
        return status("gap", "ct_exact_invalid_translation", version);
      }
      if (validity.reconciliationState === "STALE") return status("gap", "ct_exact_stale_translation", version);
    }

    // Use the retry preflight for validated residuals, but never let its legacy
    // broad-attempt fallback prove locale ownership or mask a gap. Supplying
    // persisted evidence avoids triggering Registry or Glossary auto-seeding.
    const { buildPublicLocalizationRetryPreflight } = await import("./public-localization-retry-preflight.js");
    const preflight = await buildPublicLocalizationRetryPreflight({
      workItem: { ...input, sourceVersion: version, targetLanguage, state: "MISSING",
        autoNodeCount: 0, missingOrStaleNodeCount: 0, fallbackPaths: [] },
      persistedEvidence: { localeEligible: true, concepts },
    });
    if (!preflight.sourceResolvable || !preflight.presentationValid || !preflight.localeEligible ||
        !preflight.currentTranslationAbsent) {
      return status("unknown", "ct_live_preflight_inconsistent", version);
    }
    return status("gap", translation ? "ct_exact_translation_not_usable" : "ct_exact_attempt_without_translation", version);
  } catch {
    return status("unknown", "ct_inspection_unavailable");
  }
}

async function hasActiveWork(locale: string, identity: ContentStatusIdentity): Promise<boolean> {
  const db = database();
  if (!db) throw new Error("CT active-work evidence is unavailable.");
  const pending = await db.collection<AttemptRow>(collections.outbox).find({
    eventName: OUTBOX_EVENT,
    aggregateType: { $in: [OUTBOX_TYPE, SCOPED_CT_AGGREGATE_TYPE] },
    status: "pending",
  }, { projection: OUTBOX_PROJECTION, maxTimeMS: QUERY_TIMEOUT_MS })
    .sort({ createdAt: -1, eventId: -1 }).limit(ACTIVATION_PENDING_LIMIT + 1).toArray();
  if (pending.length > ACTIVATION_PENDING_LIMIT) return true;
  for (const row of pending) {
    const observation = projectCtStatusObservation(row, locale, false);
    if (observation === "active_locale_unproven") return true;
    if (observation?.identity && observation.identity.kind === identity.kind &&
        observation.identity.sourceId === identity.sourceId) {
      return true;
    }
  }
  const claims = await db.collection<{ eventId: string }>(collections.processedEvents).find({
    consumerId: CT_CONSUMER_ID,
    status: "processing",
    claimedAt: { $gt: new Date(Date.now() - CLAIM_STALE_MS).toISOString(), $lte: new Date().toISOString() },
  }, { projection: { _id: 0, eventId: 1 }, maxTimeMS: QUERY_TIMEOUT_MS })
    .limit(ACTIVATION_PENDING_LIMIT + 1).toArray();
  if (claims.length > ACTIVATION_PENDING_LIMIT) return true;
  if (!claims.length) return false;
  const claimedRows = await db.collection<AttemptRow>(collections.outbox).find({
    eventName: OUTBOX_EVENT,
    eventId: { $in: claims.map(({ eventId }) => eventId) },
  }, { projection: OUTBOX_PROJECTION, maxTimeMS: QUERY_TIMEOUT_MS }).limit(claims.length).toArray();
  const claimedById = new Map(claimedRows.map((row) => [row.eventId, row]));
  for (const { eventId } of claims) {
    const row = claimedById.get(eventId);
    if (!row) return true;
    const observation = projectCtStatusObservation(row, locale, true);
    if (observation === "active_locale_unproven") return true;
    if (observation?.identity && observation.identity.kind === identity.kind &&
        observation.identity.sourceId === identity.sourceId) {
      return true;
    }
  }
  return false;
}

export const ctContentStatusReader: ContentStatusReader = { listSources, listObserved, inspect, hasActiveWork };

const ACTIVATION_CT_KINDS = new Set<string>(LANGUAGE_ACTIVATION_CT_OWNED_KINDS);
const ACTIVATION_PENDING_LIMIT = 128;
const ACTIVE_PROJECTION = { _id: 0, eventId: 1, aggregateId: 1, aggregateType: 1, envelope: 1 };
const warmFilter = { eventName: OUTBOX_EVENT, aggregateType: OUTBOX_TYPE };

/** Unlike the status UI, activation must block even on broad or corrupted pending rows. */
export function projectActivationCtActiveAttempt(row: AttemptRow, locale: string) {
  if (row.aggregateType === SCOPED_CT_AGGREGATE_TYPE) {
    const identity = scopedIdentityFor(row);
    if (identity && normalizeLanguageRegistryLocaleKey(identity.locale) !== locale) return null;
    return [row.eventId, row.aggregateId, identity?.kind ?? null, identity?.sourceId ?? null,
      identity?.version ?? null, identity ? [identity.locale] : []] as const;
  }
  const payload = payloadFor(row);
  const identity = attemptIdentity(payload?.sourceKind, payload?.sourceRecordId, row);
  const scope = Array.isArray(payload?.targetLocales) &&
      payload.targetLocales.every((value) => token(value))
    ? [...new Set<string>(payload.targetLocales.map(normalizeLanguageRegistryLocaleKey))].sort()
    : [];
  if (identity && (!ACTIVATION_CT_KINDS.has(identity.kind) ||
      (scope.length > 0 && !scope.includes(locale)))) return null;
  return [
    row.eventId ?? null,
    row.aggregateId ?? null,
    identity?.kind ?? null,
    identity?.sourceId ?? null,
    versionToken(payload?.sourceVersion),
    scope,
  ] as const;
}

export async function readActivationCtActiveAttempts(db: Db, locale: string, session?: ClientSession) {
  // Pending remains pending through dispatch (including deferrals and live claims).
  // Check recent claims separately so an unjoined or legacy claim cannot prove quiet.
  const pending = await db.collection<AttemptRow>(collections.outbox).find({
    eventName: OUTBOX_EVENT, status: "pending",
  }, { session, projection: ACTIVE_PROJECTION, maxTimeMS: QUERY_TIMEOUT_MS })
    .sort({ eventId: 1 }).limit(ACTIVATION_PENDING_LIMIT + 1).toArray();
  type ActiveBasis = readonly [string | null, string | null, string | null, string | null, string | null, readonly string[]];
  const active: (readonly ["pending" | "running", ActiveBasis])[] = pending.slice(0, ACTIVATION_PENDING_LIMIT).flatMap((row) => {
    const observation = projectActivationCtActiveAttempt(row, locale);
    return observation ? [["pending", observation] as const] : [];
  });
  if (active.length > 0 || pending.length > ACTIVATION_PENDING_LIMIT) {
    return { active, truncated: pending.length > ACTIVATION_PENDING_LIMIT };
  }
  const claims = await db.collection<{ eventId: string }>(collections.processedEvents).find({
    consumerId: CT_CONSUMER_ID,
    status: "processing",
    claimedAt: { $gt: new Date(Date.now() - CLAIM_STALE_MS).toISOString() },
  }, { session, projection: { _id: 0, eventId: 1 }, maxTimeMS: QUERY_TIMEOUT_MS })
    .sort({ eventId: 1 }).limit(ACTIVATION_PENDING_LIMIT + 1).toArray();
  const pendingIds = new Set(pending.map(({ eventId }) => eventId));
  const additionalClaims = claims.slice(0, ACTIVATION_PENDING_LIMIT)
    .map(({ eventId }) => eventId).filter((id) => !pendingIds.has(id));
  if (additionalClaims.length > 0) {
    const rows = await db.collection<AttemptRow>(collections.outbox).find({
      eventName: OUTBOX_EVENT, eventId: { $in: additionalClaims },
    }, { session, projection: ACTIVE_PROJECTION, maxTimeMS: QUERY_TIMEOUT_MS })
      .limit(additionalClaims.length).toArray();
    const byId = new Map(rows.map((row) => [row.eventId, row]));
    for (const id of additionalClaims) {
      const row = byId.get(id);
      if (!row) active.push(["running", [id ?? null, null, null, null, null, []]]);
      else {
        const observation = projectActivationCtActiveAttempt(row, locale);
        if (observation) active.push(["running", observation]);
      }
    }
  }
  return {
    active,
    truncated: claims.length > ACTIVATION_PENDING_LIMIT,
  };
}

/** Historical failures only matter for the exact terminology-input exception. */
export async function readActivationCtInputFailure(
  db: Db, identity: ContentStatusIdentity, version: string, locale: string, session?: ClientSession,
): Promise<{ failure: AttemptedCurrentInputFailure | null; truncated: boolean }> {
  const rows = await db.collection<AttemptRow>(collections.outbox).find({
    ...warmFilter, status: "failed", aggregateId: `${identity.kind}::${identity.sourceId}`,
  }, { session, projection: OUTBOX_PROJECTION, maxTimeMS: QUERY_TIMEOUT_MS })
    .sort({ createdAt: -1, eventId: -1 }).limit(IDENTITY_ATTEMPT_LIMIT + 1).toArray();
  for (const row of rows.slice(0, IDENTITY_ATTEMPT_LIMIT)) {
    const evidence = attemptEvidence(row, locale);
    if (!evidence?.identity || !evidence.metadata || evidence.version !== version) continue;
    const metadata = evidence.metadata;
    const failure = resolveLocaleFailureFromMetadata(metadata, locale);
    if (!failure.attributed) continue;
    return { failure: {
      failureReasonCode: failure.failureReasonCode,
      sourceVersion: metadata.sourceVersion,
      localizationInputVersion: metadata.localizationInputVersion ?? null,
      targetLocale: locale,
      localeFailures: metadata.localeFailures,
    }, truncated: false };
  }
  return { failure: null, truncated: rows.length > IDENTITY_ATTEMPT_LIMIT };
}
