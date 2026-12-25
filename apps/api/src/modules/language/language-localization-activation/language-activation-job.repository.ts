/**
 * Language Activation Job repository — Mongo + memory.
 */

import { randomUUID } from "node:crypto";
import type { LanguageActivationJobRecord } from "@hu/types";
import { normalizeLanguageRegistryLocaleKey } from "@hu/types";
import type { ClientSession } from "mongodb";

import { MONGO_COLLECTIONS } from "../../../infrastructure/mongodb/mongo-collections.js";
import { isMongoConfigured } from "../../../infrastructure/mongodb/mongo-config.js";
import { connectMongoClient } from "../../../infrastructure/mongodb/mongo-connection.js";
import { getMongoCollection } from "../../../infrastructure/mongodb/mongo-database.js";
import { LanguageActivationJobPersistenceError } from "./language-activation-job.errors.js";
import {
  getActiveLanguageActivationJobByLocaleMemory,
  getLanguageActivationJobByIdMemory,
  getLatestLanguageActivationJobByLocaleMemory,
  listLanguageActivationJobMemory,
  resetLanguageActivationJobMemoryForTests,
  upsertLanguageActivationJobMemory,
} from "./language-activation-job.memory.store.js";
import {
  fromLanguageActivationJobMongoDocument,
  toLanguageActivationJobMongoDocument,
  type LanguageActivationJobMongoDocument,
} from "./language-activation-job.mongo-document.js";

let forceMemoryForTests = false;

export function setLanguageActivationJobForceMemoryForTests(enabled: boolean): void {
  forceMemoryForTests = enabled;
}

export function resetLanguageActivationJobStoreForTests(): void {
  resetLanguageActivationJobMemoryForTests();
}

function shouldUseMemoryAdapter(): boolean {
  return forceMemoryForTests || !isMongoConfigured();
}

async function ensureMongoReady(): Promise<void> {
  if (!isMongoConfigured()) {
    throw new LanguageActivationJobPersistenceError("MongoDB is not configured.");
  }
  await connectMongoClient();
}

function collection() {
  return getMongoCollection<LanguageActivationJobMongoDocument>(
    MONGO_COLLECTIONS.languageActivationJobs,
  );
}

export async function listLanguageActivationJobs(): Promise<
  readonly LanguageActivationJobRecord[]
