"use client";

import type {
  LocalizationLanguagePlan,
  LocalizationPreparedPublicationPlan,
  LocalizationSynchronizationPlan,
  LocalizationTranslationOperationCounts,
} from "@hu/types";
import React, { useCallback, useEffect, useRef, useState } from "react";

import {
  approveAdminLocalizationReviewBatch,
  fetchLocalizationSynchronizationPlan,
  prepareAdminLocalizationWithGemini,
  publishAdminPreparedLocalization,
} from "../admin-languages-api";
import {
  preparedPublicationDecision,
  runPreparedLocalization,
  summarizeLocalization,
  type LocalizationRun,
} from "../localization-synchronization-run";
import { LocalizationGeminiPreparationPanel } from "./LocalizationGeminiPreparationPanel";
import { LocalizationGeminiPricingSettings } from "./LocalizationGeminiPricingSettings";
import {
  LocalizationTranslationReview,
  reviewApprovalToken,
} from "./LocalizationTranslationReview";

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

function catalogReadinessLabel({ publication, counts }: LocalizationLanguagePlan["catalog"]) {
  if (publication === "missing") return "not published";
  if (counts == null) return "not verified";
  if (publication === "canonical_source") return "canonical English";
  if (counts.missing + counts.invalid > 0) return "coverage gaps";
  if (counts.stale + counts.unverified > 0) return "source review needed";
  return "current in checked scope";
}

function catalogOwnershipLabel(writes: LocalizationLanguagePlan["catalog"]["writeAvailability"]) {
  switch (writes?.state) {
    case "available": return writes.mode === "legacy" ? "legacy gate open" : "available";
    case "activation_owned": return "owned by activation";
    case "activation_blocked": return "blocked by legacy activation gate";
    case "unknown": return "unknown";
    case "frozen": return "frozen";
    case "not_applicable": return "not applicable";
    default: return "not reported";
  }
}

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

type RuntimeDiscovery = NonNullable<LocalizationSynchronizationPlan["runtimeDiscovery"]>;
type DiscoveryCounts = RuntimeDiscovery["languages"][number]["counts"];

const discoveryCountLabels = {
  ready: "ready to synchronize",
  confirm: "to review for confirmation",
  replace: "to review for replacement",
  packaged: "packaged candidates",
  needsPreparation: "need preparation",
  blocked: "blocked",
  historical: "historical (unchanged)",
} satisfies Record<keyof DiscoveryCounts, string>;

const discoveryCountKeys = Object.keys(discoveryCountLabels) as (keyof DiscoveryCounts)[];

const discoveryBaselineLabel = {
  ready: "The discovery baseline is ready.",
  unregistered:
    "The discovery baseline isn’t registered yet. The API registers it automatically at startup.",
  unavailable: "The discovery baseline is unavailable.",
  mismatch: "The running catalog does not match the registered discovery baseline.",
} satisfies Record<RuntimeDiscovery["baseline"], string>;

function formatDiscoveryCounts(counts: DiscoveryCounts) {
  return discoveryCountKeys.map((key) => `${counts[key]} ${discoveryCountLabels[key]}`).join(" · ");
}

