/**
 * WEB_UI message pack repository — Mongo + memory (Brand Localization pattern).
 */

import type {
  WebUiMessagePackExpectedRevision,
  WebUiMessagePackRecord,
  WebUiMessagePackUpsertInput,
  WebUiMessageTree,
} from "@hu/types";
import {
  isWebUiMessagePackStatus,
  normalizeLanguageRegistryLocaleKey,
} from "@hu/types";

import type { ClientSession, Document } from "mongodb";

import { MONGO_COLLECTIONS } from "../../infrastructure/mongodb/mongo-collections.js";
import { isMongoConfigured } from "../../infrastructure/mongodb/mongo-config.js";
import { connectMongoClient } from "../../infrastructure/mongodb/mongo-connection.js";
import { getMongoCollection } from "../../infrastructure/mongodb/mongo-database.js";
import { record } from "../administration/audit.service.js";
import { getWebUiCatalogWriteMode, withWebUiCatalogWriteAuthority } from "./web-ui-catalog-write-guard.js";
import {
  WebUiMessagePackNotFoundError,
  WebUiMessagePackPersistenceError,
  WebUiMessagePackRevisionConflictError,
  WebUiMessagePackValidationError,
} from "./web-ui-message-pack.errors.js";
import {
  compareAndSetWebUiMessagePackMemory,
  getWebUiMessagePackByLocaleMemory,
  listWebUiMessagePackMemory,
  resetWebUiMessagePackMemoryForTests,
} from "./web-ui-message-pack.memory.store.js";
import {
  fromWebUiMessagePackMongoDocument,
  toWebUiMessagePackMongoDocument,
  type WebUiMessagePackMongoDocument,
} from "./web-ui-message-pack.mongo-document.js";
import {
  changedWebUiLeafPaths,
  existingWebUiLeavesChanged,
  listBlockingWebUiFoundationFailures,
  readWebUiStringLeaf,
  validateWebUiMessageTreeAgainstEnglish,
  webUiFoundationFailuresBlockPersist,
} from "./web-ui-message-pack.validate.js";
import {
  getCachedPublishedWebUiRuntime,
  invalidatePublishedWebUiRuntimeCache,
  rememberPublishedWebUiRuntime,
  resetPublishedWebUiRuntimeCacheForTests,
  type PublishedWebUiRuntimePayload,
} from "./published-web-ui-runtime-cache.js";

/**
 * Public runtime miss projection. Omits sourceFingerprintsByPath and other
 * persistence-only fields. Admin/preparation reads do not use this projection.
 */
export const PUBLISHED_WEB_UI_RUNTIME_PROJECTION = {
  _id: 0,
  locale: 1,
  localeKey: 1,
  status: 1,
  revision: 1,
  messages: 1,
} as const;

type PublishedWebUiRuntimeMongoSlice = {
  locale: string;
  localeKey: string;
  status: WebUiMessagePackRecord["status"];
  revision: number;
  messages: WebUiMessageTree;
};

let publishedRuntimeStoreReads = 0;
let publishedRuntimeStoreReaderOverride: ((
  localeKey: string,
) => Promise<PublishedWebUiRuntimePayload | null>) | null = null;
let publishedRuntimeEvidenceReaderOverride: ((
  locale: string,
) => Promise<PublishedWebUiRuntimeEvidence | null>) | null = null;

let forceMemoryForTests = false;

export function setWebUiMessagePackForceMemoryForTests(enabled: boolean): void {
  forceMemoryForTests = enabled;
}

export function resetWebUiMessagePackStoreForTests(): void {
  resetWebUiMessagePackMemoryForTests();
  resetPublishedWebUiRuntimeCacheForTests();
  publishedRuntimeStoreReads = 0;
  publishedRuntimeStoreReaderOverride = null;
  publishedRuntimeEvidenceReaderOverride = null;
}

export function setPublishedWebUiRuntimeStoreReaderForTests(
  reader: ((localeKey: string) => Promise<PublishedWebUiRuntimePayload | null>) | null,
): void {
  publishedRuntimeStoreReaderOverride = reader;
}

