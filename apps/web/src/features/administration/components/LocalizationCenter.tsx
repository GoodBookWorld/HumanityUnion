"use client";

import type {
  LocalizationLanguagePlan,
  LocalizationPreparedPublicationPlan,
  LocalizationPreparedPublicationResult,
  LocalizationSynchronizationPlan,
} from "@hu/types";
import React, { useCallback, useEffect, useRef, useState } from "react";

import {
  fetchLocalizationSynchronizationPlan,
  publishAdminPreparedLocalization,
} from "../admin-languages-api";

const healthLabel = {
  up_to_date: "Up to date in checked scope",
  attention: "Needs attention",
  undetermined: "Not fully verified",
};

const publicationLabel = {
  canonical_source: "Canonical English source",
  published: "Published",
  missing: "No published catalog",
  unavailable: "Publication status unavailable",
};

const contentLabel = {
  not_checked: "Not checked",
  disabled: "Disabled for this language",
  frozen: "Frozen by configuration",
  measured: "Measured civic readiness scope",
  partial: "Partially measured",
  unavailable: "Measurement unavailable",
  not_applicable: "Not applicable",
};

const coverageOwners = {
  content_translation: "Content Translation",
  published_presentation: "Published Localized Presentation",
};

function localDate(value: string) {
  return new Date(value).toLocaleString();
}

function publishableToken(prepared?: LocalizationPreparedPublicationPlan) {
  return prepared && prepared.eligibleCount > 0 && prepared.blockers.length === 0
    ? prepared.planToken
    : null;
}

