import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomUUID } from "node:crypto";
import {
  normalizeLanguageRegistryLocaleKey,
  type WebUiMessagePackRecord,
} from "@hu/types";
import type { ClientSession, Document, TransactionOptions } from "mongodb";
import { MONGO_COLLECTIONS } from "../../infrastructure/mongodb/mongo-collections.js";
import { connectMongoClient } from "../../infrastructure/mongodb/mongo-connection.js";
import { getMongoCollection } from "../../infrastructure/mongodb/mongo-database.js";
import { runMongoTransaction } from "../../infrastructure/mongodb/mongo-transaction.js";
import { assessWebUiMessageTreeReadiness } from "../language/language-localization-activation/assess-web-ui-catalog-readiness.js";
import { fromWebUiMessagePackMongoDocument, type WebUiMessagePackMongoDocument } from "./web-ui-message-pack.mongo-document.js";
import { WebUiMessagePackRevisionConflictError } from "./web-ui-message-pack.errors.js";

type Mode = "legacy" | "frozen" | "guarded";

export function getWebUiCatalogWriteMode(): Mode {
  const production = process.env.NODE_ENV === "production" || process.env.RENDER === "true";
  switch (process.env.HU_WEB_UI_CATALOG_WRITE_MODE?.trim()) {
    case undefined:
    case "legacy": return production ? "frozen" : "legacy";
    case "guarded": return "guarded";
    default: return "frozen";
  }
}

type Owner = { localeKey: string; jobId: string; generation: number; nonce: string };
type Guard = {
  _id: string;
  epoch: number;
  owner: Omit<Owner, "localeKey"> | null;
  updatedAt: string;
  statusFenceRevision?: number;
};

const ownership = new AsyncLocalStorage<Owner>();
const publicationEpoch = new AsyncLocalStorage<number>();
const guards = () => getMongoCollection<Guard>(MONGO_COLLECTIONS.webUiCatalogWriteGuards);
const jobs = () => getMongoCollection(MONGO_COLLECTIONS.languageActivationJobs);
const checkpoints = () => getMongoCollection(MONGO_COLLECTIONS.languageActivationWebUiCheckpoints);
const activeJobs = ["queued", "running", "waiting_for_data"];
const durableTransaction: TransactionOptions = {
  readPreference: "primary",
  readConcern: { level: "snapshot" },
  writeConcern: { w: "majority" },
};

function conflict(message: string): never {
  throw new WebUiMessagePackRevisionConflictError(message);
}

function keyFor(locale: string): string {
  return normalizeLanguageRegistryLocaleKey(locale) || conflict("Invalid WEB_UI locale.");
}

function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
      .map(([key, item]) => [key, stable(item)]));
  }
  return value;
}

/** Covers pack absence and stamp-only writes which deliberately retain the same revision. */
export function catalogWriteBasis(pack: WebUiMessagePackRecord | null): string {
  return createHash("sha256").update(JSON.stringify(stable(pack ? [
    pack.packId, pack.locale, pack.revision, pack.status, pack.createdAt, pack.updatedAt,
    pack.sourceNote ?? null, pack.updatedByParticipantId ?? null,
    pack.messages, pack.sourceFingerprintsByPath ?? null, pack.appliedTranslationReviewKeys ?? [],
  ] : null))).digest("hex");
}

function guardEpoch(guard: Guard | null): number {
  if (!guard) return 0;
  if (!Number.isSafeInteger(guard.epoch) || guard.epoch <= 0 ||
      (guard.owner !== null && (
        typeof guard.owner?.nonce !== "string" ||
        typeof guard.owner?.jobId !== "string" ||
        !Number.isSafeInteger(guard.owner?.generation)
      ))) conflict("WEB_UI catalog ownership is unknown.");
  return guard.epoch;
}

/**
 * Legacy jobs did not record UI ownership. Keep unresolved UI evidence blocked,
 * including recoverable checkpoints under older generations. The cutover must
 * drain old binaries: only new binaries serialize acquisition on the guard.
 */
