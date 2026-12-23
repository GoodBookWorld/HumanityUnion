"use client";

import type { LocalizationLanguagePlan, LocalizationSynchronizationPlan } from "@hu/types";
import React, { useCallback, useEffect, useState } from "react";

import { fetchLocalizationSynchronizationPlan } from "../admin-languages-api";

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
  onCheckContent,
}: {
  readonly plan: LocalizationSynchronizationPlan;
  readonly checkedLanguages?: Readonly<Record<string, LocalizationLanguagePlan>>;
  readonly checking?: boolean;
  readonly checkingContentId?: string | null;
  readonly onCheckContent: (languageId: string) => void;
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
          return (
            <details key={languageId} className="localization-center__language">
              <summary>
                <strong>{language.englishName}</strong> (<bdi>{language.locale}</bdi>) ·{" "}
                {healthLabel[language.health]}
                {count && catalog.publication !== "canonical_source" ? (
                  <span className="hu-caption">
                    {" "}
                    · {count.missing} missing, {count.stale} stale, {count.unverified} unverified,{" "}
                    {count.packagedCandidates} packaged for preview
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
                  ? ` ${count.current} of ${count.required} keys have current source evidence; ${count.invalid} invalid. Packaged candidates are included in missing.`
                  : ""}
              </p>
              {count?.readyToPublish === null ? (
                <p className="hu-caption">
                  Ready-to-publish count unavailable: packaged values require review against the
                  current source.
                </p>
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
                  disabled={checking || checkingContentId != null}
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
  const [error, setError] = useState<string | null>(null);

  const check = useCallback(async () => {
    setChecking(true);
    setError(null);
    try {
      setPlan(await fetchLocalizationSynchronizationPlan());
      setCheckedLanguages({});
    } catch {
      setError(
        "Could not check synchronization status. Try again. Previous results, if shown, have not been refreshed.",
      );
    } finally {
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    void check();
  }, [check]);

  async function checkContent(languageId: string) {
    setCheckingContentId(languageId);
    setError(null);
    try {
      const report = await fetchLocalizationSynchronizationPlan(languageId);
      if (
        plan &&
        (report.source.revision !== plan.source.revision ||
          report.parity.checkout !== plan.parity.checkout)
      ) {
        setError(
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
      setError("Could not check civic content coverage for this language. Try again.");
    } finally {
      setCheckingContentId(null);
    }
  }

  return (
    <section className="admin-languages__group" aria-labelledby="localization-center-title">
      <h2 className="admin-languages__group-title" id="localization-center-title">
        Localization Center
      </h2>
      <p className="hu-caption">
        Read-only checks. No translations, publications, or background jobs are started here.
      </p>
      <div>
        <button
          type="button"
          className="hu-button hu-button--secondary"
          disabled={checking || checkingContentId != null}
          onClick={() => void check()}
        >
          {checking ? "Checking synchronization status…" : "Check synchronization status"}
        </button>
      </div>
      {error ? (
        <p role="alert" className="hu-caption">
          {error}
        </p>
      ) : null}
      {plan ? (
        <LocalizationCenterReport
          plan={plan}
          checkedLanguages={checkedLanguages}
          checking={checking}
          checkingContentId={checkingContentId}
          onCheckContent={(languageId) => void checkContent(languageId)}
        />
      ) : null}
    </section>
  );
}
