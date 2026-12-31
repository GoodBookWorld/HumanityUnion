import type {
  LocalizationBulkReview,
  LocalizationBulkReviewLanguage,
  LocalizationRuntimeDiscovery,
  LocalizationTranslationReviewBatch,
} from "@hu/types";

import { translationReviewDigest } from "./plan-translation-review.js";

function emptyLanguage(locale: string): LocalizationBulkReviewLanguage {
  return {
    locale,
    eligibleInsert: 0,
    eligibleReplace: 0,
    eligibleConfirm: 0,
    languageNeutral: 0,
    needsPreparation: 0,
    blocked: 0,
    validationFailures: 0,
    conflicts: 0,
  };
}

function add(
  left: LocalizationBulkReviewLanguage,
  right: LocalizationBulkReviewLanguage,
): LocalizationBulkReviewLanguage {
  return {
    locale: "all",
    eligibleInsert: left.eligibleInsert + right.eligibleInsert,
    eligibleReplace: left.eligibleReplace + right.eligibleReplace,
    eligibleConfirm: left.eligibleConfirm + right.eligibleConfirm,
    languageNeutral: left.languageNeutral + right.languageNeutral,
    needsPreparation: left.needsPreparation + right.needsPreparation,
    blocked: left.blocked + right.blocked,
    validationFailures: left.validationFailures + right.validationFailures,
    conflicts: left.conflicts + right.conflicts,
  };
}

export function isBulkApprovableReviewBatch(batch: LocalizationTranslationReviewBatch): boolean {
  return batch.state === "review" &&
    Boolean(batch.reviewToken) &&
    batch.entries.some(({ state }) => state === "review") &&
    batch.entries.every(
      ({ state, validation }) =>
        (state === "review" || state === "completed") && validation === "passed",
    );
}

export function isLanguageNeutralReviewBatch(batch: LocalizationTranslationReviewBatch): boolean {
  return batch.entries.length > 0 && batch.entries.every(({ languageNeutral }) => languageNeutral === true);
}

export function summarizeLocalizationBulkReview(input: {
  readonly batches: readonly LocalizationTranslationReviewBatch[];
  readonly discovery?: LocalizationRuntimeDiscovery;
}): LocalizationBulkReview {
  const byLocale = new Map<string, LocalizationBulkReviewLanguage>();
  const language = (locale: string) => {
    const current = byLocale.get(locale) ?? emptyLanguage(locale);
    byLocale.set(locale, current);
    return current;
  };
  for (const row of input.discovery?.languages ?? []) {
    const current = language(row.locale);
    byLocale.set(row.locale, {
      ...current,
      needsPreparation: row.counts.needsPreparation,
      blocked: current.blocked + row.counts.blocked,
    });
  }
  const ordinary: LocalizationTranslationReviewBatch[] = [];
  const neutral: LocalizationTranslationReviewBatch[] = [];
  for (const batch of input.batches) {
    const locale = batch.entries[0]?.locale;
    if (!locale) continue;
    const current = language(locale);
    const reviewable = isBulkApprovableReviewBatch(batch);
    const languageNeutral = isLanguageNeutralReviewBatch(batch);
    let eligibleInsert = current.eligibleInsert;
    let eligibleReplace = current.eligibleReplace;
    let eligibleConfirm = current.eligibleConfirm;
    let languageNeutralCount = current.languageNeutral;
    let validationFailures = current.validationFailures;
    let conflicts = current.conflicts;
    for (const entry of batch.entries) {
      if (entry.validation === "failed") validationFailures += 1;
      if (entry.state === "blocked" &&
        (entry.reason?.includes("changed") || entry.reason?.includes("already applied"))) {
        conflicts += 1;
      }
      if (!reviewable || entry.state !== "review") continue;
      if (languageNeutral) languageNeutralCount += 1;
      else if (entry.operation === "insert") eligibleInsert += 1;
      else if (entry.operation === "replace") eligibleReplace += 1;
      else eligibleConfirm += 1;
    }
    byLocale.set(locale, {
      ...current,
      eligibleInsert,
      eligibleReplace,
      eligibleConfirm,
      languageNeutral: languageNeutralCount,
      validationFailures,
      conflicts,
    });
    if (!reviewable) continue;
    (languageNeutral ? neutral : ordinary).push(batch);
  }
  const languages = [...byLocale.values()].sort((left, right) => left.locale.localeCompare(right.locale));
  const totals = languages.reduce(add, emptyLanguage("all"));
  const tokenSource = [...ordinary, ...neutral]
    .map((batch) => [batch.id, batch.evidenceDigest, batch.reviewToken] as const)
    .sort((left, right) => left[0] < right[0] ? -1 : left[0] > right[0] ? 1 : 0);
  return {
    reviewToken: tokenSource.length > 0
      ? translationReviewDigest(["web-ui-bulk-review-v1", tokenSource])
      : null,
    languageNeutralConfirmationRequired: neutral.length > 0,
    languages,
    totals,
    translationProviderCalls: 0,
  };
}
