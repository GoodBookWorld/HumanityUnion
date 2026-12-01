/**
 * Initiative source versions include updatedAt. A save that leaves the title
 * and description unchanged keeps translations that matched the previous
 * live version. A real title or description change does not move any row.
 */

import type { ContentTranslationSourceKind } from "@hu/types";

import { buildContentTranslationSourceVersion } from "./content-translation-version.js";
import {
  reassignContentTranslationSourceVersion,
  reassignContentTranslationSourceVersionNow,
} from "./persistence/content-translation.repository.js";

export function preserveTranslationForUnchangedFields(input: {
  readonly sourceKind: ContentTranslationSourceKind;
  readonly sourceRecordId: string;
  readonly beforeFields: Readonly<Record<string, string>> | null;
  readonly afterFields: Readonly<Record<string, string>> | null;
  readonly beforeVersionStamp: string | null;
  readonly afterVersionStamp: string | null;
  readonly publishedVersion?: string | number;
}): number {
  if (!input.beforeFields || !input.afterFields || !input.beforeVersionStamp || !input.afterVersionStamp) {
    return 0;
  }
  if (JSON.stringify(input.beforeFields) !== JSON.stringify(input.afterFields)) {
    return 0;
  }
  const fromSourceVersion = buildContentTranslationSourceVersion({
    fields: input.beforeFields,
    versionStamp: input.beforeVersionStamp,
    publishedVersion: input.publishedVersion,
  });
  const toSourceVersion = buildContentTranslationSourceVersion({
    fields: input.afterFields,
    versionStamp: input.afterVersionStamp,
    publishedVersion: input.publishedVersion,
  });
  if (fromSourceVersion === toSourceVersion) {
    return 0;
  }
  return reassignContentTranslationSourceVersionNow({
    sourceKind: input.sourceKind,
    sourceRecordId: input.sourceRecordId,
    fromSourceVersion,
    toSourceVersion,
  });
}

export async function preserveLoadedTranslationWhenProseMatches(input: {
  readonly sourceKind: ContentTranslationSourceKind;
  readonly sourceRecordId: string;
  readonly before: {
    readonly fields: Readonly<Record<string, string>>;
    readonly sourceVersion: string;
  } | null;
  readonly after: {
    readonly fields: Readonly<Record<string, string>>;
    readonly sourceVersion: string;
  } | null;
}): Promise<number> {
  if (!input.before || !input.after) {
    return 0;
  }
  if (JSON.stringify(input.before.fields) !== JSON.stringify(input.after.fields)) {
    return 0;
  }
  if (input.before.sourceVersion === input.after.sourceVersion) {
    return 0;
  }
  return reassignContentTranslationSourceVersion({
    sourceKind: input.sourceKind,
    sourceRecordId: input.sourceRecordId,
    fromSourceVersion: input.before.sourceVersion,
    toSourceVersion: input.after.sourceVersion,
  });
}