> {
  if (shouldUseMemoryAdapter()) {
    return [...listLanguageActivationJobMemory()].sort((a, b) =>
      b.updatedAt.localeCompare(a.updatedAt),
    );
  }
  await ensureMongoReady();
  const docs = await collection().find({}).toArray();
  return docs
    .map((doc) => fromLanguageActivationJobMongoDocument(doc))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export async function getLanguageActivationJobById(
  jobId: string,
): Promise<LanguageActivationJobRecord | null> {
  if (!jobId.trim()) {
    return null;
  }
  if (shouldUseMemoryAdapter()) {
    return getLanguageActivationJobByIdMemory(jobId);
  }
  await ensureMongoReady();
  const doc = await collection().findOne({ jobId });
  return doc ? fromLanguageActivationJobMongoDocument(doc) : null;
}

export async function getLatestLanguageActivationJobByLocale(
  locale: string,
  session?: ClientSession,
): Promise<LanguageActivationJobRecord | null> {
  const localeKey = normalizeLanguageRegistryLocaleKey(locale);
  if (!localeKey) {
    return null;
  }
  if (shouldUseMemoryAdapter()) {
    return getLatestLanguageActivationJobByLocaleMemory(localeKey);
  }
  await ensureMongoReady();
  const docs = await collection()
    .find({ localeKey }, { session })
    .sort({ generation: -1, updatedAt: -1 })
    .limit(1)
    .toArray();
  const doc = docs[0];
  return doc ? fromLanguageActivationJobMongoDocument(doc) : null;
}

export async function getActiveLanguageActivationJobByLocale(
  locale: string,
): Promise<LanguageActivationJobRecord | null> {
  const localeKey = normalizeLanguageRegistryLocaleKey(locale);
  if (!localeKey) {
    return null;
  }
  if (shouldUseMemoryAdapter()) {
    return getActiveLanguageActivationJobByLocaleMemory(localeKey);
  }
  await ensureMongoReady();
  const docs = await collection()
    .find({
      localeKey,
      status: { $in: ["queued", "running", "waiting_for_data"] },
    })
    .sort({ generation: -1 })
    .limit(1)
    .toArray();
  const doc = docs[0];
  return doc ? fromLanguageActivationJobMongoDocument(doc) : null;
}

export async function saveLanguageActivationJob(
  record: LanguageActivationJobRecord,
  session?: ClientSession,
): Promise<LanguageActivationJobRecord> {
  if (shouldUseMemoryAdapter()) {
    return upsertLanguageActivationJobMemory(record);
  }
  await ensureMongoReady();
  const doc = toLanguageActivationJobMongoDocument(record);
  const saved = await collection().findOneAndUpdate(
    { jobId: record.jobId },
    [{ $replaceWith: {
      $cond: [
        { $eq: [{ $type: "$statusReconciliation" }, "missing"] },
        { $mergeObjects: ["$$ROOT", { $literal: doc }, {
          recordRevision: { $add: [{ $ifNull: ["$recordRevision", 0] }, 1] },
        }] },
        // A late legacy-style status refresh or resume must not reopen an
        // explicitly reconciled generation or overwrite its evidence.
        "$$ROOT",
      ],
    } }],
    { upsert: true, returnDocument: "after", session },
  );
  return saved?.statusReconciliation ? fromLanguageActivationJobMongoDocument(saved) : record;
}

export async function readActivationReconciliationTarget(locale: string, session?: ClientSession) {
  if (shouldUseMemoryAdapter()) return null;
  await ensureMongoReady();
  const localeKey = normalizeLanguageRegistryLocaleKey(locale);
  const doc = await collection().findOne({ localeKey }, {
    session, sort: { generation: -1, updatedAt: -1 }, maxTimeMS: 3000,
  });
  if (!doc) return null;
  const competingGeneration = await collection().findOne({
    localeKey,
    jobId: { $ne: doc.jobId },
    status: { $in: ["queued", "running", "waiting_for_data"] },
  }, { session, projection: { _id: 1 }, maxTimeMS: 3000 });
  return {
    job: fromLanguageActivationJobMongoDocument(doc),
    revision: doc.recordRevision ?? 0,
    active: (doc.executionClaims !== undefined &&
      (!Array.isArray(doc.executionClaims) || doc.executionClaims.length !== 0)) ||
      competingGeneration != null,
  };
}

/** Covers the full generation tick, including content-only scheduling. This
 * does not claim WEB_UI and never changes catalog-write availability. */
export async function claimLanguageActivationExecution(
  job: LanguageActivationJobRecord,
  options?: { readonly includeFailed?: true },
): Promise<string | null> {
  if (shouldUseMemoryAdapter()) return null;
  await ensureMongoReady();
  const claim = randomUUID();
  const result = await collection().updateOne({
    jobId: job.jobId,
    generation: job.generation,
    status: { $in: options?.includeFailed
      ? ["queued", "running", "waiting_for_data", "failed"]
      : ["queued", "running", "waiting_for_data"] },
    statusReconciliation: { $exists: false },
  }, { $addToSet: { executionClaims: claim }, $inc: { recordRevision: 1 } }, { writeConcern: { w: "majority" } });
  return result.matchedCount === 1 ? claim : null;
}

export async function releaseLanguageActivationExecution(jobId: string, claim: string): Promise<void> {
  await collection().updateOne(
    { jobId, executionClaims: claim },
    [{ $set: {
      executionClaims: { $filter: {
        input: "$executionClaims", as: "claim", cond: { $ne: ["$$claim", claim] },
      } },
      recordRevision: { $add: [{ $ifNull: ["$recordRevision", 0] }, 1] },
    } }],
    { writeConcern: { w: "majority" } },
  );
}

export async function completeActivationStatusOnly(input: {
  readonly session: ClientSession;
  readonly job: LanguageActivationJobRecord;
  readonly revision: number;
  readonly actorParticipantId: string;
  readonly checkedAt: string;
  readonly completedAt: string;
  readonly evidenceBasis: string;
}): Promise<boolean> {
  const { job, revision } = input;
  if (!["running", "waiting_for_data", "failed"].includes(job.status)) return false;
  const result = await collection().updateOne({
    jobId: job.jobId,
    localeKey: normalizeLanguageRegistryLocaleKey(job.locale),
    languageId: job.languageId,
    generation: job.generation,
    updatedAt: job.updatedAt,
    status: job.status,
    statusReconciliation: { $exists: false },
    $and: [
      { $or: [{ executionClaims: { $exists: false } }, { executionClaims: { $size: 0 } }] },
      revision === 0
        ? { $or: [{ recordRevision: { $exists: false } }, { recordRevision: 0 }] }
        : { recordRevision: revision },
    ],
  }, {
    $set: {
      status: "completed",
      updatedAt: input.completedAt,
      completedAt: input.completedAt,
      statusReconciliation: {
        actorParticipantId: input.actorParticipantId,
        checkedAt: input.checkedAt,
        previousStatus: job.status,
        previousUpdatedAt: job.updatedAt,
        evidenceBasis: input.evidenceBasis,
      },
    },
    $inc: { recordRevision: 1 },
  }, { session: input.session });
  return result.matchedCount === 1;
}