async function observeLegacyUiOwnership(locale: string, session?: ClientSession): Promise<boolean> {
  const localeKey = keyFor(locale);
  const query = { localeKey };
  const read = { session, maxTimeMS: 3000 };
  const projection = { jobId: 1, generation: 1, status: 1, "domains.webUi": 1 };
  const latest = await jobs().findOne(query, { ...read, projection, sort: { generation: -1, updatedAt: -1 } });
  if (await checkpoints().findOne({
    locale: { $in: [...new Set([locale, localeKey, localeKey === "zh-hant" ? "zh-Hant" : localeKey])] },
    phase: { $ne: "ready" },
  }, { ...read, projection: { _id: 1 } })) return false;
  if (!latest) return true;

  const active = await jobs().find({ ...query, status: { $in: activeJobs } }, {
    ...read, projection,
  }).limit(17).toArray();
  if (active.length > 16) return false;
  const uiReady = (job: Document) => job.domains?.webUi?.status === "ready" &&
    job.domains?.webUi?.dataReady === true && !job.domains?.webUi?.providerFailure &&
    (job.domains?.webUi?.preparationPhase == null || job.domains?.webUi?.preparationPhase === "ready");
  if (active.some(job => !uiReady(job)) ||
      (latest.status !== "completed" &&
        (!["running", "waiting_for_data", "failed"].includes(latest.status) || !uiReady(latest)))) return false;
  if (latest.status === "completed" && active.length === 0) return true;

  const relevant = latest.status === "completed" ? active : [latest, ...active];
  const references = relevant.filter(job => job.domains.webUi.checkpointId != null);
  if (references.length) {
    const observed = await checkpoints().find({
      checkpointId: { $in: [...new Set(references.map(job => job.domains.webUi.checkpointId))] },
    }, { ...read, projection: { checkpointId: 1, locale: 1, jobId: 1, generation: 1, phase: 1 } }).limit(18).toArray();
    if (references.some(job => !observed.some(checkpoint =>
      checkpoint.checkpointId === job.domains.webUi.checkpointId &&
      checkpoint.jobId === job.jobId && checkpoint.generation === job.generation &&
      normalizeLanguageRegistryLocaleKey(checkpoint.locale) === localeKey && checkpoint.phase === "ready",
    ))) return false;
  }

  const doc = await getMongoCollection<WebUiMessagePackMongoDocument>(MONGO_COLLECTIONS.webUiMessagePacks)
    .findOne({ localeKey, status: "published" }, read);
  if (!doc) return false;
  const { messages } = fromWebUiMessagePackMongoDocument(doc);
  return assessWebUiMessageTreeReadiness({ messages, scope: "public" }).dataReady &&
    assessWebUiMessageTreeReadiness({ messages, scope: "participant" }).dataReady;
}

export type WebUiCatalogWriteAvailability =
  | { state: "available"; epoch: number }
  | { state: "activation_owned" | "unknown" | "frozen"; epoch?: never };

export async function inspectWebUiCatalogWriteAvailability(locale: string): Promise<WebUiCatalogWriteAvailability> {
  const mode = getWebUiCatalogWriteMode();
  if (mode === "frozen") return { state: "frozen" };
  if (mode !== "guarded") return { state: "unknown" };
  try {
    await connectMongoClient();
    const guard = await guards().findOne({ _id: keyFor(locale) }, { readConcern: { level: "majority" }, maxTimeMS: 3000 });
    const epoch = guardEpoch(guard);
    if (guard?.owner) return { state: "activation_owned" };
    return await observeLegacyUiOwnership(locale) ? { state: "available", epoch } : { state: "unknown" };
  } catch {
    return { state: "unknown" };
  }
}

export function runWithExpectedWebUiCatalogEpoch<T>(epoch: number, work: () => Promise<T>): Promise<T> {
  return publicationEpoch.run(epoch, work);
}

export function requireWebUiActivationCatalogOwner(locale: string): void {
  const mode = getWebUiCatalogWriteMode();
  if (mode === "frozen" || (mode === "guarded" && ownership.getStore()?.localeKey !== keyFor(locale))) {
    conflict("WEB_UI activation must own this catalog before preparing changes.");
  }
}

/** The guard collection is created by the first atomic write (Mongo replica set required). */
async function advanceGuard(
  localeKey: string,
  current: Guard | null,
  owner: Guard["owner"],
  session: ClientSession,
): Promise<void> {
  const epoch = guardEpoch(current);
  if (epoch === Number.MAX_SAFE_INTEGER) conflict("WEB_UI catalog write epoch is exhausted.");
  const update = { epoch: epoch + 1, owner, updatedAt: new Date().toISOString() };
  if (!current) {
    try {
      await guards().insertOne({ _id: localeKey, ...update }, { session });
    } catch (e) {
      if ((e as { code?: number })?.code === 11000) conflict("WEB_UI catalog ownership changed. Check again.");
      throw e;
    }
  } else {
    const result = await guards().updateOne({ _id: localeKey, epoch }, { $set: update }, { session });
    if (result.matchedCount !== 1) conflict("WEB_UI catalog ownership changed. Check again.");
  }
}

/**
 * Hold a durable claim around one activation tick, not its parent job lifetime.
 * Between ticks, incomplete checkpoint evidence keeps maintenance blocked.
 * An interrupted claim has no automatic expiry or resend path.
 */
