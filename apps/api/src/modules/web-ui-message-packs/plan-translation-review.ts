import { createHash } from "node:crypto";
import {
  normalizeLanguageRegistryLocaleKey,
  type LanguageActivationJobStatus,
  type LocalizationTranslationReviewBatch,
  type LocalizationTranslationReviewEntry,
  type WebUiMessageTree,
  type WebUiMessagePackRecord,
} from "@hu/types";

import { fingerprintWebUiEnglishLeaf } from "./web-ui-draft-builder.js";
import { assistantLocalizationSourceFingerprint } from "./assistant-localization-scope.js";
import {
  catalogParityDiscrepancies,
  missingBranchIsSafe,
  type readCatalogInputs,
} from "./observe-web-ui-synchronization.js";
import { selectedTranslationProtectionError } from "./plan-selected-packaged-web-ui-updates.js";
import {
  loadTranslationReviewEvidence,
  readTranslationReviewApprovals,
  type TranslationReviewApproval,
  type TranslationReviewEvidenceBatch,
} from "./translation-review-evidence.js";
import { readWebUiMessagePath } from "./web-ui-leaf-reuse.js";
import { hasCompatibleReviewStructure } from "./translation-review-structure.js";
import { inspectTranslationCatalogPath } from "./discover-translation-candidates.js";

export { hasCompatibleReviewStructure } from "./translation-review-structure.js";

export type TranslationReviewContext = {
  readonly batches: readonly TranslationReviewEvidenceBatch[];
  readonly approvals: ReadonlyMap<string, TranslationReviewApproval>;
  readonly unavailable?: string;
};

export async function readTranslationReviewContext(): Promise<TranslationReviewContext> {
  try {
    const batches = loadTranslationReviewEvidence();
    return {
      batches,
      approvals: await readTranslationReviewApprovals(
        batches.map(({ evidenceDigest }) => evidenceDigest),
      ),
    };
  } catch {
    return {
      batches: [],
      approvals: new Map(),
      unavailable:
        "Translation review evidence or approvals could not be read. Review publication is unavailable.",
    };
  }
}

type CatalogInputs = ReturnType<typeof readCatalogInputs>;

export type LocaleTranslationReviewInput = {
  readonly locale: string;
  readonly catalogs: CatalogInputs;
  readonly published: WebUiMessagePackRecord | null;
  readonly activation: LanguageActivationJobStatus | "unavailable" | null;
  readonly writeBlockedReason?: string;
  readonly writeEpoch?: number;
  readonly packaged?: WebUiMessageTree | null;
};

export type ObservedTranslationReview = {
  readonly batchId: string;
  readonly entry: LocalizationTranslationReviewEntry;
  readonly operationKey?: string;
  /** Observed catalog identity, not approval evidence. Approval is portable across unrelated edits. */
  readonly observation: readonly [number | null, string | null, string | null];
  /** Changes the review offer, never the persisted evidence digest. */
  readonly writeEpoch?: number;
};

