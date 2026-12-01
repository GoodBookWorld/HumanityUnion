import type { ContentTranslationSourceKind, LanguageCode, TranslatedContentRecord } from "@hu/types";

const records = new Map<string, TranslatedContentRecord>();

function identityKey(input: {
  sourceKind: ContentTranslationSourceKind;
  sourceRecordId: string;
  sourceVersion: string;
  targetLanguage: LanguageCode;
}): string {
  return [
    input.sourceKind,
    input.sourceRecordId,
    input.sourceVersion,
    input.targetLanguage.toLowerCase(),
  ].join("::");
}

export function resetContentTranslationMemoryStoreForTests(): void {
  records.clear();
}

export function snapshotContentTranslationMemory(): TranslatedContentRecord[] {
  return [...records.values()].map((record) => structuredClone(record));
}

export function restoreContentTranslationMemory(stored: readonly TranslatedContentRecord[]): void {
  records.clear();
  for (const record of stored) {
    records.set(identityKey(record), structuredClone(record));
  }
}

export function upsertContentTranslationMemory(
  record: TranslatedContentRecord,
): TranslatedContentRecord {
  const key = identityKey(record);
  records.set(key, record);
  return record;
}

export function findContentTranslationMemory(input: {
  sourceKind: ContentTranslationSourceKind;
  sourceRecordId: string;
  sourceVersion: string;
  targetLanguage: LanguageCode;
}): TranslatedContentRecord | null {
  return records.get(identityKey(input)) ?? null;
}

export function listContentTranslationsForSourceMemory(input: {
  sourceKind: ContentTranslationSourceKind;
  sourceRecordId: string;
}): TranslatedContentRecord[] {
  return [...records.values()].filter(
    (record) =>
      record.sourceKind === input.sourceKind && record.sourceRecordId === input.sourceRecordId,
  );
}

export function deleteBlogPostTranslationsMemory(postIds: readonly string[]): number {
  if (postIds.length === 0) {
    return 0;
  }
  const ids = new Set(postIds);
  let removed = 0;
  for (const [key, record] of records) {
    if (record.sourceKind === "blog_post" && ids.has(record.sourceRecordId)) {
      records.delete(key);
      removed += 1;
    }
  }
  return removed;
}

export function reassignContentTranslationSourceVersionMemory(input: {
  readonly sourceKind: ContentTranslationSourceKind;
  readonly sourceRecordId: string;
  readonly fromSourceVersion: string;
  readonly toSourceVersion: string;
}): number {
  if (!input.sourceRecordId || input.fromSourceVersion === input.toSourceVersion) {
    return 0;
  }
  const moving = [...records.values()].filter(
    (record) =>
      record.sourceKind === input.sourceKind &&
      record.sourceRecordId === input.sourceRecordId &&
      record.sourceVersion === input.fromSourceVersion,
  );
  let reassigned = 0;
  for (const record of moving) {
    const destination = findContentTranslationMemory({
      sourceKind: input.sourceKind,
      sourceRecordId: input.sourceRecordId,
      sourceVersion: input.toSourceVersion,
      targetLanguage: record.targetLanguage,
    });
    if (destination) {
      continue;
    }
    records.delete(identityKey(record));
    records.set(
      identityKey({ ...record, sourceVersion: input.toSourceVersion }),
      { ...record, sourceVersion: input.toSourceVersion },
    );
    reassigned += 1;
  }
  return reassigned;
}

export function reassignBlogTranslationSourceVersionMemory(input: {
  readonly postId: string;
  readonly fromSourceVersion: string;
  readonly toSourceVersion: string;
}): number {
  return reassignContentTranslationSourceVersionMemory({
    sourceKind: "blog_post",
    sourceRecordId: input.postId,
    fromSourceVersion: input.fromSourceVersion,
    toSourceVersion: input.toSourceVersion,
  });
}

export function markStaleTranslationsForSourceMemory(input: {
  sourceKind: ContentTranslationSourceKind;
  sourceRecordId: string;
  liveSourceVersion: string;
}): void {
  for (const [key, record] of records.entries()) {
    if (
      record.sourceKind === input.sourceKind &&
      record.sourceRecordId === input.sourceRecordId &&
      record.sourceVersion !== input.liveSourceVersion &&
      !record.stale
    ) {
      records.set(key, {
        ...record,
        stale: true,
        freshness: "stale",
        updatedAt: new Date().toISOString(),
      });
    }
  }
}
