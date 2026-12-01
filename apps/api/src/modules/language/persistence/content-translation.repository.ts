import type { ClientSession } from "mongodb";
import type { ContentTranslationSourceKind, LanguageCode, TranslatedContentRecord } from "@hu/types";

import { MONGO_COLLECTIONS } from "../../../infrastructure/mongodb/mongo-collections.js";
import { isMongoConfigured } from "../../../infrastructure/mongodb/mongo-config.js";
import { getMongoCollection } from "../../../infrastructure/mongodb/mongo-database.js";
import { logger } from "../../../shared/observability/logger.js";
import {
  deleteBlogPostTranslationsMemory,
  findContentTranslationMemory,
  listContentTranslationsForSourceMemory,
  markStaleTranslationsForSourceMemory,
  reassignContentTranslationSourceVersionMemory,
  upsertContentTranslationMemory,
} from "./content-translation.memory.store.js";
import {
  findContentTranslationMongo,
  listContentTranslationsForSourceMongo,
  markStaleTranslationsForSourceMongo,
  reassignContentTranslationSourceVersionMongo,
  upsertContentTranslationMongo,
} from "./content-translation.mongo.repository.js";

function shouldUseMongoContentTranslations(): boolean {
  if (process.env.CONTENT_TRANSLATION_PERSISTENCE?.trim().toLowerCase() === "memory") {
    return false;
  }
  return isMongoConfigured();
}

const reassignmentTails = new Map<string, Promise<void>>();

function reassignmentKey(sourceKind: string, sourceRecordId: string): string {
  return `${sourceKind}::${sourceRecordId}`;
}

/**
 * Mongo version moves from a synchronous domain update join this chain.
 * A later move, read, or retry for the same source waits for the earlier write.
 */
export function enqueueSerializedContentTranslationWork<T>(
  sourceKind: string,
  sourceRecordId: string,
  work: () => Promise<T>,
): Promise<T> {
  const key = reassignmentKey(sourceKind, sourceRecordId);
  const previous = reassignmentTails.get(key) ?? Promise.resolve();
  const run = previous.then(work, work);
  reassignmentTails.set(
    key,
    run.then(
      () => undefined,
      () => undefined,
    ),
  );
  return run;
}

export async function settleSerializedContentTranslationWork(
  sourceKind: string,
  sourceRecordId: string,
): Promise<void> {
  await (reassignmentTails.get(reassignmentKey(sourceKind, sourceRecordId)) ?? Promise.resolve());
}

export function resetSerializedContentTranslationWorkForTests(): void {
  reassignmentTails.clear();
}

export async function upsertContentTranslation(
  record: TranslatedContentRecord,
): Promise<TranslatedContentRecord> {
  await settleSerializedContentTranslationWork(record.sourceKind, record.sourceRecordId);
  if (shouldUseMongoContentTranslations()) {
    return upsertContentTranslationMongo(record);
  }
  return upsertContentTranslationMemory(record);
}

export async function findContentTranslation(input: {
  sourceKind: ContentTranslationSourceKind;
  sourceRecordId: string;
  sourceVersion: string;
  targetLanguage: LanguageCode;
}): Promise<TranslatedContentRecord | null> {
  await settleSerializedContentTranslationWork(input.sourceKind, input.sourceRecordId);
  if (shouldUseMongoContentTranslations()) {
    return findContentTranslationMongo(input);
  }
  return findContentTranslationMemory(input);
}

export async function listContentTranslationsForSource(input: {
  sourceKind: ContentTranslationSourceKind;
  sourceRecordId: string;
}): Promise<TranslatedContentRecord[]> {
  await settleSerializedContentTranslationWork(input.sourceKind, input.sourceRecordId);
  if (shouldUseMongoContentTranslations()) {
    return listContentTranslationsForSourceMongo(input);
  }
  return listContentTranslationsForSourceMemory(input);
}

/** Deletes blog_post translations for the given posts. Other source kinds stay. */
export async function deleteBlogPostContentTranslations(
  postIds: readonly string[],
  options?: { session?: ClientSession },
): Promise<number> {
  if (postIds.length === 0) {
    return 0;
  }
  if (options?.session || shouldUseMongoContentTranslations()) {
    const result = await getMongoCollection(MONGO_COLLECTIONS.contentTranslations).deleteMany(
      { sourceKind: "blog_post", sourceRecordId: { $in: [...postIds] } },
      options?.session ? { session: options.session } : {},
    );
    return result.deletedCount;
  }
  return deleteBlogPostTranslationsMemory(postIds);
}

/**
 * Move Blog rows that match the previous live version onto the next live
 * version. Translated text and approval kind stay as stored. Rows at any
 * other version are left untouched.
 */
export async function reassignContentTranslationSourceVersion(input: {
  readonly sourceKind: ContentTranslationSourceKind;
  readonly sourceRecordId: string;
  readonly fromSourceVersion: string;
  readonly toSourceVersion: string;
}): Promise<number> {
  return enqueueSerializedContentTranslationWork(
    input.sourceKind,
    input.sourceRecordId,
    async () => {
      if (shouldUseMongoContentTranslations()) {
        return reassignContentTranslationSourceVersionMongo(input);
      }
      return reassignContentTranslationSourceVersionMemory(input);
    },
  );
}

/**
 * Same move as {@link reassignContentTranslationSourceVersion}. Memory runs
 * before the caller continues. Mongo starts the write and does not block a
 * synchronous domain update.
 */
export function reassignContentTranslationSourceVersionNow(input: {
  readonly sourceKind: ContentTranslationSourceKind;
  readonly sourceRecordId: string;
  readonly fromSourceVersion: string;
  readonly toSourceVersion: string;
}): number {
  if (shouldUseMongoContentTranslations()) {
    void enqueueSerializedContentTranslationWork(
      input.sourceKind,
      input.sourceRecordId,
      () => reassignContentTranslationSourceVersionMongo(input),
    ).catch((error: unknown) => {
      logger.warn("content_translation.version_reassignment_failed", {
        component: "content-translation-repository",
        sourceKind: input.sourceKind,
        sourceRecordId: input.sourceRecordId,
        error: error instanceof Error ? error.message : "version reassignment failed",
      });
    });
    return 0;
  }
  return reassignContentTranslationSourceVersionMemory(input);
}

export async function reassignBlogTranslationSourceVersion(input: {
  readonly postId: string;
  readonly fromSourceVersion: string;
  readonly toSourceVersion: string;
}): Promise<number> {
  return reassignContentTranslationSourceVersion({
    sourceKind: "blog_post",
    sourceRecordId: input.postId,
    fromSourceVersion: input.fromSourceVersion,
    toSourceVersion: input.toSourceVersion,
  });
}

export async function markStaleTranslationsForSource(input: {
  sourceKind: ContentTranslationSourceKind;
  sourceRecordId: string;
  liveSourceVersion: string;
}): Promise<void> {
  if (shouldUseMongoContentTranslations()) {
    await markStaleTranslationsForSourceMongo(input);
    return;
  }
  markStaleTranslationsForSourceMemory(input);
}