export function setPublishedWebUiRuntimeEvidenceReaderForTests(
  reader: ((locale: string) => Promise<PublishedWebUiRuntimeEvidence | null>) | null,
): void {
  publishedRuntimeEvidenceReaderOverride = reader;
}

export function getPublishedWebUiRuntimeStoreReadCountForTests(): number {
  return publishedRuntimeStoreReads;
}

function shouldUseMemoryAdapter(): boolean {
  return forceMemoryForTests || !isMongoConfigured();
}

async function ensureMongoReady(): Promise<void> {
  if (!isMongoConfigured()) {
    throw new WebUiMessagePackPersistenceError("MongoDB is not configured.");
  }
  await connectMongoClient();
}

function collection() {
  return getMongoCollection<WebUiMessagePackMongoDocument>(
    MONGO_COLLECTIONS.webUiMessagePacks,
  );
}

function packIdForLocale(locale: string): string {
  return `web-ui-pack-${normalizeLanguageRegistryLocaleKey(locale)}`;
}

export async function listWebUiMessagePacks(): Promise<readonly WebUiMessagePackRecord[]> {
  if (shouldUseMemoryAdapter()) {
    return listWebUiMessagePackMemory().sort((a, b) => a.locale.localeCompare(b.locale));
  }
  await ensureMongoReady();
  const docs = await collection().find({}).toArray();
  return docs
    .map((doc) => fromWebUiMessagePackMongoDocument(doc))
    .sort((a, b) => a.locale.localeCompare(b.locale));
}

export async function getWebUiMessagePackByLocale(
  locale: string,
): Promise<WebUiMessagePackRecord | null> {
  const localeKey = normalizeLanguageRegistryLocaleKey(locale);
  if (!localeKey) {
    return null;
  }
  if (shouldUseMemoryAdapter()) {
    return getWebUiMessagePackByLocaleMemory(localeKey);
  }
  await ensureMongoReady();
  const doc = await collection().findOne({ localeKey });
  return doc ? fromWebUiMessagePackMongoDocument(doc) : null;
}

export async function getPublishedWebUiMessagePackByLocale(
  locale: string,
): Promise<WebUiMessagePackRecord | null> {
  const pack = await getWebUiMessagePackByLocale(locale);
  if (!pack || pack.status !== "published") {
    return null;
  }
  return pack;
}

function toPublishedRuntimePayload(input: {
  readonly locale: string;
  readonly revision: number;
  readonly status: WebUiMessagePackRecord["status"];
  readonly messages: WebUiMessageTree;
}): PublishedWebUiRuntimePayload | null {
  if (input.status !== "published") {
    return null;
  }
  return {
    locale: input.locale,
    revision: input.revision,
    messages: input.messages,
    source: "remote",
  };
}

async function readPublishedWebUiRuntimeFromMongo(
  localeKey: string,
): Promise<PublishedWebUiRuntimePayload | null> {
  await ensureMongoReady();
  const doc = await collection().findOne({ localeKey }, {
    projection: PUBLISHED_WEB_UI_RUNTIME_PROJECTION,
  });
  if (!doc) {
    return null;
  }
  const slice = doc as PublishedWebUiRuntimeMongoSlice;
  return toPublishedRuntimePayload(slice);
}

async function readPublishedWebUiRuntimeFromStore(
  localeKey: string,
): Promise<PublishedWebUiRuntimePayload | null> {
  publishedRuntimeStoreReads += 1;
  if (publishedRuntimeStoreReaderOverride) {
    return publishedRuntimeStoreReaderOverride(localeKey);
  }
  if (shouldUseMemoryAdapter()) {
    const pack = getWebUiMessagePackByLocaleMemory(localeKey);
    if (!pack) {
      return null;
    }
    return toPublishedRuntimePayload(pack);
  }
  return readPublishedWebUiRuntimeFromMongo(localeKey);
}

/**
 * Public SSR/runtime read. Cache hit skips Mongo. Miss uses the public projection.
 * Full-document reads used by Admin and preparation stay on getWebUiMessagePackByLocale.
 */
