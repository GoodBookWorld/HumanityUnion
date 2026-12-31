"use client";

import type {
  LocalizationBulkReview as LocalizationBulkReviewPlan,
  LocalizationTranslationReviewBatch,
} from "@hu/types";
import React, { useState } from "react";

import { LocalizationTranslationReview } from "./LocalizationTranslationReview";

function countLabel(value: number, singular: string, plural = `${singular}s`) {
  return `${value} ${value === 1 ? singular : plural}`;
}

export function LocalizationBulkReview({
  plan,
  batches,
  busy,
  onApprove,
  onApproveGroup,
}: {
  readonly plan: LocalizationBulkReviewPlan;
  readonly batches: readonly LocalizationTranslationReviewBatch[];
  readonly busy: boolean;
  readonly onApprove: (token: string, confirmLanguageNeutral: boolean) => void;
  readonly onApproveGroup: (id: string, token: string) => void;
}) {
  const [reviewed, setReviewed] = useState(false);
  const [confirmedNeutral, setConfirmedNeutral] = useState(false);
  const token = plan.reviewToken;
  const canApprove =
    Boolean(token) &&
    reviewed &&
    (!plan.languageNeutralConfirmationRequired || confirmedNeutral);
  const nameByLocale = new Map(
    plan.languages.map(({ locale }) => [locale, locale]),
  );

  return (
    <section className="localization-center__language" aria-labelledby="localization-bulk-review-title">
      <h3 className="hu-caption" id="localization-bulk-review-title">
        Unified UI translation review
      </h3>
      <p className="hu-caption">
        {countLabel(plan.totals.eligibleInsert, "missing packaged translation")} ·{" "}
        {countLabel(plan.totals.eligibleReplace, "replacement")} ·{" "}
        {countLabel(plan.totals.eligibleConfirm, "confirmation")} ·{" "}
        {countLabel(plan.totals.languageNeutral, "language-neutral candidate")} ·{" "}
        {countLabel(plan.totals.needsPreparation, "key needs preparation", "keys need preparation")} ·{" "}
        {countLabel(plan.totals.validationFailures, "validation failure")} ·{" "}
        {countLabel(plan.totals.conflicts, "conflict")}.
      </p>
      <p className="hu-caption">
        Structural validation is not linguistic verification. Approval records the exact reviewed
        wording and does not publish anything. Synchronization remains a separate action and does
        not call a translation provider.
      </p>
      {plan.languages.length > 0 ? (
        <details>
          <summary>Review counts by language</summary>
          <ul className="localization-center__list">
            {plan.languages.map((row) => (
              <li className="hu-caption" key={row.locale}>
                <strong>
                  <bdi>{nameByLocale.get(row.locale) ?? row.locale}</bdi>:
                </strong>{" "}
                {row.eligibleInsert} missing packaged · {row.eligibleReplace} replacements ·{" "}
                {row.eligibleConfirm} confirmations · {row.languageNeutral} language-neutral ·{" "}
                {row.needsPreparation} need preparation · {row.blocked} blocked ·{" "}
                {row.validationFailures} validation failures · {row.conflicts} conflicts.
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      {token ? (
        <div>
          <p className="hu-caption">
            <label>
              <input
                type="checkbox"
                checked={reviewed}
                disabled={busy}
                onChange={(event) => setReviewed(event.currentTarget.checked)}
              />{" "}
              I reviewed the complete eligible set against the English sources.
            </label>
          </p>
          {plan.languageNeutralConfirmationRequired ? (
            <p className="hu-caption">
              <label>
                <input
                  type="checkbox"
                  checked={confirmedNeutral}
                  disabled={busy}
                  onChange={(event) => setConfirmedNeutral(event.currentTarget.checked)}
                />{" "}
                I confirm the listed language-neutral values are intentional translations identical
                to English, not untranslated placeholders.
              </label>
            </p>
          ) : null}
          <button
            type="button"
            className="hu-button hu-button--secondary"
            disabled={busy || !canApprove}
            onClick={() => {
              if (busy || !canApprove || !token) return;
              setReviewed(false);
              setConfirmedNeutral(false);
              onApprove(token, confirmedNeutral || !plan.languageNeutralConfirmationRequired);
            }}
          >
            Approve reviewed eligible translations
          </button>
        </div>
      ) : (
        <p className="hu-caption">No eligible prepared translations are waiting for bulk approval.</p>
      )}
      <details className="localization-center__language">
        <summary>Inspect translations by language and review category</summary>
        <LocalizationTranslationReview
          batches={batches}
          busy={busy}
          onApprove={onApproveGroup}
          compact
        />
      </details>
    </section>
  );
}