export function translationReviewDigest(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

/** Discovery and validation never supply approval; only a matching receipt does. */
export function observeLocaleTranslationReview(
  context: TranslationReviewContext,
  { locale, catalogs, published, activation, packaged, writeBlockedReason, writeEpoch }: LocaleTranslationReviewInput,
): ObservedTranslationReview[] {
  const localeKey = normalizeLanguageRegistryLocaleKey(locale);
  const candidates = context.batches.flatMap((batch) =>
    batch.entries
      .filter((entry) => normalizeLanguageRegistryLocaleKey(entry.locale) === localeKey)
      .map((candidate) => ({ batch, candidate })),
  );
  if (candidates.length === 0) return [];

  const sources = new Map(catalogs.source.leaves.map((leaf) => [leaf.key, leaf]));
  const hasParityProblem =
    catalogParityDiscrepancies(catalogs.parity, locale).length > 0 ||
    (catalogs.source.basis === "checkout_web_english" && !catalogs.parity);
  const hasPublished =
    published?.status === "published" &&
    normalizeLanguageRegistryLocaleKey(published.locale) === localeKey &&
    Number.isSafeInteger(published.revision) &&
    published.revision > 0;
  const consumed = new Set(published?.appliedTranslationReviewKeys);

  const rows = candidates.map(({ batch, candidate }): ObservedTranslationReview => {
    const { path, source, target, expectedTarget, operation, packagedFingerprint, languageNeutral } = candidate;
    const liveSource = sources.get(path);
    const sourceFingerprint = assistantLocalizationSourceFingerprint(path, source);
    const targetFingerprint = fingerprintWebUiEnglishLeaf(target);
    const operationKey = translationReviewDigest([
      "web-ui-review-operation-v1",
      batch.evidenceDigest,
      localeKey,
      path,
    ]);
    const currentValue = readWebUiMessagePath(published?.messages, path);
    const currentStamp = published?.sourceFingerprintsByPath?.[path] ?? null;
    const snapshot = batch.runtimeSnapshot;
    const packagedLeaf = snapshot ? inspectTranslationCatalogPath(packaged ?? {}, path) : null;
    const observedPackageFingerprint = packagedLeaf?.kind === "present" && typeof packagedLeaf.value === "string"
      ? fingerprintWebUiEnglishLeaf(packagedLeaf.value)
      : packagedLeaf?.kind === "missing" ? null : undefined;
    const identicalToEnglish = source.trim().normalize() === target.trim().normalize();
    const validation =
      hasCompatibleReviewStructure(source, target) &&
      (languageNeutral
        ? identicalToEnglish
        : !(operation === "confirm" && source === target) && !identicalToEnglish) &&
      selectedTranslationProtectionError(path, expectedTarget, target, source) == null
        ? "passed"
        : "failed";

    let state: LocalizationTranslationReviewEntry["state"] = "blocked";
    let reason: string | null;
    if (validation === "failed") {
      reason = "The candidate fails ICU, placeholder, or protected text validation.";
    } else if (hasParityProblem) {
      reason = "WEB and API catalogs could not be reconciled in this checkout.";
    } else if (
      !catalogs.source.revision ||
      liveSource?.english !== source ||
      readWebUiMessagePath(catalogs.englishPackage.messages, path) !== source
    ) {
      reason = "The English source no longer matches the review. Prepare a new candidate.";
    } else if (!hasPublished) {
      reason = "An existing published catalog with a usable revision is required.";
    } else if (inspectTranslationCatalogPath(published.messages, path).kind === "ambiguous") {
      reason = "The published key has ambiguous storage. Inspect the catalog before reviewing it.";
    } else if (currentValue === target && currentStamp === sourceFingerprint) {
      state = "completed";
      reason = null;
    } else if (consumed.has(operationKey)) {
      reason =
        "This review was already applied. Preserve the later catalog state and prepare a new review.";
    } else if (snapshot && (
      published.packId !== snapshot.packId ||
      packaged === undefined ||
      observedPackageFingerprint !== packagedFingerprint ||
      (context.approvals.has(batch.evidenceDigest)
        ? published.revision < snapshot.revision
        : published.revision !== snapshot.revision || published.updatedAt !== snapshot.updatedAt)
    )) {
      reason = "The catalog or packaged wording changed. Check for a new review.";
    } else if (
      operation === "insert"
        ? currentValue !== undefined || !missingBranchIsSafe(published.messages, path)
        : currentValue !== expectedTarget
    ) {
      reason = "The published wording changed. Preserve it and prepare a new review.";
    } else if (activation !== null && activation !== "completed") {
      reason = writeBlockedReason ?? "An unresolved language activation may also write this catalog.";
    } else {
      state = context.approvals.has(batch.evidenceDigest) ? "approved" : "review";
      reason = null;
    }

    return {
      batchId: batch.id,
      operationKey,
      entry: {
        ...candidate,
        locale,
        sourceFingerprint,
        targetFingerprint,
        validation,
        state,
        reason,
      },
      observation: [published?.revision ?? null, published?.updatedAt ?? null, currentStamp],
      ...(writeEpoch !== undefined && { writeEpoch }),
    };
  });
  const runtimeIds = new Set(context.batches.filter(({ runtimeSnapshot }) => runtimeSnapshot).map(({ id }) => id));
  const blockedGroups = new Set(rows.filter(({ batchId, entry }) =>
    runtimeIds.has(batchId) && entry.state === "blocked",
  ).map(({ batchId }) => batchId));
  return rows.map((row) => row.entry.state === "approved" && blockedGroups.has(row.batchId)
    ? { ...row, entry: { ...row.entry, state: "blocked", reason: "Another value in this review group changed. Review the current catalog again." } }
    : row);
}

export function summarizeTranslationReviewBatches(
  context: TranslationReviewContext,
  observations: readonly ObservedTranslationReview[],
): LocalizationTranslationReviewBatch[] {
  const byEntry = new Map(
    observations.map((observation) => [
      `${observation.batchId}/${normalizeLanguageRegistryLocaleKey(observation.entry.locale)}/${observation.entry.path}`,
      observation,
    ]),
  );
  return context.batches.map((batch) => {
    const rows = batch.entries.map((candidate): ObservedTranslationReview => {
      const observed = byEntry.get(
        `${batch.id}/${normalizeLanguageRegistryLocaleKey(candidate.locale)}/${candidate.path}`,
      );
      if (observed) return observed;
      return {
        batchId: batch.id,
        entry: {
          ...candidate,
          sourceFingerprint: assistantLocalizationSourceFingerprint(
            candidate.path,
            candidate.source,
          ),
          targetFingerprint: fingerprintWebUiEnglishLeaf(candidate.target),
          validation: hasCompatibleReviewStructure(candidate.source, candidate.target)
            ? "passed"
            : "failed",
          state: "blocked",
          reason: "The locale is not active.",
        },
        observation: [null, null, null],
      };
    });
    const entries = rows.map(({ entry }) => entry);
    const approval = context.approvals.get(batch.evidenceDigest);
    const state = entries.every((entry) => entry.state === "completed")
      ? "completed"
      : entries.some((entry) => entry.state === "blocked")
        ? "blocked"
        : approval
          ? "approved"
          : "review";
    return {
      id: batch.id,
      title: batch.title,
      ...(batch.reviewNote === undefined ? {} : { reviewNote: batch.reviewNote }),
      evidenceDigest: batch.evidenceDigest,
      state,
      approvedAt: approval?.approvedAt ?? null,
      ...(batch.runtimeSnapshot ? { origin: "discovered" as const, runtimeSnapshot: batch.runtimeSnapshot } : {}),
      reviewToken:
        state === "review"
          ? translationReviewDigest([
              "web-ui-review-snapshot-v1",
              batch.evidenceDigest,
              rows.map(({ entry, observation, writeEpoch }) => writeEpoch === undefined
                ? [entry.state, observation]
                : [entry.state, observation, writeEpoch]),
            ])
          : null,
      entries,
    };
  });
}