export async function getPublishedWebUiRuntimePayload(
  locale: string,
): Promise<PublishedWebUiRuntimePayload | null> {
  const localeKey = normalizeLanguageRegistryLocaleKey(locale);
  if (!localeKey) {
    return null;
  }
  const cached = getCachedPublishedWebUiRuntime(localeKey);
  if (cached) {
    return cached;
  }
  const loaded = await readPublishedWebUiRuntimeFromStore(localeKey);
  if (!loaded) {
    return null;
  }
  rememberPublishedWebUiRuntime(localeKey, loaded);
  return loaded;
}

export type PublishedWebUiRuntimeEvidence = {
  readonly locale: string;
  readonly revision: number;
  readonly topLevelKeyCount: number;
};

/**
 * Key count WEB observes after the public route's JSON serialization.
 * Plain catalogs use Object.keys. Values that JSON drops or rejects, and
 * BSON helper objects with toJSON, use that same serialization.
 */
export function publishedWebUiMessagesTopLevelKeyCount(messages: unknown): number {
  if (messages == null || typeof messages !== "object") {
    return 0;
  }
  if (jsonObjectKeyCountMatchesSerialization(messages, new Set())) {
    return Object.keys(messages).length;
  }
  try {
    const parsed: unknown = JSON.parse(JSON.stringify(messages));
    if (parsed == null || typeof parsed !== "object") {
      return 0;
    }
    return Object.keys(parsed).length;
  } catch {
    return 0;
  }
}

function jsonObjectKeyCountMatchesSerialization(value: unknown, seen: Set<object>): boolean {
  if (
    value === undefined ||
    typeof value === "function" ||
    typeof value === "symbol" ||
    typeof value === "bigint"
  ) {
    return false;
  }
  if (value == null || typeof value !== "object") {
    return true;
  }
  if (seen.has(value)) {
    return false;
  }
  if (Array.isArray(value)) {
    if (Object.keys(value).length !== value.length) {
      return false;
    }
  } else {
    const prototype = Object.getPrototypeOf(value) as object | null;
    if (prototype !== Object.prototype && prototype !== null) {
      return false;
    }
  }
  seen.add(value);
  const children = Array.isArray(value)
    ? value
    : Object.values(value as Record<string, unknown>);
  for (const child of children) {
    if (!jsonObjectKeyCountMatchesSerialization(child, seen)) {
      return false;
    }
  }
  return true;
}

/**
 * Guard both operators. $cond may evaluate an unused branch, so each operator
 * receives a value of the type it accepts even when messages is not that type.
 */
function publishedWebUiEvidenceCountExpression(): Document {
  const messagesIsObject: Document = { $eq: [{ $type: "$messages" }, "object"] };
  const messagesIsArray: Document = { $eq: [{ $type: "$messages" }, "array"] };
  return {
    $cond: [
      messagesIsObject,
      {
        $size: {
          $objectToArray: {
            $cond: [messagesIsObject, "$messages", { __huEvidenceGuard: 0 }],
          },
        },
      },
      {
        $cond: [
          messagesIsArray,
          { $size: { $cond: [messagesIsArray, "$messages", []] } },
          0,
        ],
      },
    ],
  };
}

/**
 * One indexed localeKey lookup, then the published-status filter.
 * The projection returns the count only. messages stays in MongoDB.
 */
export function buildPublishedWebUiEvidencePipeline(localeKey: string): Document[] {
  const messagesIsObject: Document = { $eq: [{ $type: "$messages" }, "object"] };
  const messagesIsArray: Document = { $eq: [{ $type: "$messages" }, "array"] };
  return [
    { $match: { localeKey } },
    { $match: { status: "published" } },
    {
      $project: {
        _id: 0,
        locale: 1,
        revision: 1,
        messagesType: { $type: "$messages" },
        topLevelKeyCount: publishedWebUiEvidenceCountExpression(),
        // Same snapshot as the count. Objects and arrays omit the value so the
        // catalog does not cross to the API. Other BSON types keep it for the
        // JSON key count. $$REMOVE drops the field from this one result.
        fallbackMessages: {
          $cond: [{ $or: [messagesIsObject, messagesIsArray] }, "$$REMOVE", "$messages"],
        },
      },
    },
    { $limit: 1 },
  ];
}

