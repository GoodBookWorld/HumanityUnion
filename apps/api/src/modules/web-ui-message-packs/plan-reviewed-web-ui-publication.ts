import type {
  LocalizationPreparedPublicationPlan,
  LocalizationTranslationOperationCounts,
  LocalizationTranslationReviewEntry,
  WebUiMessageTree,
} from "@hu/types";

import { planPreparedWebUiPublication } from "./plan-prepared-web-ui-publication.js";
import { preparedWebUiPublicationEvidence } from "./prepared-web-ui-publication-evidence.js";
import {
  translationReviewDigest,
  type ObservedTranslationReview,
  type TranslationReviewContext,
} from "./plan-translation-review.js";
import { hashWebUiEnglishFlatMap } from "./web-ui-draft-builder.js";

export type VerifiedTranslationOperation = {
  readonly path: string;
  readonly operation: LocalizationTranslationReviewEntry["operation"];
  readonly expectedTarget: string | null;
  readonly value: string;
  readonly fingerprint: string;
  readonly operationKey?: string;
};

/** Preserve the existing 40-key review bound as the publication write bound. */
export const WEB_UI_PUBLICATION_BATCH_LIMIT = 40;

export function countTranslationOperations(
  operations: readonly VerifiedTranslationOperation[],
): LocalizationTranslationOperationCounts {
  return {
    inserted: operations.filter(({ operation }) => operation === "insert").length,
    confirmed: operations.filter(({ operation }) => operation === "confirm").length,
    replaced: operations.filter(({ operation }) => operation === "replace").length,
  };
}

/** Reuse the same selected-leaf validator for vetted runtime and packaged candidates. */
export function createReviewedTargetTree(
  operations: readonly VerifiedTranslationOperation[],
): WebUiMessageTree {
  type Node = { [key: string]: string | Node };
  const tree: Node = Object.create(null);
  for (const { path, value } of operations) {
    const parts = path.split(".");
    let node = tree;
    for (const part of parts.slice(0, -1)) {
      node = (node[part] ??= Object.create(null)) as Node;
    }
    node[parts.at(-1)!] = value;
  }
  return tree;
}

export function planReviewedWebUiPublication(
  input: Parameters<typeof planPreparedWebUiPublication>[0],
  context: TranslationReviewContext,
  observations: readonly ObservedTranslationReview[],
  writeEpoch?: number,
) {
  const result = planUnboundPublication(input, context, observations);
  if (writeEpoch === undefined || !result?.plan.planToken) return result;
  // Both the legacy-evidence adapter and reviewed publication bind to the
  // catalog epoch in guarded mode. Approval and operation receipts do not.
  return {
    ...result,
    plan: {
      ...result.plan,
      planToken: translationReviewDigest(["web-ui-catalog-publication-epoch-v1", writeEpoch, result.plan.planToken]),
    },
  };
}

function planUnboundPublication(
  input: Parameters<typeof planPreparedWebUiPublication>[0],
  context: TranslationReviewContext,
  observations: readonly ObservedTranslationReview[],
): {
  plan: LocalizationPreparedPublicationPlan;
  operations: readonly VerifiedTranslationOperation[];
} | null {
  const legacy = planPreparedWebUiPublication(input);
  const legacyOperations = (legacy?.insertions ?? []).map(
    (insertion): VerifiedTranslationOperation => ({
      ...insertion,
      operation: "insert",
      expectedTarget: null,
    }),
  );
  if (observations.length === 0) {
    return legacy ? { plan: legacy.plan, operations: legacyOperations } : null;
  }

  const approved = observations
    .filter(({ entry }) => entry.state === "approved")
    .map(({ entry, operationKey }): VerifiedTranslationOperation => ({
      path: entry.path,
      operation: entry.operation,
      expectedTarget: entry.expectedTarget,
      value: entry.target,
      fingerprint: entry.sourceFingerprint,
      ...(operationKey && { operationKey }),
    }));
  // The retained 03B contract can independently authorize the same missing
  // value. If active generic evidence overlaps it, honor that path's review
  // contract exclusively so the legacy adapter never bypasses a pending review.
  const reviewedPaths = new Set(observations.map(({ entry }) => entry.path));
  const legacyPaths = new Set(legacyOperations.map(({ path }) => path));
  const legacyPublished = new Set(legacy?.alreadyPublishedPaths);
  const overlap = legacy
    ? preparedWebUiPublicationEvidence.paths.filter((path) => reviewedPaths.has(path))
    : [];
  if (legacy && legacyOperations.length > 0 && approved.length === 0 && overlap.length === 0) {
    // An unrelated, pending review is not part of this independently authorized
    // insert-only transaction. Its state is reported under review batches.
    return { plan: legacy.plan, operations: legacyOperations };
  }
  const approvedOperations = [
    ...legacyOperations.filter(({ path }) => !reviewedPaths.has(path)),
    ...approved,
  ].sort((left, right) => left.path < right.path ? -1 : left.path > right.path ? 1 : 0);
  const operations = approvedOperations.slice(0, WEB_UI_PUBLICATION_BATCH_LIMIT);
  const remainingApprovedCount = approvedOperations.length - operations.length;
  const review = observations.filter(
    ({ entry }) => entry.state === "review" || entry.state === "blocked",
  );
  const complete = observations.filter(({ entry }) => entry.state === "completed");
  const evidenceRevision = translationReviewDigest([
    legacy?.plan.evidenceRevision ?? null,
    context.batches
      .filter(({ id }) => observations.some(({ batchId }) => batchId === id))
      .map(({ evidenceDigest }) => evidenceDigest),
  ]);
  const { published, catalogs } = input;
  const planToken =
    published && operations.length > 0
      ? translationReviewDigest([
          "web-ui-reviewed-publication-v1",
          evidenceRevision,
          input.languageId,
          published.packId,
          published.locale,
          catalogs.source.revision,
          published.revision,
          published.updatedAt,
          hashWebUiEnglishFlatMap(published.sourceFingerprintsByPath ?? {}),
          operations,
        ])
      : null;
  const blockers =
    operations.length > 0
      ? []
      : [
          ...new Set([
            ...review.flatMap(({ entry }) => (entry.reason ? [entry.reason] : [])),
            ...(legacy?.plan.alreadyPublishedCount === legacy?.plan.totalKeyCount
              ? []
              : (legacy?.plan.blockers ?? [])),
          ]),
        ];
  return {
    operations,
    plan: {
      evidenceRevision,
      eligibleCount: operations.length,
      reviewCount:
        (legacy?.plan.reviewCount ?? 0) +
        review.length -
        overlap.filter((path) => !legacyPaths.has(path) && !legacyPublished.has(path)).length,
      alreadyPublishedCount:
        legacyPublished.size +
        complete.length -
        overlap.filter((path) => legacyPublished.has(path)).length,
      totalKeyCount: (legacy?.plan.totalKeyCount ?? 0) + observations.length - overlap.length,
      blockers,
      planToken,
      translationProviderCalls: 0,
      operationCounts: countTranslationOperations(operations),
      remainingApprovedCount,
    },
  };
}
