import { createHash } from "node:crypto";
import { parse, TYPE, type MessageFormatElement } from "@formatjs/icu-messageformat-parser";
import {
  normalizeLanguageRegistryLocaleKey,
  type LanguageActivationJobStatus,
  type LocalizationTranslationReviewBatch,
  type LocalizationTranslationReviewEntry,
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
import { isWebUiLeafStructurallyReusable, readWebUiMessagePath } from "./web-ui-leaf-reuse.js";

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
};

export type ObservedTranslationReview = {
  readonly batchId: string;
  readonly entry: LocalizationTranslationReviewEntry;
  readonly operationKey?: string;
  /** Observed catalog identity, not approval evidence. Approval is portable across unrelated edits. */
  readonly observation: readonly [number | null, string | null, string | null];
};

export function translationReviewDigest(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function icuSignature(elements: MessageFormatElement[]): string {
  const signature = new Set<string>();
  const visit = (nodes: MessageFormatElement[]) => {
    for (const node of nodes) {
      switch (node.type) {
        case TYPE.literal:
        case TYPE.pound:
          break;
        case TYPE.tag:
          signature.add(JSON.stringify([node.type, node.value]));
          visit(node.children);
          break;
        case TYPE.select:
        case TYPE.plural: {
          // Categories can legitimately differ across locales, but explicit number
          // matches, selects, offsets and ordinal/cardinal semantics cannot.
          const selectors = Object.keys(node.options).sort();
          signature.add(
            JSON.stringify(
              node.type === TYPE.select
                ? [node.type, node.value, selectors]
                : [
                    node.type,
                    node.value,
                    node.pluralType,
                    node.offset,
                    selectors.filter((key) => key.startsWith("=")),
                  ],
            ),
          );
          for (const option of Object.values(node.options)) visit(option.value);
          break;
        }
        default:
          signature.add(JSON.stringify([node.type, node.value]));
      }
    }
  };
  visit(elements);
  return JSON.stringify([...signature].sort());
}

export function hasCompatibleReviewStructure(source: string, target: string): boolean {
  if (!target.trim() || !isWebUiLeafStructurallyReusable(source, target)) return false;
  try {
    return icuSignature(parse(source)) === icuSignature(parse(target));
  } catch {
    return false;
  }
}

function containsLiteralPathAlias(tree: unknown, path: string): boolean {
  const parts = path.split(".");
  for (const [index, part] of parts.entries()) {
    if (tree == null || typeof tree !== "object" || Array.isArray(tree)) return false;
    for (let end = index + 2; end <= parts.length; end += 1) {
      if (Object.hasOwn(tree, parts.slice(index, end).join("."))) return true;
    }
    if (!Object.hasOwn(tree, part)) return false;
    tree = (tree as Record<string, unknown>)[part];
  }
  return false;
}

/** Discovery and validation never supply approval; only a matching receipt does. */
export function observeLocaleTranslationReview(
  context: TranslationReviewContext,
  { locale, catalogs, published, activation }: LocaleTranslationReviewInput,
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

  return candidates.map(({ batch, candidate }) => {
    const { path, source, target, expectedTarget, operation } = candidate;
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
    const validation =
      hasCompatibleReviewStructure(source, target) &&
      !(operation === "confirm" && source === target) &&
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
    } else if (containsLiteralPathAlias(published.messages, path)) {
      reason = "The published key has ambiguous storage. Inspect the catalog before reviewing it.";
    } else if (currentValue === target && currentStamp === sourceFingerprint) {
      state = "completed";
      reason = null;
    } else if (consumed.has(operationKey)) {
      reason =
        "This review was already applied. Preserve the later catalog state and prepare a new review.";
    } else if (
      operation === "insert"
        ? currentValue !== undefined || !missingBranchIsSafe(published.messages, path)
        : currentValue !== expectedTarget
    ) {
      reason = "The published wording changed. Preserve it and prepare a new review.";
    } else if (activation !== null && activation !== "completed") {
      reason = "An unresolved language activation may also write this catalog.";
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
    };
  });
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
      reviewToken:
        state === "review"
          ? translationReviewDigest([
              "web-ui-review-snapshot-v1",
              batch.evidenceDigest,
              rows.map(({ entry, observation }) => [entry.state, observation]),
            ])
          : null,
      entries,
    };
  });
}