function evidenceFromPublishedPayload(
  payload: PublishedWebUiRuntimePayload,
): PublishedWebUiRuntimeEvidence {
  return {
    locale: payload.locale,
    revision: payload.revision,
    topLevelKeyCount: publishedWebUiMessagesTopLevelKeyCount(payload.messages),
  };
}

type PublishedWebUiEvidenceAggregateRow = {
  locale: string;
  revision: number;
  messagesType?: string;
  topLevelKeyCount: number;
  fallbackMessages?: unknown;
};

function publishedEvidenceFromCount(
  locale: string,
  revision: number,
  topLevelKeyCount: number,
): PublishedWebUiRuntimeEvidence {
  if (
    !Number.isSafeInteger(revision) ||
    !Number.isSafeInteger(topLevelKeyCount) ||
    topLevelKeyCount < 0
  ) {
    throw new WebUiMessagePackPersistenceError(
      "Published WEB_UI evidence response was incomplete.",
    );
  }
  return { locale, revision, topLevelKeyCount };
}

async function readPublishedWebUiRuntimeEvidenceFromMongo(
  localeKey: string,
): Promise<PublishedWebUiRuntimeEvidence | null> {
  await ensureMongoReady();
  const rows = await collection()
    .aggregate<PublishedWebUiEvidenceAggregateRow>(buildPublishedWebUiEvidencePipeline(localeKey))
    .toArray();
  const row = rows[0];
  if (!row || typeof row.locale !== "string") {
    return null;
  }
  // One aggregation document supplies locale, revision, and the count.
  // Objects and arrays use the MongoDB count. Other BSON types use the value
  // carried on that same document. A later write cannot change only one field.
  if (row.messagesType === "object" || row.messagesType === "array") {
    return publishedEvidenceFromCount(row.locale, row.revision, row.topLevelKeyCount);
  }
  return publishedEvidenceFromCount(
    row.locale,
    row.revision,
    publishedWebUiMessagesTopLevelKeyCount(row.fallbackMessages),
  );
}

/**
 * Public SEO evidence read.
 * A cache hit counts keys on the payload the full route would serve.
 * A miss aggregates one published document and does not fill the full-payload cache.
 */
export async function getPublishedWebUiRuntimeEvidence(
  locale: string,
): Promise<PublishedWebUiRuntimeEvidence | null> {
  if (publishedRuntimeEvidenceReaderOverride) {
    return publishedRuntimeEvidenceReaderOverride(locale);
  }
  const localeKey = normalizeLanguageRegistryLocaleKey(locale);
  if (!localeKey) {
    return null;
  }
  const cached = getCachedPublishedWebUiRuntime(localeKey);
  if (cached) {
    return evidenceFromPublishedPayload(cached);
  }
  if (shouldUseMemoryAdapter()) {
    const pack = getWebUiMessagePackByLocaleMemory(localeKey);
    if (!pack || pack.status !== "published") {
      return null;
    }
    return {
      locale: pack.locale,
      revision: pack.revision,
      topLevelKeyCount: publishedWebUiMessagesTopLevelKeyCount(pack.messages),
    };
  }
  return readPublishedWebUiRuntimeEvidenceFromMongo(localeKey);
}

function assertWebUiMessageTreeForUpsert(messages: WebUiMessageTree): void {
  const validation = validateWebUiMessageTreeAgainstEnglish(messages);
  if (validation.rejectedUnknownPaths.length > 0) {
    throw new WebUiMessagePackValidationError(
      `Unknown WEB_UI paths (not in English catalog): ${validation.rejectedUnknownPaths
        .slice(0, 8)
        .join(", ")}`,
    );
  }
  if (validation.rejectedNonStringPaths.length > 0) {
    throw new WebUiMessagePackValidationError(
      `Non-string WEB_UI leaves: ${validation.rejectedNonStringPaths.slice(0, 8).join(", ")}`,
    );
  }
  if (validation.placeholderMismatchPaths.length > 0) {
    throw new WebUiMessagePackValidationError(
      `Placeholder or message structure mismatch: ${validation.placeholderMismatchPaths
        .slice(0, 8)
        .join("; ")}`,
    );
  }
}

function isMongoDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error != null &&
    "code" in error &&
    (error as { code?: unknown }).code === 11000
  );
}

/**
 * Internal convenience writer; observe once, then use the same guarded CAS as
 * all other writers. Never retarget a concurrent new revision.
 */
export async function upsertWebUiMessagePack(
  input: WebUiMessagePackUpsertInput,
): Promise<WebUiMessagePackRecord> {
  const existing = await getWebUiMessagePackByLocale(input.locale);
  return compareAndSetWebUiMessagePack({
    ...input,
    expectedRevision: existing?.revision ?? null,
    expectedSourceFingerprintsByPath: existing?.sourceFingerprintsByPath ?? null,
  });
}

function assertCatalogWriteMode(): void {
  const mode = getWebUiCatalogWriteMode();
  if (mode === "frozen" || (mode === "guarded" && shouldUseMemoryAdapter())) {
    throw new WebUiMessagePackRevisionConflictError("WEB_UI catalog writes are paused or durable ownership is unavailable.");
  }
}

export type CompareAndSetWebUiMessagePackInput = {
  readonly locale: string;
  readonly messages: WebUiMessageTree;
  readonly status?: WebUiMessagePackUpsertInput["status"];
  readonly sourceNote?: string | null;
  readonly updatedByParticipantId?: string | null;
  readonly sourceFingerprintsByPath?: WebUiMessagePackUpsertInput["sourceFingerprintsByPath"];
  /** number = update at revision; null = create only. */
  readonly expectedRevision: WebUiMessagePackExpectedRevision;
  /** Omit for revision-only CAS; null matches absent/null fingerprints, not an empty map. */
  readonly expectedSourceFingerprintsByPath?: Readonly<Record<string, string>> | null;
  /**
   * Add missing translations only. Keeps full-tree validation for every other
   * caller. On update, existing string leaves must be unchanged and only new
   * paths are checked against the English foundation.
   */
  readonly preserveExistingPublishedLeaves?: boolean;
  /**
   * Update selected translations only. The stored tree may change solely at
   * these existing string paths. Full-catalog validation stays in force for
   * every caller that does not set this field.
   */
  readonly allowedChangedPaths?: readonly string[];
  /** Private operation receipts, inserted atomically with a selected update. */
  readonly recordTranslationReviewKeys?: readonly string[];
  /** Set only after the administration service authorizes the actor. */
  readonly auditAdministrativeWrite?: true;
};

async function auditGuardedWrite(input: CompareAndSetWebUiMessagePackInput, session?: ClientSession) {
  if (!session || !input.auditAdministrativeWrite) return;
  await record({
    actorParticipantId: input.updatedByParticipantId ?? "",
    action: "localization.web_ui_catalog.write",
    targetType: "web_ui_catalog",
    targetId: normalizeLanguageRegistryLocaleKey(input.locale),
    beforeSummary: `revision=${input.expectedRevision ?? "none"}`,
    afterSummary: `revision=${(input.expectedRevision ?? 0) + 1}; status=${input.status ?? "published"}; reviewedOperations=${input.recordTranslationReviewKeys?.length ?? 0}`,
  }, session);
}

function expectedWebUiSourceFingerprintsFilter(
  expected: Readonly<Record<string, string>> | null | undefined,
): Document {
  if (expected === undefined) {
    return {};
  }
  const field = "$sourceFingerprintsByPath";
  if (expected === null) {
    return { $expr: { $eq: [{ $ifNull: [field, null] }, null] } };
  }
  // Compare exact map contents without depending on BSON field order or interpreting
  // the dotted English paths as field references.
  return {
    $expr: {
      $cond: [
        { $eq: [{ $type: field }, "object"] },
        {
          $setEquals: [
            { $objectToArray: field },
            { $literal: Object.entries(expected).map(([k, v]) => ({ k, v })) },
          ],
        },
        false,
      ],
    },
  };
}

