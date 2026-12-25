/**
 * AUTO-07B.2 — localization plan detectors.
 * Historical unverified translations, activation records, and CT/PLP measurements
 * are excluded. Recovery and reconciliation stay inactive unless enabled, and
 * this pack still emits no recovery or reconciliation alerts.
 */
import type {
  LocalizationLanguagePlan,
  LocalizationSynchronizationPlan,
  LocalizationTranslationReviewBatch,
} from "@hu/types";

import { isActivationStatusReconciliationEnabled } from "../../language/language-localization-activation/activation-status-reconciliation-config.js";
import { isScopedLocalizationRecoveryEnabled } from "../../language/scoped-localization-recovery-contract.js";
import type { AdminConditionDetection, DetectedAdminCondition } from "./admin-condition.types.js";

export const ADMIN_UI_ISSUES_CONDITION_KEY = "loc:ui-issues" as const;
export const ADMIN_UI_REVIEWS_CONDITION_KEY = "loc:ui-reviews" as const;
export const ADMIN_UI_ISSUES_HREF = "/admin/languages#localization-issues";
export const ADMIN_UI_REVIEWS_HREF = "/admin/languages#localization-approvals";

export function reviewBatchRequiresAdministratorApproval(
  batch: LocalizationTranslationReviewBatch,
): boolean {
  return (
    batch.state === "review" &&
    typeof batch.reviewToken === "string" &&
    batch.reviewToken.length > 0 &&
    batch.entries.some((entry) => entry.state === "review") &&
    batch.entries.every(
      (entry) =>
        (entry.state === "review" || entry.state === "completed") &&
        entry.validation === "passed",
    )
  );
}

function isCanonicalLanguage(language: LocalizationLanguagePlan): boolean {
  return (
    language.locale.toLowerCase() === "en" ||
    language.catalog.publication === "canonical_source"
  );
}

export function languageHasActionableUiIssues(language: LocalizationLanguagePlan): boolean {
  if (isCanonicalLanguage(language)) {
    return false;
  }
  const counts = language.catalog.counts;
  if (!counts) {
    return false;
  }
  if (counts.missing + counts.stale + counts.invalid > 0) {
    return true;
  }
  return (language.catalog.preparedPublication?.eligibleCount ?? 0) > 0;
}

function uiIssueEvidenceComplete(plan: LocalizationSynchronizationPlan): boolean {
  return plan.languages.every((language) => {
    if (isCanonicalLanguage(language)) {
      return true;
    }
    return language.catalog.counts != null;
  });
}

function countActionableUiLanguages(plan: LocalizationSynchronizationPlan): number {
  return plan.languages.filter((language) => languageHasActionableUiIssues(language)).length;
}

export function detectAdminUiIssueCondition(
  plan: LocalizationSynchronizationPlan,
): AdminConditionDetection {
  const affected = countActionableUiLanguages(plan);
  if (affected > 0) {
    const condition: DetectedAdminCondition = {
      dedupeKey: ADMIN_UI_ISSUES_CONDITION_KEY,
      severity: "warning",
      title: "UI translation issues need attention",
      targetLabel:
        affected === 1
          ? "1 language has missing, outdated, invalid, or ready-to-publish UI translations."
          : `${affected} languages have missing, outdated, invalid, or ready-to-publish UI translations.`,
      targetHref: ADMIN_UI_ISSUES_HREF,
    };
    return { evidence: "confirmed", conditions: [condition] };
  }

  if (!uiIssueEvidenceComplete(plan) || plan.languages.length === 0) {
    return { evidence: "unavailable", conditions: [] };
  }

  return { evidence: "confirmed", conditions: [] };
}

export function detectAdminUiReviewCondition(
  plan: LocalizationSynchronizationPlan,
): AdminConditionDetection {
  if (plan.reviewUnavailable) {
    return { evidence: "unavailable", conditions: [] };
  }

  const approvable = (plan.reviewBatches ?? []).filter((batch) =>
    reviewBatchRequiresAdministratorApproval(batch),
  );
  if (approvable.length === 0) {
    return { evidence: "confirmed", conditions: [] };
  }

  return {
    evidence: "confirmed",
    conditions: [
      {
        dedupeKey: ADMIN_UI_REVIEWS_CONDITION_KEY,
        severity: "warning",
        title: "UI translation reviews need approval",
        targetLabel:
          approvable.length === 1
            ? "1 review group is ready for administrator approval."
            : `${approvable.length} review groups are ready for administrator approval.`,
        targetHref: ADMIN_UI_REVIEWS_HREF,
      },
    ],
  };
}

/** Inactive while scoped recovery is disabled; this pack emits no recovery alerts. */
export function detectAdminRecoveryNotificationCondition(): AdminConditionDetection {
  if (!isScopedLocalizationRecoveryEnabled()) {
    return { evidence: "confirmed", conditions: [] };
  }
  return { evidence: "confirmed", conditions: [] };
}

/** Inactive while reconciliation is disabled; this pack emits no reconciliation alerts. */
export function detectAdminReconciliationNotificationCondition(): AdminConditionDetection {
  if (!isActivationStatusReconciliationEnabled()) {
    return { evidence: "confirmed", conditions: [] };
  }
  return { evidence: "confirmed", conditions: [] };
}
