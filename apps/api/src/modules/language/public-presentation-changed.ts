/**
 * Pack 08K / RESET 04 — schedule bounded content-translation warm AND PLP build
 * enqueue after public presentation mutations. Fire-and-forget; never awaits Gemini.
 */

import type {
  ContentTranslationSourceKind,
  ContentTranslationWarmReason,
} from "@hu/types";

import { isSupportedContentTranslationSourceKind } from "./content-translation-eligibility.js";
import { scheduleContentTranslationWarmAfterMutation } from "./content-translation-warm-enqueue.js";
import { notifyPlpPublicSourceMutation } from "./published-localized-presentation/universal/public-source-mutation-bridge.js";

const WARM_REASONS = new Set<ContentTranslationWarmReason>([
  "public_mutation",
  "public_update",
  "operator_manual",
  "operator_backfill",
]);

function asWarmReason(reason: string | undefined): ContentTranslationWarmReason | undefined {
  if (reason && WARM_REASONS.has(reason as ContentTranslationWarmReason)) {
    return reason as ContentTranslationWarmReason;
  }
  return undefined;
}

let presentationChangeCountForTests = 0;

export function resetPublicPresentationChangeCountForTests(): void {
  if (process.env.NODE_TEST_ENV !== "true") {
    throw new Error("Presentation change counters are available only when NODE_TEST_ENV=true.");
  }
  presentationChangeCountForTests = 0;
}

export function publicPresentationChangeCountForTests(): number {
  if (process.env.NODE_TEST_ENV !== "true") {
    throw new Error("Presentation change counters are available only when NODE_TEST_ENV=true.");
  }
  return presentationChangeCountForTests;
}

export function notifyPublicPresentationChanged(input: {
  sourceKind: ContentTranslationSourceKind | string;
  sourceRecordId: string;
  reason?: string;
  /** Optional fingerprint when caller already has canonical version (News). */
  canonicalVersion?: string;
}): void {
  if (process.env.NODE_TEST_ENV === "true") {
    presentationChangeCountForTests += 1;
  }
  if (!isSupportedContentTranslationSourceKind(input.sourceKind)) {
    return;
  }
  // Reset 01 — public_news CT warm stays off (PLP carousel owns title/summary).
  // Unchanged fingerprint → no re-warm; PLP CURRENT reuse handles identity.
  if (input.sourceKind !== "public_news") {
    scheduleContentTranslationWarmAfterMutation({
      sourceKind: input.sourceKind,
      sourceRecordId: input.sourceRecordId,
      reason: asWarmReason(input.reason),
    });
  }
  notifyPlpPublicSourceMutation({
    sourceKind: input.sourceKind,
    sourceRecordId: input.sourceRecordId,
    canonicalVersion: input.canonicalVersion,
  });
  // HU-LOC-INT-02 — a public mutation warms this record only.
  // Corpus-wide historical reconciliation is not started here. Terminology
  // updates, language activation, and the operator reconcile command keep
  // their own entry points.
}