/**
 * Atomic compare-and-set by localeKey, revision, and optional fingerprint snapshot.
 * Never uses GET-then-PUT as the concurrency mechanism.
 */
export async function compareAndSetWebUiMessagePack(
  input: CompareAndSetWebUiMessagePackInput,
): Promise<WebUiMessagePackRecord> {
  assertCatalogWriteMode();
  const locale = input.locale.trim();
  const localeKey = normalizeLanguageRegistryLocaleKey(locale);
  if (!localeKey) {
    throw new WebUiMessagePackValidationError("locale is required.");
  }

  const status = input.status ?? "published";
  if (!isWebUiMessagePackStatus(status)) {
    throw new WebUiMessagePackValidationError("status must be draft or published.");
  }

  if (
    input.expectedRevision !== null &&
    (!Number.isInteger(input.expectedRevision) || input.expectedRevision < 1)
  ) {
    throw new WebUiMessagePackValidationError(
      "expectedRevision must be a positive integer or null.",
    );
  }

  if (input.expectedRevision === null && input.expectedSourceFingerprintsByPath != null) {
    throw new WebUiMessagePackValidationError(
      "A create-only WEB_UI write cannot expect an existing source fingerprint map.",
    );
  }
  if (getWebUiCatalogWriteMode() === "guarded" && input.expectedRevision !== null &&
      input.sourceFingerprintsByPath !== undefined && input.expectedSourceFingerprintsByPath === undefined) {
    throw new WebUiMessagePackValidationError("A WEB_UI fingerprint update must compare the observed fingerprint map.");
  }

  const now = new Date().toISOString();
  const conflictMessage =
    input.expectedRevision === null
      ? `WEB_UI message pack already exists for locale ${locale}.`
      : `WEB_UI message pack revision conflict for locale ${locale} (expected ${input.expectedRevision}).`;

  if (input.preserveExistingPublishedLeaves && input.allowedChangedPaths) {
    throw new WebUiMessagePackValidationError(
      "Selected translation updates cannot use Add missing preservation.",
    );
  }
  const reviewKeys = input.recordTranslationReviewKeys ?? [];
  if (reviewKeys.length > 0 && (
    !input.allowedChangedPaths || new Set(reviewKeys).size !== reviewKeys.length ||
    reviewKeys.length > input.allowedChangedPaths.length ||
    reviewKeys.some((key) => !/^[a-f0-9]{64}$/.test(key))
  )) {
    throw new WebUiMessagePackValidationError("Invalid selected translation review receipts.");
  }

  if (input.preserveExistingPublishedLeaves && input.expectedRevision !== null) {
    const existing = await getWebUiMessagePackByLocale(locale);
    if (!existing || existing.revision !== input.expectedRevision) {
      throw new WebUiMessagePackRevisionConflictError(conflictMessage);
    }
    if (existingWebUiLeavesChanged(existing.messages, input.messages)) {
      throw new WebUiMessagePackValidationError(
        "Existing published WEB_UI values cannot be changed by Add missing translations.",
      );
    }
    const blocking = listBlockingWebUiFoundationFailures({
      existing: existing.messages,
      next: input.messages,
    });
    if (webUiFoundationFailuresBlockPersist(blocking)) {
      throw new WebUiMessagePackValidationError(
        "Merged WEB_UI catalog failed English foundation validation.",
      );
    }
  } else if (input.allowedChangedPaths) {
    if (input.expectedRevision === null) {
      throw new WebUiMessagePackValidationError(
        "Selected translation updates require an existing published revision.",
      );
    }
    const existing = await getWebUiMessagePackByLocale(locale);
    if (!existing || existing.revision !== input.expectedRevision) {
      throw new WebUiMessagePackRevisionConflictError(conflictMessage);
    }
    const allowed = new Set(input.allowedChangedPaths);
    if (allowed.size === 0 || allowed.size !== input.allowedChangedPaths.length) {
      throw new WebUiMessagePackValidationError(
        "Selected translation paths must be explicit and unique.",
      );
    }
    for (const pathKey of allowed) {
      if (readWebUiStringLeaf(input.messages, pathKey) === undefined) {
        throw new WebUiMessagePackValidationError(
          `Selected translation path is not an existing string: ${pathKey}`,
        );
      }
    }
    const unexpected = changedWebUiLeafPaths(existing.messages, input.messages).filter(
      (pathKey) => !allowed.has(pathKey),
    );
    if (unexpected.length > 0) {
      throw new WebUiMessagePackValidationError(
        "Selected translation update cannot modify other keys.",
      );
    }
  } else {
    assertWebUiMessageTreeForUpsert(input.messages);
  }

  if (input.expectedRevision === null) {
    const record: WebUiMessagePackRecord = {
      packId: packIdForLocale(locale),
      locale,
      revision: 1,
      status,
      messages: input.messages,
      createdAt: now,
      updatedAt: now,
      updatedByParticipantId: input.updatedByParticipantId ?? null,
      sourceNote: input.sourceNote ?? null,
      sourceFingerprintsByPath: input.sourceFingerprintsByPath ?? null,
    };

    if (shouldUseMemoryAdapter()) {
      const ok = compareAndSetWebUiMessagePackMemory({
        localeKey,
        expectedRevision: null,
        next: record,
      });
      if (!ok) {
        throw new WebUiMessagePackRevisionConflictError(conflictMessage);
      }
      invalidatePublishedWebUiRuntimeCache(localeKey);
      return record;
    }

    await ensureMongoReady();
    try {
      await withWebUiCatalogWriteAuthority(locale, async session => {
        const inserted = await collection().insertOne(toWebUiMessagePackMongoDocument(record, localeKey), { session });
        await auditGuardedWrite(input, session);
        return inserted;
      });
    } catch (error) {
      if (isMongoDuplicateKeyError(error)) {
        throw new WebUiMessagePackRevisionConflictError(conflictMessage);
      }
      throw error;
    }
    invalidatePublishedWebUiRuntimeCache(localeKey);
    return record;
  }

  const expectedRevision = input.expectedRevision;
  const nextRevision = expectedRevision + 1;

  if (shouldUseMemoryAdapter()) {
    const existing = getWebUiMessagePackByLocaleMemory(localeKey);
    if (!existing || existing.revision !== expectedRevision ||
      reviewKeys.some((key) => existing.appliedTranslationReviewKeys?.includes(key))) {
      throw new WebUiMessagePackRevisionConflictError(conflictMessage);
    }
    const record: WebUiMessagePackRecord = {
      packId: existing.packId,
      locale: existing.locale,
      revision: nextRevision,
      status,
      messages: input.messages,
      createdAt: existing.createdAt,
      updatedAt: now,
      updatedByParticipantId: input.updatedByParticipantId ?? null,
      sourceNote: input.sourceNote ?? null,
      sourceFingerprintsByPath:
        input.sourceFingerprintsByPath === undefined
          ? existing.sourceFingerprintsByPath ?? null
          : input.sourceFingerprintsByPath,
      ...(reviewKeys.length > 0 || existing.appliedTranslationReviewKeys
        ? { appliedTranslationReviewKeys: [...(existing.appliedTranslationReviewKeys ?? []), ...reviewKeys] }
        : {}),
    };
    const ok = compareAndSetWebUiMessagePackMemory({
      localeKey,
      expectedRevision,
      expectedSourceFingerprintsByPath: input.expectedSourceFingerprintsByPath,
      next: record,
    });
    if (!ok) {
      throw new WebUiMessagePackRevisionConflictError(conflictMessage);
    }
    invalidatePublishedWebUiRuntimeCache(localeKey);
    return record;
  }

  await ensureMongoReady();
  const setFields: Record<string, unknown> = {
    revision: nextRevision,
    status,
    messages: input.messages,
    updatedAt: now,
    updatedByParticipantId: input.updatedByParticipantId ?? null,
    sourceNote: input.sourceNote ?? null,
  };
  if (input.sourceFingerprintsByPath !== undefined) {
    setFields.sourceFingerprintsByPath = input.sourceFingerprintsByPath;
  }

  const doc = await withWebUiCatalogWriteAuthority(locale, async session => {
    const updated = await collection().findOneAndUpdate(
      {
        localeKey,
        revision: expectedRevision,
        ...expectedWebUiSourceFingerprintsFilter(input.expectedSourceFingerprintsByPath),
        ...(reviewKeys.length > 0 && { appliedTranslationReviewKeys: { $nin: [...reviewKeys] } }),
      },
      {
        $set: setFields,
        ...(reviewKeys.length > 0 && { $addToSet: { appliedTranslationReviewKeys: { $each: [...reviewKeys] } } }),
      },
      { returnDocument: "after", session },
    );
    if (!updated) throw new WebUiMessagePackRevisionConflictError(conflictMessage);
    await auditGuardedWrite(input, session);
    return updated;
  });

  invalidatePublishedWebUiRuntimeCache(localeKey);
  return fromWebUiMessagePackMongoDocument(doc);
}