export async function runWithWebUiActivationCatalogOwner<T>(
  input: { locale: string; jobId: string; generation: number },
  work: () => Promise<T>,
): Promise<T> {
  const mode = getWebUiCatalogWriteMode();
  if (mode === "legacy") return work();
  if (mode === "frozen") conflict("WEB_UI catalog writes are paused.");
  const localeKey = keyFor(input.locale);
  const claim = { jobId: input.jobId, generation: input.generation, nonce: randomUUID() };
  await runMongoTransaction(async session => {
    const guard = await guards().findOne({ _id: localeKey }, { session });
    guardEpoch(guard);
    if (guard?.owner) conflict("A WEB_UI activation already owns this catalog.");
    await advanceGuard(localeKey, guard, claim, session);
    const latest = await jobs().findOne({ localeKey }, { session, sort: { generation: -1, updatedAt: -1 } });
    // Failed checkpoints can be examined/reopened by their owner without
    // granting pack-write authority until the parent is running again.
    if (!latest || latest.jobId !== input.jobId || latest.generation !== input.generation ||
        !["queued", "running", "failed"].includes(latest.status)) {
      conflict("WEB_UI activation ownership is no longer current.");
    }
    return true;
  }, durableTransaction);
  try {
    return await ownership.run({ localeKey, ...claim }, work);
  } finally {
    await runMongoTransaction(async session => {
      const guard = await guards().findOne({ _id: localeKey }, { session });
      if (guard?.owner?.nonce !== claim.nonce) conflict("WEB_UI activation ownership changed during execution.");
      await advanceGuard(localeKey, guard, null, session);
      return true;
    }, durableTransaction);
  }
}

/** Catalog CAS and ownership both write in the same transaction. No memory fallback in guarded mode. */
export async function withWebUiCatalogWriteAuthority<T>(
  locale: string,
  work: (session?: ClientSession) => Promise<T>,
  options?: { readonly statusOnly?: true },
): Promise<T> {
  const mode = getWebUiCatalogWriteMode();
  if (mode === "legacy") return work();
  if (mode === "frozen") conflict("WEB_UI catalog writes are paused.");
  const localeKey = keyFor(locale);
  const owner = ownership.getStore();
  const expected = publicationEpoch.getStore();
  return runMongoTransaction(async session => {
    const guard = await guards().findOne({ _id: localeKey }, { session });
    const epoch = guardEpoch(guard);
    if (owner ? owner.localeKey !== localeKey || guard?.owner?.nonce !== owner.nonce : guard?.owner != null) {
      conflict("A WEB_UI activation owns this catalog or its claim is no longer current.");
    }
    if (expected !== undefined && expected !== epoch) conflict("WEB_UI catalog ownership changed. Check synchronization status again.");
    if (options?.statusOnly && guard && !owner) {
      // Touch the same document for serialization without invalidating unrelated
      // WEB_UI publication receipts at this epoch.
      const touched = await guards().updateOne(
        { _id: localeKey, epoch, owner: null },
        { $inc: { statusFenceRevision: 1 } },
        { session },
      );
      if (touched.matchedCount !== 1) conflict("WEB_UI catalog ownership changed. Check again.");
    } else {
      await advanceGuard(localeKey, guard, guard?.owner ?? null, session);
    }
    if (owner) {
      const latest = await jobs().findOne({ localeKey }, { session, sort: { generation: -1, updatedAt: -1 } });
      if (latest?.jobId !== owner.jobId || latest.generation !== owner.generation ||
          !["queued", "running"].includes(latest.status)) conflict("WEB_UI activation ownership is no longer current.");
    } else if (!(await observeLegacyUiOwnership(locale, session))) {
      conflict("WEB_UI activation ownership is unresolved. Check synchronization status again.");
    }
    return work(session);
  }, durableTransaction);
}

/**
 * Serialize generation creation against a status-only completion and against
 * UI ownership. A new generation can be needed before a catalog exists, so it
 * does not require the catalog to be ready and cannot write it.
 */
export async function withWebUiActivationGenerationFence<T>(
  locale: string,
  work: (session?: ClientSession) => Promise<T>,
): Promise<T> {
  const mode = getWebUiCatalogWriteMode();
  if (mode === "legacy") return work();
  if (mode !== "guarded") conflict("WEB_UI activation is paused.");
  const localeKey = keyFor(locale);
  return runMongoTransaction(async session => {
    const guard = await guards().findOne({ _id: localeKey }, { session });
    if (guard?.owner) conflict("A WEB_UI activation already owns this catalog.");
    await advanceGuard(localeKey, guard, null, session);
    return work(session);
  }, durableTransaction);
}
