"use client";

import type {
  LocalizationTranslationReviewBatch,
  LocalizationTranslationReviewEntry,
} from "@hu/types";
import React, { useState } from "react";

const stateLabel = {
  review: "Needs review",
  approved: "Approved for synchronization",
  blocked: "Blocked",
  completed: "Completed",
};

const operationLabel = {
  insert: "Insert missing translation",
  confirm: "Confirm existing translation without changing its text",
  replace: "Replace existing translation",
};

export function reviewApprovalToken(batch: LocalizationTranslationReviewBatch) {
  return batch.state === "review" &&
    batch.reviewToken &&
    batch.entries.some(({ state }) => state === "review") &&
    batch.entries.every(
      ({ state, validation }) =>
        (state === "review" || state === "completed") && validation === "passed",
    )
    ? batch.reviewToken
    : null;
}

function ReviewEntry({ entry }: { readonly entry: LocalizationTranslationReviewEntry }) {
  return (
    <li className="hu-caption">
      <strong>
        <bdi>{entry.locale}</bdi> ·{" "}
        <bdi>
          <code>{entry.path}</code>
        </bdi>
      </strong>
      {" — "}
      {operationLabel[entry.operation]} · {stateLabel[entry.state]} ·{" "}
      {entry.validation === "passed" ? "Validation passed" : "Validation failed"}
      {entry.reason ? <p>{entry.reason}</p> : null}
      {entry.state === "review" && /\{\s*[^,{}]+\s*,\s*(?:plural|selectordinal)\s*,/.test(entry.source) ? (
        <p>Check representative counts and the target locale’s plural categories before approving.</p>
      ) : null}
      <dl className="localization-center__review-values">
        <dt>English source for this review</dt>
        <dd dir="auto" lang="en">
          {entry.source}
        </dd>
        {entry.operation !== "insert" || entry.previousSource != null ? (
          <>
            <dt>Previous English</dt>
            {entry.previousSource == null ? (
              <dd>Previous English text unavailable.</dd>
            ) : (
              <dd dir="auto" lang="en">
                {entry.previousSource}
              </dd>
            )}
          </>
        ) : null}
        <dt>Expected current translation</dt>
        {entry.expectedTarget == null ? (
          <dd>
            {entry.operation === "insert"
              ? "No existing translation."
              : "Existing translation unavailable."}
          </dd>
        ) : (
          <dd dir="auto" lang={entry.locale}>
            {entry.expectedTarget}
          </dd>
        )}
        <dt>
          {entry.languageNeutral
            ? "Language-neutral value identical to English"
            : entry.operation === "confirm"
              ? "Translation to confirm"
              : "Proposed translation"}
        </dt>
        <dd dir="auto" lang={entry.locale}>
          {entry.target}
        </dd>
      </dl>
      <details>
        <summary>Text identifiers used to verify this review</summary>
        <div>
          English text:{" "}
          <bdi>
            <code>{entry.sourceFingerprint || "Unavailable"}</code>
          </bdi>
        </div>
        <div>
          Translation:{" "}
          <bdi>
            <code>{entry.targetFingerprint || "Unavailable"}</code>
          </bdi>
        </div>
      </details>
    </li>
  );
}

function ApproveReview({
  disabled,
  onApprove,
}: {
  readonly disabled: boolean;
  readonly onApprove: () => void;
}) {
  const [confirmed, setConfirmed] = useState(false);
  return (
    <div>
      <p className="hu-caption">
        <label>
          <input
            type="checkbox"
            checked={confirmed}
            disabled={disabled}
            onChange={(event) => setConfirmed(event.currentTarget.checked)}
          />{" "}
          I reviewed every listed translation against its English source.
        </label>
      </p>
      <button
        type="button"
        className="hu-button hu-button--secondary"
        disabled={disabled || !confirmed}
        onClick={() => {
          if (disabled || !confirmed) return;
          setConfirmed(false);
          onApprove();
        }}
      >
        Approve entire review group
      </button>
    </div>
  );
}

export function LocalizationTranslationReview({
  batches = [],
  unavailable,
  busy,
  onApprove,
  compact = false,
}: {
  readonly batches?: readonly LocalizationTranslationReviewBatch[];
  readonly unavailable?: string;
  readonly busy: boolean;
  readonly onApprove: (id: string, token: string) => void;
  readonly compact?: boolean;
}) {
  const openBatches = batches.filter((batch) => batch.state !== "completed");
  const completedBatches = batches.filter((batch) => batch.state === "completed");
  if (batches.length === 0) {
    return (
      <div id="localization-approvals">
        {unavailable ? <p className="hu-caption">{unavailable}</p> : null}
      </div>
    );
  }
  const renderBatch = (batch: LocalizationTranslationReviewBatch) => {
          const token = reviewApprovalToken(batch);
          return (
            <details className="localization-center__language" key={batch.id}>
              <summary>
                <bdi>{batch.title}</bdi> · {batch.entries.length}{" "}
                {batch.entries.length === 1 ? "entry" : "entries"} · {stateLabel[batch.state]}
              </summary>
              {batch.reviewNote ? <p className="hu-caption" dir="auto">{batch.reviewNote}</p> : null}
              {batch.approvedAt ? (
                <p className="hu-caption">
                  Approval recorded {new Date(batch.approvedAt).toLocaleString()}.
                </p>
              ) : null}
              {batch.entries.length ? (
                <ul className="localization-center__list localization-center__review-entries">
                  {batch.entries.map((entry) => (
                    <ReviewEntry entry={entry} key={`${entry.locale}:${entry.path}`} />
                  ))}
                </ul>
              ) : (
                <p className="hu-caption">No review entries are available.</p>
              )}
              {token ? (
                // A changed snapshot requires a new attestation.
                <ApproveReview
                  key={token}
                  disabled={busy || Boolean(unavailable)}
                  onApprove={() => onApprove(batch.id, token)}
                />
              ) : batch.state === "review" ? (
                <p className="hu-caption">
                  This group can’t be approved unless validation has passed and every entry is ready
                  for review or already completed.
                </p>
              ) : null}
            </details>
          );
  };
  return (
    <>
      {compact ? null : <h3 className="hu-caption" id="localization-approvals">UI translation review</h3>}
      {unavailable ? <p className="hu-caption">{unavailable}</p> : null}
      {openBatches.length > 0 ? (
      <p className="hu-caption">
        Review applies to the listed public, participant, and Editor UI strings. Approval does not
        publish anything; synchronization is a separate action. Structural validation is not
        linguistic verification.
      </p>
      ) : null}
      <div className="localization-center__languages">
        {openBatches.map(renderBatch)}
      </div>
      {completedBatches.length > 0 ? (
        <details className="localization-center__language">
          <summary>Completed review history</summary>
          <div className="localization-center__languages">
            {completedBatches.map(renderBatch)}
          </div>
        </details>
      ) : null}
    </>
  );
}