/**
 * Persist leaf fingerprints only on the observed published revision and fingerprint map.
 * Does not change messages, revision, or sourceNote, and does not validate again.
 * Returns null on conflict or when no published pack exists.
 */
export async function writePublishedWebUiSourceFingerprints(input: {
  readonly locale: string;
  readonly sourceFingerprintsByPath: Readonly<Record<string, string>>;
  readonly updatedAt: string;
  /** Pass the pack the stamp was derived from; omitted callers observe the pack here. */
  readonly expected?: Pick<WebUiMessagePackRecord, "revision" | "sourceFingerprintsByPath">;
}): Promise<WebUiMessagePackRecord | null> {
  assertCatalogWriteMode();
  if (getWebUiCatalogWriteMode() === "guarded" && input.expected === undefined) {
    throw new WebUiMessagePackValidationError("A WEB_UI stamp must use the pack it was derived from.");
  }
  const expected = input.expected ?? (await getPublishedWebUiMessagePackByLocale(input.locale));
  if (!expected) {
    return null;
  }
  const localeKey = normalizeLanguageRegistryLocaleKey(input.locale);
  const expectedSourceFingerprintsByPath = expected.sourceFingerprintsByPath ?? null;
  const setFields = {
    sourceFingerprintsByPath: input.sourceFingerprintsByPath,
    updatedAt: input.updatedAt,
  };
  if (shouldUseMemoryAdapter()) {
    const existing = getWebUiMessagePackByLocaleMemory(localeKey);
    if (existing?.status !== "published") {
      return null;
    }
    const next = { ...existing, ...setFields };
    const ok = compareAndSetWebUiMessagePackMemory({
      localeKey,
      expectedRevision: expected.revision,
      expectedSourceFingerprintsByPath,
      next,
    });
    return ok ? next : null;
  }
  await ensureMongoReady();
  try {
    const doc = await withWebUiCatalogWriteAuthority(input.locale, async session => {
      const updated = await collection().findOneAndUpdate(
        {
          localeKey,
          status: "published",
          revision: expected.revision,
          ...expectedWebUiSourceFingerprintsFilter(expectedSourceFingerprintsByPath),
        },
        { $set: setFields },
        { returnDocument: "after", session },
      );
      if (!updated) throw new WebUiMessagePackRevisionConflictError("WEB_UI fingerprints changed.");
      return updated;
    });
    return fromWebUiMessagePackMongoDocument(doc);
  } catch (e) {
    if (e instanceof WebUiMessagePackRevisionConflictError) return null;
    throw e;
  }
}

export async function requireWebUiMessagePackByLocale(
  locale: string,
): Promise<WebUiMessagePackRecord> {
  const pack = await getWebUiMessagePackByLocale(locale);
  if (!pack) {
    throw new WebUiMessagePackNotFoundError(`WEB_UI message pack not found: ${locale}`);
  }
  return pack;
}
