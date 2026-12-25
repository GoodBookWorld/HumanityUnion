import type { ContentTranslationSourceKind, LanguageCode, TranslatedContentRecord } from "@hu/types";

import type { ClientSession } from "mongodb";
import { MONGO_COLLECTIONS } from "../../../infrastructure/mongodb/mongo-collections.js";
import { isMongoConfigured } from "../../../infrastructure/mongodb/mongo-config.js";
import { connectMongoClient } from "../../../infrastructure/mongodb/mongo-connection.js";
import { getMongoCollection } from "../../../infrastructure/mongodb/mongo-database.js";

interface ContentTranslationDocument extends TranslatedContentRecord {
  _id?: string;
}

async function ensureMongoReady(): Promise<void> {
  if (!isMongoConfigured()) {
    throw new Error("MongoDB is not configured for content translations.");
  }
  await connectMongoClient();
}

export async function upsertContentTranslationMongo(
  record: TranslatedContentRecord,
): Promise<TranslatedContentRecord> {
  await ensureMongoReady();
  const collection = getMongoCollection<ContentTranslationDocument>(
    MONGO_COLLECTIONS.contentTranslations,
  );

  await collection.updateOne(
    {
      sourceKind: record.sourceKind,
      sourceRecordId: record.sourceRecordId,
      sourceVersion: record.sourceVersion,
      targetLanguage: record.targetLanguage,
    },
    { $set: { ...record } },
    { upsert: true },
  );

  return record;
}

/**
 * Replace a stale or invalid machine row only when the observed identity is unchanged.
 * Human and author-approved rows never match this filter.
 */
export async function replaceScopedMachineContentTranslationMongo(
  record: TranslatedContentRecord,
  expected: {
    translationId: string;
    updatedAt: string;
    localizationInputVersion?: string | null;
  },
): Promise<boolean> {
  await ensureMongoReady();
  const result = await getMongoCollection<ContentTranslationDocument>(MONGO_COLLECTIONS.contentTranslations).updateOne(
    {
      sourceKind: record.sourceKind,
      sourceRecordId: record.sourceRecordId,
      sourceVersion: record.sourceVersion,
      targetLanguage: record.targetLanguage,
      translationId: expected.translationId,
      updatedAt: expected.updatedAt,
      translationKind: "machine",
      ...(typeof expected.localizationInputVersion === "string"
        ? { localizationInputVersion: expected.localizationInputVersion }
        : {}),
    },
    { $set: { ...record } },
  );
  return result.matchedCount === 1 && result.modifiedCount === 1;
}

/** A scoped missing-row recovery must not replace a concurrent publication. */
export async function insertContentTranslationMongoIfAbsent(record: TranslatedContentRecord): Promise<boolean> {
  await ensureMongoReady();
  const result = await getMongoCollection<ContentTranslationDocument>(MONGO_COLLECTIONS.contentTranslations).updateOne(
    {
      sourceKind: record.sourceKind,
      sourceRecordId: record.sourceRecordId,
      sourceVersion: record.sourceVersion,
      targetLanguage: record.targetLanguage,
    },
    { $setOnInsert: { ...record } },
    { upsert: true },
  );
  return result.upsertedCount === 1;
}

export async function findContentTranslationMongo(input: {
  sourceKind: ContentTranslationSourceKind;
  sourceRecordId: string;
  sourceVersion: string;
  targetLanguage: LanguageCode;
}, session?: ClientSession): Promise<TranslatedContentRecord | null> {
  await ensureMongoReady();
  const collection = getMongoCollection<ContentTranslationDocument>(
    MONGO_COLLECTIONS.contentTranslations,
  );
  const doc = await collection.findOne({
    sourceKind: input.sourceKind,
    sourceRecordId: input.sourceRecordId,
    sourceVersion: input.sourceVersion,
    targetLanguage: input.targetLanguage,
  }, session ? { session, maxTimeMS: 1500 } : undefined);
  if (!doc) {
    return null;
  }
  const { _id: _ignored, ...record } = doc;
  return record;
}

export async function listContentTranslationsForSourceMongo(input: {
  sourceKind: ContentTranslationSourceKind;
  sourceRecordId: string;
}): Promise<TranslatedContentRecord[]> {
  await ensureMongoReady();
  const collection = getMongoCollection<ContentTranslationDocument>(
    MONGO_COLLECTIONS.contentTranslations,
  );
  const docs = await collection
    .find({
      sourceKind: input.sourceKind,
      sourceRecordId: input.sourceRecordId,
    })
    .toArray();
  return docs.map(({ _id: _ignored, ...record }) => record);
}

export async function reassignContentTranslationSourceVersionMongo(input: {
  readonly sourceKind: ContentTranslationSourceKind;
  readonly sourceRecordId: string;
  readonly fromSourceVersion: string;
  readonly toSourceVersion: string;
}): Promise<number> {
  if (!input.sourceRecordId || input.fromSourceVersion === input.toSourceVersion) {
    return 0;
  }
  await ensureMongoReady();
  const collection = getMongoCollection<ContentTranslationDocument>(
    MONGO_COLLECTIONS.contentTranslations,
  );
  const rows = await collection
    .find({
      sourceKind: input.sourceKind,
      sourceRecordId: input.sourceRecordId,
      sourceVersion: input.fromSourceVersion,
    })
    .toArray();
  let reassigned = 0;
  for (const row of rows) {
    const destination = await collection.findOne({
      sourceKind: input.sourceKind,
      sourceRecordId: input.sourceRecordId,
      sourceVersion: input.toSourceVersion,
      targetLanguage: row.targetLanguage,
    });
    if (destination) {
      continue;
    }
    const result = await collection.updateOne(
      {
        sourceKind: input.sourceKind,
        sourceRecordId: input.sourceRecordId,
        sourceVersion: input.fromSourceVersion,
        targetLanguage: row.targetLanguage,
      },
      { $set: { sourceVersion: input.toSourceVersion } },
    );
    reassigned += result.modifiedCount;
  }
  return reassigned;
}

export async function reassignBlogTranslationSourceVersionMongo(input: {
  readonly postId: string;
  readonly fromSourceVersion: string;
  readonly toSourceVersion: string;
}): Promise<number> {
  return reassignContentTranslationSourceVersionMongo({
    sourceKind: "blog_post",
    sourceRecordId: input.postId,
    fromSourceVersion: input.fromSourceVersion,
    toSourceVersion: input.toSourceVersion,
  });
}

export async function markStaleTranslationsForSourceMongo(input: {
  sourceKind: ContentTranslationSourceKind;
  sourceRecordId: string;
  liveSourceVersion: string;
}): Promise<void> {
  await ensureMongoReady();
  const collection = getMongoCollection<ContentTranslationDocument>(
    MONGO_COLLECTIONS.contentTranslations,
  );
  await collection.updateMany(
    {
      sourceKind: input.sourceKind,
      sourceRecordId: input.sourceRecordId,
      sourceVersion: { $ne: input.liveSourceVersion },
      stale: false,
    },
    {
      $set: {
        stale: true,
        freshness: "stale",
        updatedAt: new Date().toISOString(),
      },
    },
  );
}