export function LocalizationRuntimeDiscovery({
  report,
  languages,
  hasDiscoveredReviews,
}: {
  readonly report?: RuntimeDiscovery;
  readonly languages: readonly LocalizationLanguagePlan[];
  readonly hasDiscoveredReviews: boolean;
}) {
  if (!report) return null;

  const totals: Record<keyof DiscoveryCounts, number> = {
    ready: 0,
    confirm: 0,
    replace: 0,
    packaged: 0,
    needsPreparation: 0,
    blocked: 0,
    historical: 0,
  };
  for (const { counts } of report.languages) {
    for (const key of discoveryCountKeys) totals[key] += counts[key];
  }
  const nameByLocale = new Map(languages.map(({ locale, englishName }) => [locale, englishName]));

  return (
    <section className="localization-center__language" aria-labelledby="localization-discovery-title">
      <h3 className="hu-caption" id="localization-discovery-title">
        Automatic UI translation discovery
      </h3>
      <p className="hu-caption">{discoveryBaselineLabel[report.baseline]}</p>
      {report.languages.length > 0 ? (
        <>
          <p className="hu-caption">{formatDiscoveryCounts(totals)}.</p>
          <details>
            <summary>Discovery counts by language</summary>
            <ul className="localization-center__list">
              {report.languages.map(({ locale, counts }) => (
                <li className="hu-caption" key={locale}>
                  <strong>{nameByLocale.get(locale) ?? <bdi>{locale}</bdi>}:</strong>{" "}
                  {formatDiscoveryCounts(counts)}.
                </li>
              ))}
            </ul>
          </details>
        </>
      ) : report.baseline === "ready" ? (
        <p className="hu-caption">No automatic discoveries to report.</p>
      ) : null}
      <p className="hu-caption">
        Discovery does not change translations or call a translation provider.
        {hasDiscoveredReviews
          ? " Approving an automatically discovered group below saves the reviewed entries for synchronization."
          : ""}
      </p>
      {report.catalogIdentity !== null ? (
        <details>
          <summary>Technical evidence</summary>
          <p className="hu-caption">
            Catalog identity:{" "}
            <bdi>
              <code>{report.catalogIdentity}</code>
            </bdi>
          </p>
        </details>
      ) : null}
    </section>
  );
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
        Prepared translations ({prepared.totalKeyCount} keys): {prepared.eligibleCount} eligible to
        publish, {prepared.reviewCount} need review, {prepared.alreadyPublishedCount} already
        published.
      </p>
      {prepared.operationCounts ? (
        <p className="hu-caption">
          Planned: {prepared.operationCounts.inserted} to insert ·{" "}
          {prepared.operationCounts.confirmed} to confirm · {prepared.operationCounts.replaced} to
          replace.
        </p>
      ) : null}
      <p className="hu-caption">
        Preparation evidence revision:{" "}
        <bdi>
          <code>{prepared.evidenceRevision}</code>
        </bdi>
        .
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

function LocalizationOverview({
  plan,
  summary,
  supportsReview,
}: {
  readonly plan: LocalizationSynchronizationPlan;
  readonly summary: ReturnType<typeof summarizeLocalization>;
  readonly supportsReview: boolean;
}) {
  const affected = summary.rows.filter(({ decision }) => decision.state !== "skipped");
  const blockedByReason = new Map<string, string[]>();
  for (const { language, decision } of affected) {
    if (decision.state !== "blocked") continue;
    const reason = decision.reasons[0] ?? "Publication is blocked.";
    blockedByReason.set(reason, [...(blockedByReason.get(reason) ?? []), language.englishName]);
  }
  return (
    <>
      <p role="status" className="hu-caption">
        <strong>
          {
            healthLabel[
              summary.needsFollowUp && plan.health === "up_to_date" ? "attention" : plan.health
            ]
          }
        </strong>
        {" · "}
        {summary.rows.length} active languages
      </p>
      <h3 className="hu-caption">UI translations</h3>
      {summary.unmeasured < summary.rows.length ? (
        <p className="hu-caption">
          {summary.unmeasured > 0 ? "Measured: " : ""}
          {summary.missing} missing · {summary.eligible} eligible to publish · {summary.stale} stale
          · {summary.unverified} unverified
          {summary.invalid ? ` · ${summary.invalid} invalid` : ""}
        </p>
      ) : null}
      {summary.rows.length === 0 ? (
        <p className="hu-caption">No active languages to check.</p>
      ) : null}
      {summary.unmeasured > 0 ? (
        <p className="hu-caption">
          UI counts unavailable for {summary.unmeasured} of {summary.rows.length} active languages.
        </p>
      ) : null}
      {summary.eligibleLocales > 0 ? (
        <p className="hu-caption">
          {supportsReview
            ? "Ready to synchronize prepared UI translations for "
            : "Ready to publish missing translations for "}
          {summary.rows
            .filter(({ decision }) => decision.state === "eligible")
            .map(({ language }) => language.englishName)
            .join(", ")}
          .
        </p>
      ) : null}
      {plan.parity.checkout === "mismatch" ? (
        <p className="hu-caption">
          Some packaged catalogs don’t match WEB. Affected catalogs require a corrected release.
        </p>
      ) : null}
      {blockedByReason.size > 0 ? (
        <ul className="localization-center__list">
          {[...blockedByReason].slice(0, 3).map(([reason, languages]) => (
            <li className="hu-caption" key={reason}>
              <strong>{languages.join(", ")}:</strong> {reason}
            </li>
          ))}
        </ul>
      ) : null}
      {summary.blockedLocales > 0 || summary.reviewLocales > 0 ? (
        <details className="localization-center__language">
          <summary>
            {affected.length} affected languages · {summary.blockedLocales} blocked ·{" "}
            {summary.reviewLocales} need review
          </summary>
          <ul className="localization-center__list">
            {affected.map(({ language, decision }) => (
              <li key={language.languageId} className="hu-caption">
                <strong>{language.englishName}:</strong>{" "}
                {decision.state === "eligible"
                  ? `${decision.count} prepared translations ready to publish.`
                  : decision.reasons.join(" ")}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      {summary.stale + summary.unverified + summary.invalid > 0 ? (
        <p className="hu-caption">
          {supportsReview
            ? "Synchronization does not change stale, unverified, or invalid translations without an approved review."
            : "Stale, unverified, and invalid translations are not replaced by synchronization."}
        </p>
      ) : null}
    </>
  );
}

function formatActualOperationCounts({
  inserted,
  confirmed,
  replaced,
}: LocalizationTranslationOperationCounts) {
  return `${inserted} inserted · ${confirmed} confirmed · ${replaced} replaced`;
}

export function LocalizationRunReport({ run }: { readonly run: LocalizationRun }) {
  const published = run.rows.filter((row) => row.state === "published");
  const unresolved = run.rows.filter(
    ({ state }) => state === "failed" || state === "conflict" || state === "not_attempted",
  );
  const active = run.rows.find(({ state }) => state === "publishing");
  const queued = run.rows.filter(({ state }) => state === "queued").length;
  const total = published.reduce((count, row) => count + row.publication.publishedKeyCount, 0);
  const operations = { inserted: 0, confirmed: 0, replaced: 0 };
  let withOperationCounts = 0;
  for (const { publication } of published) {
    if (!publication.operationCounts) continue;
    withOperationCounts += 1;
    operations.inserted += publication.operationCounts.inserted;
    operations.confirmed += publication.operationCounts.confirmed;
    operations.replaced += publication.operationCounts.replaced;
  }
  const withoutOperationCounts = published.length - withOperationCounts;
  const totalLabel = withOperationCounts > 0 ? "translation operation" : "translation";
  const outcomes = [
    ["skipped", "skipped"],
    ["blocked", "blocked"],
    ["failed", "failed"],
    ["review", "need review"],
    ["conflict", "plan changed"],
    ["not_attempted", "not attempted"],
  ] as const;
  const localeOutcomes = outcomes.flatMap(([state, label]) => {
    const count = run.rows.filter((row) => row.state === state).length;
    return count ? [`${count} ${label}`] : [];
  });
  return (
    <div>
      <p role="status" className="hu-caption">
        {run.phase === "publishing"
          ? active
            ? `Publishing for ${active.englishName}… `
            : "Preparing synchronization… "
          : run.phase === "refreshing"
            ? "Checking remaining work… "
            : run.needsFollowUp
              ? "Synchronization finished — follow-up required. "
              : "Synchronization complete. "}
        {published.length} {published.length === 1 ? "language" : "languages"} published · {total}{" "}
        {totalLabel}{total === 1 ? "" : "s"}
        {unresolved.length > 0 ? ` · ${unresolved.length} not completed` : ""}
        {queued > 0 ? ` · ${queued} waiting` : ""}.
      </p>
      {withOperationCounts > 0 ? (
        <p className="hu-caption">
          {formatActualOperationCounts(operations)}
          {withoutOperationCounts > 0
            ? ` · Breakdown unavailable for ${withoutOperationCounts} ${withoutOperationCounts === 1 ? "language" : "languages"}`
            : ""}
          .
        </p>
      ) : null}
      {localeOutcomes.length > 0 ? (
        <p className="hu-caption">Languages: {localeOutcomes.join(" · ")}.</p>
      ) : null}
      {unresolved.length > 0 ? (
        <ul className="localization-center__list">
          {unresolved.map((row) => (
            <li className="hu-caption" key={row.languageId}>
              <strong>{row.englishName}:</strong> {"reasons" in row ? row.reasons.join(" ") : ""}
            </li>
          ))}
        </ul>
      ) : null}
      <details className="localization-center__language">
        <summary>Synchronization results by language</summary>
        <ul className="localization-center__list">
          {run.rows.map((row) => (
            <li className="hu-caption" key={row.languageId}>
              <strong>{row.englishName}</strong> (<bdi>{row.locale}</bdi>):{" "}
              {row.state === "published" ? (
                <>
                  Published {row.publication.publishedKeyCount} · Revision{" "}
                  {row.publication.previousRevision} → {row.publication.publishedRevision}
                  {row.publication.operationCounts
                    ? ` · ${formatActualOperationCounts(row.publication.operationCounts)}`
                    : ""}
                  {row.publication.reviewCount > 0
                    ? ` · ${row.publication.reviewCount} prepared-batch keys still need review`
                    : ""}
                </>
              ) : (
                <>
                  {row.state.replaceAll("_", " ")}. {"reasons" in row ? row.reasons.join(" ") : ""}
                </>
              )}
            </li>
          ))}
        </ul>
      </details>
    </div>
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
      <p className="hu-caption">
        Content Translation / Published Localized Presentation: {contentLabel[content.status]}.
      </p>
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
  run,
  publicationNeedsRefresh = false,
  onCheckContent,
  onPublishPrepared,
}: {
  readonly plan: LocalizationSynchronizationPlan;
  readonly checkedLanguages?: Readonly<Record<string, LocalizationLanguagePlan>>;
  readonly checking?: boolean;
  readonly checkingContentId?: string | null;
  readonly run?: LocalizationRun | null;
  readonly publicationNeedsRefresh?: boolean;
  readonly onCheckContent: (languageId: string) => void;
  readonly onPublishPrepared?: (languageId: string) => void;
}) {
  const busy = checking || checkingContentId != null || (run != null && run.phase !== "finished");
  return (
    <details className="localization-center__language">
      <summary>Language details and diagnostics</summary>
      <p className="hu-caption">
        Checked {localDate(plan.checkedAt)} · Source revision:{" "}
        {plan.source.revision ? (
          <bdi>
            <code>{plan.source.revision}</code>
          </bdi>
        ) : (
          "unavailable"
        )}
        .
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
      {plan.languages.length === 0 ? (
        <p className="hu-caption">No active languages were available to check.</p>
      ) : null}
      <div className="localization-center__languages">
        {plan.languages.map((language) => {
          const { catalog, languageId } = language;
          const count = catalog.counts;
          const prepared = catalog.preparedPublication;
          const decision = preparedPublicationDecision(language);
          const detail = checkedLanguages[languageId] ?? language;
          const issues = [
            ...language.issues.filter(({ resource }) => resource === "ui_catalog"),
            ...detail.issues.filter(({ resource }) => resource !== "ui_catalog"),
          ];
          return (
            <details key={languageId} className="localization-center__language">
              <summary>
                <strong>{language.englishName}</strong> (<bdi>{language.locale}</bdi>) ·{" "}
                UI catalog: {catalogReadinessLabel(catalog)} · Catalog writes:{" "}
                {catalogOwnershipLabel(catalog.writeAvailability)} · Activation:{" "}
                {detail.activation.status.replaceAll("_", " ")}
              </summary>
              {count && catalog.publication !== "canonical_source" ? (
                <p className="hu-caption">
                  {count.missing} missing, {count.stale} stale, {count.unverified} unverified ·
                  Unverified packaged candidates: {count.packagedCandidates}
                </p>
              ) : null}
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
                  publishing={
                    run?.rows.some(
                      (row) => row.languageId === languageId && row.state === "publishing",
                    ) ?? false
                  }
                  onPublish={
                    decision.state === "eligible" && onPublishPrepared
                      ? () => onPublishPrepared(languageId)
                      : undefined
                  }
                />
              ) : null}
              {issues.length ? (
                <ul className="localization-center__list">
                  {issues.map((issue) => (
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
              <h3 className="hu-caption">Activation and CT/PLP diagnostics</h3>
              <ContentSummary language={detail} />
              {!["disabled", "frozen", "not_applicable"].includes(detail.content.status) ? (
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
    </details>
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
  const [approving, setApproving] = useState(false);
  const [reviewNotice, setReviewNotice] = useState<{ ok: boolean; message: string } | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [preparationNotice, setPreparationNotice] = useState<string | null>(null);
  const [run, setRun] = useState<LocalizationRun | null>(null);
  // State disables controls after rendering; this also guards clicks before that render.
  const requestInFlight = useRef(false);
  const mutationController = useRef<AbortController | null>(null);

  const refreshReport = useCallback(async (signal?: AbortSignal) => {
    const report = await fetchLocalizationSynchronizationPlan(
      undefined,
      AbortSignal.timeout(30_000),
    );
    if (!signal?.aborted) {
      setPlan(report);
      setCheckedLanguages({});
      setReportWarning(null);
      setPreparationNotice(null);
    }
    return report;
  }, []);

  const check = useCallback(async () => {
    if (requestInFlight.current) return;
    requestInFlight.current = true;
    setChecking(true);
    setContentError(null);
    setReviewNotice(null);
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
    return () => mutationController.current?.abort();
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

  async function synchronize(languageId?: string) {
    if (requestInFlight.current || reportWarning || !plan) return;
    if (
      !plan.languages.some(
        (language) =>
          (!languageId || language.languageId === languageId) &&
          preparedPublicationDecision(language).state === "eligible",
      )
    )
      return;
    requestInFlight.current = true;
    const controller = new AbortController();
    mutationController.current = controller;
    setContentError(null);
    setReviewNotice(null);
    try {
      const completed = await runPreparedLocalization({
        plan,
        languageId,
        publish: (id, token) =>
          publishAdminPreparedLocalization(id, token, AbortSignal.timeout(30_000)),
        refresh: () => refreshReport(controller.signal),
        onProgress: setRun,
        shouldContinue: () => !controller.signal.aborted,
      });
      if (!completed.refreshed && !controller.signal.aborted) {
        setReportWarning(
          "The report could not be refreshed. Confirmed results are shown below. Check synchronization status before retrying.",
        );
      }
    } finally {
      requestInFlight.current = false;
      mutationController.current = null;
    }
  }

  async function approveReview(batchId: string, token: string) {
    if (requestInFlight.current || reportWarning || !plan || plan.reviewUnavailable) return;
    const batch = plan.reviewBatches?.find(({ id }) => id === batchId);
    if (!batch || reviewApprovalToken(batch) !== token) return;

    requestInFlight.current = true;
    const controller = new AbortController();
    mutationController.current = controller;
    setApproving(true);
    setReviewNotice(null);
    setContentError(null);
    try {
      // Even if the POST response is lost, only the next report can confirm the outcome.
      await approveAdminLocalizationReviewBatch(batchId, token, AbortSignal.timeout(30_000)).catch(
        () => undefined,
      );
      if (controller.signal.aborted) return;
      const report = await refreshReport(controller.signal);
      if (controller.signal.aborted) return;
      const state = report.reviewBatches?.find(({ id }) => id === batchId)?.state;
      if (state === "approved" || state === "completed") {
        setReviewNotice({
          ok: true,
          message:
            state === "approved"
              ? "The latest report shows this group is approved. Synchronize separately to apply eligible changes."
              : "The latest report shows this group is completed.",
        });
      } else {
        setReviewNotice({
          ok: false,
          message: "The latest report did not confirm approval. Check this group’s current status before retrying.",
        });
      }
    } catch {
      if (!controller.signal.aborted) {
        setReportWarning(
          "Could not verify the review group’s status. Check synchronization status before approving or publishing.",
        );
      }
    } finally {
      requestInFlight.current = false;
      mutationController.current = null;
      setApproving(false);
    }
  }

  async function prepareWithGemini(token: string, acceptEstimatedAllowance?: true) {
    if (requestInFlight.current || reportWarning || plan?.geminiPreparation?.offer?.token !== token) {
      return;
    }

    requestInFlight.current = true;
    const controller = new AbortController();
    mutationController.current = controller;
    setPreparing(true);
    setPreparationNotice(null);
    setContentError(null);
    try {
      // The response can be lost after work starts. Only the refreshed plan reports durable state.
      const acknowledged = await prepareAdminLocalizationWithGemini(
        token,
        AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]),
        acceptEstimatedAllowance,
      ).then(() => true, () => false);
      if (controller.signal.aborted) return;
      const report = await refreshReport(controller.signal);
      if (controller.signal.aborted) return;
      const preparation = report.geminiPreparation;
      if (
        !preparation ||
        preparation.status === "idle" ||
        preparation.status === "unavailable" ||
        preparation.offer?.token === token
      ) {
        setPreparationNotice("The latest report did not confirm that Gemini preparation started.");
      } else if (!acknowledged) {
        setPreparationNotice(
          "The request was not acknowledged. The status shown is from the latest report.",
        );
      }
    } catch {
      if (!controller.signal.aborted) {
        setReportWarning(
          "Could not verify Gemini preparation. Check synchronization status before retrying or publishing.",
        );
      }
    } finally {
      requestInFlight.current = false;
      mutationController.current = null;
      setPreparing(false);
    }
  }

  const summary = plan ? summarizeLocalization(plan) : null;
  const running = run != null && run.phase !== "finished";
  const busy = checking || checkingContentId != null || running || approving || preparing;
  const supportsReview =
    plan?.reviewBatches != null ||
    (plan?.languages.some(({ catalog }) => catalog.preparedPublication?.operationCounts != null) ??
      false);
  const reviewBatches = plan?.reviewBatches?.map((batch) =>
    batch.origin === "discovered"
      ? { ...batch, title: `${batch.title} · Automatically discovered` }
      : batch,
  );

  return (
    <section className="admin-languages__group" aria-labelledby="localization-center-title">
      <h2 className="admin-languages__group-title" id="localization-center-title">
        Localization Center
      </h2>
      {plan && summary ? (
        <LocalizationOverview plan={plan} summary={summary} supportsReview={supportsReview} />
      ) : null}
      <div className="localization-center__actions">
        {summary ? (
          <button
            type="button"
            className="hu-button hu-button--primary"
            disabled={busy || reportWarning != null || summary.eligibleLocales === 0}
            onClick={() => void synchronize()}
          >
            {running ? "Synchronizing languages…" : "Synchronize all languages"}
          </button>
        ) : null}
        <button
          type="button"
          className="hu-button hu-button--secondary"
          disabled={busy}
          onClick={() => void check()}
        >
          {checking ? "Checking synchronization status…" : "Check synchronization status"}
        </button>
      </div>
      {summary ? (
        <p className="hu-caption">
          {supportsReview
            ? "Publishes verified missing UI translations and applies approved UI translation reviews. No translation provider calls."
            : "Publishes verified missing UI translations only. No translation provider calls."}
          {running ? " Keep this page open while synchronization runs." : ""}
        </p>
      ) : null}
      {plan ? (
        <>
          <LocalizationRuntimeDiscovery
            report={plan.runtimeDiscovery}
            languages={plan.languages}
            hasDiscoveredReviews={
              plan.reviewBatches?.some(
                (batch) => batch.origin === "discovered" && reviewApprovalToken(batch) != null,
              ) ?? false
            }
          />
          <LocalizationGeminiPreparationPanel
            preparation={plan.geminiPreparation}
            busy={busy || reportWarning != null}
            preparing={preparing}
            onPrepare={prepareWithGemini}
          />
          {preparationNotice ? (
            <p role="status" className="hu-caption">{preparationNotice}</p>
          ) : null}
          <LocalizationTranslationReview
            batches={reviewBatches}
            unavailable={plan.reviewUnavailable}
            busy={busy || reportWarning != null}
            onApprove={(id, token) => void approveReview(id, token)}
          />
        </>
      ) : null}
      {plan?.reviewUnavailable ? <p role="alert" className="hu-caption">{plan.reviewUnavailable}</p> : null}
      {approving || reviewNotice ? (
        <p role={reviewNotice?.ok === false ? "alert" : "status"} className="hu-caption">
          {approving ? "Recording approval and checking group status…" : reviewNotice?.message}
        </p>
      ) : null}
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
      {run ? <LocalizationRunReport run={run} /> : null}
      {summary ? (
        <>
          <h3 className="hu-caption">Language activation and CT/PLP</h3>
          <p className="hu-caption">
            {summary.contentAttention > 0
              ? `${summary.contentAttention} languages have content notices. `
              : ""}
            {summary.activationAttention > 0
              ? `${summary.activationAttention} languages have activation notices. `
              : ""}
            UI synchronization doesn’t change language activation, Content Translation, or
            Published Localized Presentation. See language details below.
          </p>
        </>
      ) : null}
      {plan ? (
        <LocalizationCenterReport
          plan={plan}
          checkedLanguages={checkedLanguages}
          checking={checking || approving || preparing}
          checkingContentId={checkingContentId}
          run={run}
          publicationNeedsRefresh={reportWarning != null}
          onCheckContent={(languageId) => void checkContent(languageId)}
          onPublishPrepared={(languageId) => void synchronize(languageId)}
        />
      ) : null}
      <LocalizationGeminiPricingSettings
        busy={busy}
        onSaved={() => {
          setPlan((previous) => previous?.geminiPreparation?.offer
            ? { ...previous, geminiPreparation: { ...previous.geminiPreparation, offer: undefined } }
            : previous);
          void check();
        }}
      />
    </section>
  );
}