function PreparedPublication({
  prepared,
  englishName,
  busy,
  publishing,
  onPublish,
}: {
  readonly prepared: LocalizationPreparedPublicationPlan;
  readonly englishName: string;
  readonly busy: boolean;
  readonly publishing: boolean;
  readonly onPublish?: () => void;
}) {
  return (
    <>
      <p className="hu-caption">
        <strong>Prepared publication pilot.</strong> Only translations in this pilot batch with
        verified preparation evidence for the current English source can be published here. This
        only fills missing keys in the batch; it does not replace existing translations or
        generate new ones.
      </p>
      <p className="hu-caption">
        Pilot batch ({prepared.totalKeyCount} keys): {prepared.eligibleCount} eligible to
        publish, {prepared.reviewCount} need review, {prepared.alreadyPublishedCount} already
        published.
      </p>
      {prepared.blockers.length > 0 ? (
        <>
          <p className="hu-caption">Publication is blocked:</p>
          <ul className="localization-center__list">
            {prepared.blockers.map((blocker) => (
              <li className="hu-caption" key={blocker}>
                {blocker}
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {onPublish ? (
        <button
          type="button"
          className="hu-button hu-button--secondary"
          disabled={busy}
          onClick={onPublish}
        >
          {publishing
            ? `Publishing for ${englishName}…`
            : `Publish prepared translations for ${englishName}`}
        </button>
      ) : null}
    </>
  );
}

function ContentSummary({ language }: { readonly language: LocalizationLanguagePlan }) {
  const { content, activation } = language;
  const last = activation.lastRecordedContentWork;
  return (
    <>
      <p className="hu-caption">
        Search localization: {language.searchEnabled ? "enabled" : "off"} · Translated Search
        coverage is not checked.
      </p>
      <p className="hu-caption">
        Last recorded activation: {activation.status.replaceAll("_", " ")}
        {activation.updatedAt ? ` · ${localDate(activation.updatedAt)}` : ""}
      </p>
      <p className="hu-caption">Content localization: {contentLabel[content.status]}.</p>
      {last && content.status !== "measured" && content.status !== "partial" ? (
        <p className="hu-caption">
          Last activation snapshot, not current queue totals: Content Translation {last.ct.pending}{" "}
          pending, {last.ct.failed} failed; Published Localized Presentation {last.plp.pending}{" "}
          pending, {last.plp.failed} failed.
        </p>
      ) : null}
      {content.plpJobs ? (
        <p className="hu-caption">
          PLP job sample ({content.plpJobs.sampled} records): {content.plpJobs.pending} pending,{" "}
          {content.plpJobs.running} running, {content.plpJobs.failed} failed. This is not a queue
          total.
        </p>
      ) : null}
      {content.coverage.length > 0 ? (
        <ul className="localization-center__list">
          {content.coverage.map(({ owner, kind, counts }) => (
            <li key={`${owner}:${kind}`} className="hu-caption">
              {coverageOwners[owner]} · {kind.replaceAll("_", " ")}:{" "}
              {counts ? (
                <>
                  {counts.current} current, {counts.pending} pending, {counts.failed} failed,{" "}
                  {counts.missing} missing, {counts.stale} stale, {counts.invalid} invalid
                  {counts.activeWork ? `, ${counts.activeWork} with active work` : ""}
                  {counts.preflightBlocked
                    ? `, ${counts.preflightBlocked} could not be assessed`
                    : ""}
                </>
              ) : (
                "not measured"
              )}
            </li>
          ))}
        </ul>
      ) : null}
    </>
  );
}

export function LocalizationCenterReport({
  plan,
  checkedLanguages = {},
  checking = false,
  checkingContentId = null,
  publishingId = null,
  publicationNeedsRefresh = false,
  publishedTokens,
  onCheckContent,
  onPublishPrepared,
}: {
  readonly plan: LocalizationSynchronizationPlan;
  readonly checkedLanguages?: Readonly<Record<string, LocalizationLanguagePlan>>;
  readonly checking?: boolean;
  readonly checkingContentId?: string | null;
  readonly publishingId?: string | null;
  readonly publicationNeedsRefresh?: boolean;
  readonly publishedTokens?: ReadonlySet<string>;
  readonly onCheckContent: (languageId: string) => void;
  readonly onPublishPrepared?: (languageId: string) => void;
}) {
  const affected = plan.languages.map(
    (language) => checkedLanguages[language.languageId] ?? language,
  );
  const health =
    plan.parity.checkout === "mismatch" ||
    affected.some((language) => language.health === "attention")
      ? "attention"
      : affected.length === 0 || affected.some((language) => language.health === "undetermined")
        ? "undetermined"
        : "up_to_date";
  const busy = checking || checkingContentId != null || publishingId != null;
  return (
    <>
      <p role="status" className="hu-caption">
        <strong>{healthLabel[health]}</strong> · {affected.length} active languages · Checked{" "}
        {localDate(plan.checkedAt)}
      </p>
      <p className="hu-caption">
        Checkout catalog parity:{" "}
        {plan.parity.checkout === "match"
          ? "verified"
          : plan.parity.checkout === "mismatch"
            ? "mismatch — synchronize catalogs and redeploy"
            : "not available"}
        . Deployed WEB/API parity cannot be verified from current runtime metadata.
      </p>
      <p className="hu-caption">
        UI counts cover required public and participant strings against{" "}
        {plan.source.basis === "checkout_web_english"
          ? "checkout WEB English"
          : plan.source.basis === "api_packaged_english"
            ? "API-packaged English"
            : "an unavailable English source"}
        . Counts reflect coverage and source evidence, not translation quality.
      </p>
      {affected.length === 0 ? (
        <p className="hu-caption">No active languages were available to check.</p>
      ) : null}
      <div className="localization-center__languages">
        {affected.map((language) => {
          const { catalog, languageId } = language;
          const count = catalog.counts;
          const prepared = catalog.preparedPublication;
          const token = publishableToken(prepared);
          return (
            <details key={languageId} className="localization-center__language">
              <summary>
                <strong>{language.englishName}</strong> (<bdi>{language.locale}</bdi>) ·{" "}
                {healthLabel[language.health]}
                {count && catalog.publication !== "canonical_source" ? (
                  <span className="hu-caption">
                    {" "}
                    · {count.missing} missing, {count.stale} stale, {count.unverified} unverified ·
                    Unverified packaged candidates: {count.packagedCandidates}
                  </span>
                ) : null}
              </summary>
              <p className="hu-caption">
                {publicationLabel[catalog.publication]}
                {catalog.publishedRevision != null
                  ? ` · Revision ${catalog.publishedRevision}`
                  : ""}
                {catalog.publishedUpdatedAt
                  ? ` · Record updated ${localDate(catalog.publishedUpdatedAt)}`
                  : ""}{" "}
                · Packaged catalog: {catalog.packaged}.
                {count && catalog.publication !== "canonical_source"
                  ? ` ${count.current} of ${count.required} keys have current source evidence; ${count.invalid} invalid.`
                  : ""}
              </p>
              {count && catalog.publication !== "canonical_source" ? (
                <p className="hu-caption">
                  Verified ready to publish: {count.readyToPublish ?? "not available"}.
                </p>
              ) : null}
              {prepared ? (
                <PreparedPublication
                  prepared={prepared}
                  englishName={language.englishName}
                  busy={busy || publicationNeedsRefresh}
                  publishing={publishingId === languageId}
                  onPublish={
                    token && !publishedTokens?.has(token) && onPublishPrepared
                      ? () => onPublishPrepared(languageId)
                      : undefined
                  }
                />
              ) : null}
              {language.issues.length ? (
                <ul className="localization-center__list">
                  {language.issues.map((issue) => (
                    <li className="hu-caption" key={`${issue.resource}:${issue.type}`}>
                      <strong>
                        {issue.keyCount == null ? "" : `${issue.keyCount} keys: `}
                        {issue.reason}
                      </strong>{" "}
                      {issue.nextAction}
                      {issue.sampleKeys?.length ? (
                        <>
                          {" "}
                          Example keys:{" "}
                          {issue.sampleKeys.map((key, index) => (
                            <span key={key}>
                              {index > 0 ? ", " : ""}
                              <bdi>
                                <code>{key}</code>
                              </bdi>
                            </span>
                          ))}
                          .
                        </>
                      ) : null}
                    </li>
                  ))}
                </ul>
              ) : null}
              <ContentSummary language={language} />
              {!["disabled", "frozen", "not_applicable"].includes(language.content.status) ? (
                <button
                  type="button"
                  className="hu-button hu-button--secondary"
                  disabled={busy}
                  onClick={() => onCheckContent(languageId)}
                >
                  {checkingContentId === languageId
                    ? "Checking content…"
                    : "Check civic content coverage"}
                </button>
              ) : null}
            </details>
          );
        })}
      </div>
    </>
  );
}

export function LocalizationCenter() {
  const [plan, setPlan] = useState<LocalizationSynchronizationPlan | null>(null);
  const [checking, setChecking] = useState(true);
  const [checkingContentId, setCheckingContentId] = useState<string | null>(null);
  const [checkedLanguages, setCheckedLanguages] = useState<
    Record<string, LocalizationLanguagePlan>
  >({});
  const [contentError, setContentError] = useState<string | null>(null);
  const [reportWarning, setReportWarning] = useState<string | null>(null);
  const [publishingId, setPublishingId] = useState<string | null>(null);
  const [publication, setPublication] = useState<LocalizationPreparedPublicationResult | null>(null);
  const [publishedTokens, setPublishedTokens] = useState<ReadonlySet<string>>(() => new Set());
  // State disables controls after rendering; this also guards clicks before that render.
  const requestInFlight = useRef(false);

  const refreshReport = useCallback(async () => {
    setPlan(await fetchLocalizationSynchronizationPlan());
    setCheckedLanguages({});
    setReportWarning(null);
  }, []);

  const check = useCallback(async () => {
    if (requestInFlight.current) return;
    requestInFlight.current = true;
    setChecking(true);
    setContentError(null);
    try {
      await refreshReport();
    } catch {
      setReportWarning(
        (previous) =>
          previous ??
          "Could not check synchronization status. Previous results, if shown, may be out of date. Try again before publishing.",
      );
    } finally {
      requestInFlight.current = false;
      setChecking(false);
    }
  }, [refreshReport]);

  useEffect(() => {
    void check();
  }, [check]);

  async function checkContent(languageId: string) {
    if (requestInFlight.current) return;
    requestInFlight.current = true;
    setCheckingContentId(languageId);
    setContentError(null);
    try {
      const report = await fetchLocalizationSynchronizationPlan(languageId);
      if (
        plan &&
        (report.source.revision !== plan.source.revision ||
          report.parity.checkout !== plan.parity.checkout)
      ) {
        setReportWarning(
          (previous) =>
            previous ??
            "The catalog source changed. Check synchronization status again before comparing content coverage.",
        );
        return;
      }
      const language = report.languages.find((item) => item.languageId === languageId);
      if (!language) throw new Error("Missing coverage result");
      setCheckedLanguages((previous) => ({
        ...previous,
        [languageId]: language,
      }));
    } catch {
      setContentError("Could not check civic content coverage for this language. Try again.");
    } finally {
      requestInFlight.current = false;
      setCheckingContentId(null);
    }
  }

  async function publishPrepared(languageId: string) {
    if (requestInFlight.current || reportWarning) return;
    const language =
      checkedLanguages[languageId] ?? plan?.languages.find((item) => item.languageId === languageId);
    const token = publishableToken(language?.catalog.preparedPublication);
    if (!token || publishedTokens.has(token)) return;

    requestInFlight.current = true;
    setPublishingId(languageId);
    setContentError(null);
    try {
      const result = await publishAdminPreparedLocalization(languageId, token);
      setPublication(result);
      setPublishedTokens((previous) => new Set(previous).add(token));
      try {
        await refreshReport();
      } catch {
        setReportWarning(
          "Publication succeeded, but the report could not be refreshed. The displayed counts may be out of date. Check synchronization status again before publishing.",
        );
      }
    } catch {
      setReportWarning(
        "Could not confirm publication. Check synchronization status before trying to publish again.",
      );
    } finally {
      requestInFlight.current = false;
      setPublishingId(null);
    }
  }

  return (
    <section className="admin-languages__group" aria-labelledby="localization-center-title">
      <h2 className="admin-languages__group-title" id="localization-center-title">
        Localization Center
      </h2>
      <p className="hu-caption">
        Checks are read-only. Eligible prepared translations can be published for one language at
        a time. This does not generate translations or start background jobs.
      </p>
      <div>
        <button
          type="button"
          className="hu-button hu-button--secondary"
          disabled={checking || checkingContentId != null || publishingId != null}
          onClick={() => void check()}
        >
          {checking ? "Checking synchronization status…" : "Check synchronization status"}
        </button>
      </div>
      {reportWarning ? (
        <p role="alert" className="hu-caption">
          {reportWarning}
        </p>
      ) : null}
      {contentError ? (
        <p role="alert" className="hu-caption">
          {contentError}
        </p>
      ) : null}
      {publication ? (
        <p role="status" className="hu-caption">
          Published {publication.publishedKeyCount} prepared{" "}
          {publication.publishedKeyCount === 1 ? "translation" : "translations"} for{" "}
          <bdi>{publication.locale}</bdi> · Revision {publication.previousRevision} →{" "}
          {publication.publishedRevision} · {localDate(publication.publishedAt)}.{" "}
          {publication.reviewCount} pilot keys still need review.{" "}
          {publication.translationProviderCalls} translation provider calls.
        </p>
      ) : null}
      {plan ? (
        <LocalizationCenterReport
          plan={plan}
          checkedLanguages={checkedLanguages}
          checking={checking}
          checkingContentId={checkingContentId}
          publishingId={publishingId}
          publicationNeedsRefresh={reportWarning != null}
          publishedTokens={publishedTokens}
          onCheckContent={(languageId) => void checkContent(languageId)}
          onPublishPrepared={(languageId) => void publishPrepared(languageId)}
        />
      ) : null}
    </section>
  );
}
