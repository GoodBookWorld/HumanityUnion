"use client";

import type { LocalizationGeminiPreparation } from "@hu/types";
import React, { useState } from "react";

const statusMessage = {
  unavailable: "Gemini preparation is unavailable.",
  idle: "No Gemini preparation is running.",
  running: "Gemini preparation is running. Check synchronization status for updates.",
  complete: "Gemini preparation completed.",
  failed: "Gemini preparation failed.",
  uncertain: "The outcome of Gemini preparation is uncertain. It will not be resent automatically.",
} satisfies Record<LocalizationGeminiPreparation["status"], string>;

const usd = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 6,
});

function formatCost(micros: number | null | undefined) {
  return micros == null ? "unknown" : `${usd.format(micros / 1_000_000)} USD`;
}

function GeminiPreparationOffer({
  offer,
  disabled,
  onPrepare,
}: {
  readonly offer: NonNullable<LocalizationGeminiPreparation["offer"]>;
  readonly disabled: boolean;
  readonly onPrepare: (token: string, acceptEstimatedAllowance?: true) => void;
}) {
  const [consented, setConsented] = useState(false);
  const keyCount = offer.languages.reduce((total, { count }) => total + count, 0);
  const estimated = offer.costMode === "estimated-allowance";

  return (
    <>
      <p className="hu-caption">
        These UI strings are missing translations and have no usable packaged or prepared wording.
        Gemini can draft translations for review. This offer covers{" "}
        {keyCount} {keyCount === 1 ? "UI string" : "UI strings"} across {offer.languages.length}{" "}
        {offer.languages.length === 1 ? "locale batch" : "locale batches"}:
      </p>
      <ul className="localization-center__list">
        {offer.languages.map(({ locale, count }) => (
          <li className="hu-caption" key={locale}>
            <bdi>{locale}</bdi>: {count} {count === 1 ? "string" : "strings"}
          </li>
        ))}
      </ul>
      <p className="hu-caption">
        Model: <bdi>{offer.model}</bdi>. Maximum generation attempts: {offer.maxAttempts}.
        {Boolean(offer.maxCountRequests) &&
          ` Up to ${offer.maxCountRequests} unbilled token counts before generation.`}
      </p>
      {estimated ? (
        <p className="hu-caption">
          Estimated cost for all allowed attempts: up to {formatCost(offer.modeledMaxCostMicros)} using
          the counted tokens and configured limits. Estimated run allowance: {formatCost(offer.maxCostMicros)}.
          <strong> This is not a billing cap.</strong> Gemini’s token count may omit input that is billed,
          so actual charges can be higher than the allowance.
        </p>
      ) : (
        <p className="hu-caption">
          Spending limit: {formatCost(offer.maxCostMicros)}.
          {" "}Estimated cost: {formatCost(offer.estimatedCostMicros)}.
        </p>
      )}
      <details className="hu-caption">
        <summary>Token limits and pricing</summary>
        <p>
          Per attempt: {offer.inputTokenLimit} {estimated ? "counted input" : "input"} tokens ·{" "}
          {offer.outputTokenLimit} combined output and thinking tokens.
        </p>
        <p>
          Pricing basis: <bdi>{offer.priceBasis}</bdi>. Offer expires{" "}
          <time dateTime={offer.expiresAt}>{new Date(offer.expiresAt).toLocaleString()}</time>.
        </p>
      </details>
      <p className="hu-caption">
        <label>
          <input
            type="checkbox"
            checked={consented}
            disabled={disabled}
            onChange={(event) => setConsented(event.currentTarget.checked)}
          />{" "}
          I consent to send the English source UI text for all listed locale batches to Gemini
          {offer.maxCountRequests ? " for token counting and generation" : ""}
          {estimated
            ? " and authorize this run under the estimated allowance, knowing actual billing may exceed it."
            : " and authorize provider charges within the displayed limits."}
        </label>
      </p>
      <button
        type="button"
        className="hu-button hu-button--secondary"
        disabled={disabled || !consented}
        onClick={() => {
          if (disabled || !consented) return;
          setConsented(false);
          onPrepare(offer.token, estimated ? true : undefined);
        }}
      >
        Prepare with Gemini
      </button>
    </>
  );
}

export function LocalizationGeminiPreparationPanel({
  preparation,
  busy,
  preparing,
  onPrepare,
}: {
  readonly preparation?: LocalizationGeminiPreparation;
  readonly busy: boolean;
  readonly preparing: boolean;
  readonly onPrepare: (token: string, acceptEstimatedAllowance?: true) => void;
}) {
  if (!preparation) return null;

  const { status, offer, result } = preparation;
  const usage = result?.reportedUsage;
  const showBilling = result != null || (status !== "unavailable" && status !== "idle");

  return (
    <section className="localization-center__language" aria-labelledby="localization-gemini-title">
      <h3 className="hu-caption" id="localization-gemini-title">Gemini preparation</h3>
      <p className="hu-caption" role="status">
        {preparing ? "Requesting Gemini preparation and refreshing its status… Last reported: " : ""}
        {statusMessage[status]}
      </p>
      <p className="hu-caption">
        Generated translations remain unsigned drafts in the UI translation review. Preparation
        does not approve or publish anything.
      </p>
      {result ? (
        <p className="hu-caption">
          UI strings prepared: {result.completed}. Generation attempts reserved: {result.attempts}.
          {result.countRequestsReserved !== undefined && ` Token counts reserved: ${result.countRequestsReserved}.`}
        </p>
      ) : null}
      {showBilling ? (
        <details className="hu-caption">
          <summary>Preparation accounting</summary>
          <p>
            {result?.costMode === "estimated-allowance" ? "Estimated allowance reserved" : "Budget reserved"}:{" "}
            {formatCost(result?.reservedMicros)}. Actual cost: {formatCost(result?.actualCostMicros)}.
            {" "}Provider-reported token usage:{" "}
            {usage
              ? `${usage.inputTokens ?? "unknown"} input · ${usage.outputTokens ?? "unknown"} output · ${usage.thinkingTokens ?? "unknown"} thinking`
              : "unknown"}.
          </p>
        </details>
      ) : null}
      {offer ? (
        <GeminiPreparationOffer
          key={offer.token}
          offer={offer}
          disabled={busy}
          onPrepare={onPrepare}
        />
      ) : null}
    </section>
  );
}
