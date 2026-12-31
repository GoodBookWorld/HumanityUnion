"use client";

import type {
  LocalizationLanguagePlan,
  LocalizationPreparedPublicationPlan,
  LocalizationSynchronizationPlan,
  LocalizationTranslationOperationCounts,
} from "@hu/types";
import React, { useCallback, useEffect, useRef, useState } from "react";

import {
  approveAdminLocalizationBulkReview,
  approveAdminLocalizationReviewBatch,
  fetchAdminLanguageContentLocalizationStatus,
  fetchLocalizationSynchronizationPlan,
  prepareAdminLocalizationWithGemini,
  publishAdminPreparedLocalization,
} from "../admin-languages-api";
import {
  canCheckContent,
  contentCheckIsStale,
  invalidateContentChecks,
  reconcileContentChecks,
  sameContentLocale,
  type ContentCheckAction,
  type ContentChecks,
} from "../localization-content-check";
import {
  preparedPublicationDecision,
  runPreparedLocalization,
  summarizeLocalization,
  type LocalizationRun,
} from "../localization-synchronization-run";
import {
  contentCheckLabel,
  LocalizationContentDiagnostics,
} from "./LocalizationContentDiagnostics";
import type { RunLocalizationRequest } from "./LocalizationContentRecovery";
import { LocalizationBulkReview } from "./LocalizationBulkReview";
import { LocalizationGeminiPreparationPanel } from "./LocalizationGeminiPreparationPanel";
import { LocalizationGroupedRecovery } from "./LocalizationGroupedRecovery";
import {
  LocalizationTranslationReview,
  reviewApprovalToken,
} from "./LocalizationTranslationReview";
import { LOCALIZATION_PRICING_SAVED_EVENT } from "../admin-languages-sections";

const healthLabel = {
  up_to_date: "UI translations are up to date",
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
  if (counts.missing + counts.invalid > 0) return "missing or invalid translations";
  if (counts.stale > 0) return "outdated translations";
  if (counts.unverified > 0) return "historical unverified translations preserved";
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
  languageNeutral: "language-neutral candidates",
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
    languageNeutral: 0,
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
      <details className="hu-caption">
        <summary>Preparation evidence</summary>
        <p>
          Preparation evidence revision:{" "}
          <bdi>
            <code>{prepared.evidenceRevision}</code>
          </bdi>
          .
        </p>
      </details>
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
  const historicalOnly = ({ language, decision }: (typeof summary.rows)[number]) => {
    const counts = language.catalog.counts;
    return (
      decision.state === "review" &&
      counts != null &&
      counts.missing + counts.stale + counts.invalid === 0 &&
      (language.catalog.preparedPublication?.reviewCount ?? 0) === 0 &&
      counts.unverified > 0
    );
  };
  const actionableRows = summary.rows.filter((row) => row.decision.state !== "skipped" && !historicalOnly(row));
  const blockedByReason = new Map<string, string[]>();
  for (const { language, decision } of actionableRows) {
    if (decision.state !== "blocked") continue;
    const reason = decision.reasons[0] ?? "Publication is blocked.";
    blockedByReason.set(reason, [...(blockedByReason.get(reason) ?? []), language.englishName]);
  }
  const actionableReview = actionableRows.filter(({ decision }) => decision.state === "review").length;
  return (
    <>
      <p role="status" className="hu-caption" id="localization-issues">
        <strong>
          {summary.missing + summary.stale + summary.invalid > 0 || summary.eligibleLocales > 0 || summary.blockedLocales > 0 || actionableReview > 0
            ? healthLabel.attention
            : summary.unmeasured > 0 || summary.unverified > 0 || plan.health === "undetermined"
              ? healthLabel.undetermined
              : healthLabel.up_to_date}
        </strong>
        {" · "}
        {summary.rows.length} active {summary.rows.length === 1 ? "language" : "languages"}
        {" · "}
        Last status check {localDate(plan.checkedAt)}
      </p>
      <h3 className="hu-caption">UI translations</h3>
      {summary.unmeasured < summary.rows.length ? (
        <p className="hu-caption">
          {summary.unmeasured > 0 ? "Measured: " : ""}
          {summary.missing} missing · {summary.stale} outdated · {summary.invalid} invalid · {summary.eligible} ready to publish
        </p>
      ) : null}
      {summary.unverified > 0 ? (
        <p className="hu-caption">
          {summary.unverified} historical unverified translations are preserved. They are not missing or outdated.
        </p>
      ) : null}
      <p className="hu-caption">
        Civic content: {summary.rows.filter(({ language }) => language.content.status === "not_checked").length} languages not checked.
        Content checks run only when requested.
      </p>
      {summary.activationAttention > 0 ? (
        <p className="hu-caption">
          {summary.activationAttention} languages have last recorded activation notices. A persisted status is not proof of active processing.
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
      {summary.blockedLocales > 0 || actionableReview > 0 ? (
        <details className="localization-center__language">
          <summary>
            {actionableRows.length} affected languages · {summary.blockedLocales} blocked ·{" "}
            {actionableReview} need review
          </summary>
          <ul className="localization-center__list">
            {actionableRows.map(({ language, decision }) => (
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
      {summary.stale + summary.invalid > 0 ? (
        <p className="hu-caption">
          {supportsReview
            ? "Synchronization does not change outdated or invalid translations without an approved review."
            : "Outdated and invalid translations are not replaced by synchronization."}
        </p>
      ) : null}
      {summary.eligibleLocales === 0 ? (
        <p className="hu-caption">Synchronization has no eligible work.</p>
      ) : null}
      <h3 className="hu-caption">Recommended actions</h3>
      <ul className="localization-center__list">
        {summary.eligibleLocales > 0 ? (
          <li className="hu-caption">Synchronize eligible UI translations. This does not call a translation provider.</li>
        ) : (
          <li className="hu-caption">No UI synchronization is eligible until prepared translations are verified.</li>
        )}
        {actionableReview > 0 ? (
          <li className="hu-caption">Review pending UI translation groups before approving them.</li>
        ) : null}
        {summary.rows.some(({ language }) => language.content.status === "not_checked") ? (
          <li className="hu-caption">Check civic content by language when you need CT/PLP evidence. Checks are not started on page load.</li>
        ) : null}
        {summary.unverified > 0 ? (
          <li className="hu-caption">Leave historical unverified translations in place unless a separate approved review replaces them.</li>
        ) : null}
      </ul>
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
  const total = run.completedKeys || published.reduce((count, row) => count + row.publication.publishedKeyCount, 0);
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
        {run.remainingApproved > 0 ? ` · ${run.remainingApproved} approved remaining` : ""}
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

export function LocalizationCenterReport({
  plan,
  contentChecks = {},
  checking = false,
  checkingContentId = null,
  run,
  publicationNeedsRefresh = false,
  onCheckContent,
  onPublishPrepared,
  runContentRequest,
  onInvalidateContent,
}: {
  readonly plan: LocalizationSynchronizationPlan;
  readonly contentChecks?: ContentChecks;
  readonly checking?: boolean;
  readonly checkingContentId?: string | null;
  readonly run?: LocalizationRun | null;
  readonly publicationNeedsRefresh?: boolean;
  readonly onCheckContent: (languageId: string, action: ContentCheckAction) => void;
  readonly onPublishPrepared?: (languageId: string) => void;
  readonly runContentRequest?: RunLocalizationRequest;
  readonly onInvalidateContent?: (languageId: string) => void;
}) {
  const busy = checking || checkingContentId != null || (run != null && run.phase !== "finished");
  const [clockTick, refreshClock] = useState(0);
  const now = Date.now();
  const nextExpiry = Object.values(contentChecks).reduce((next, check) => {
    if (!check.page || contentCheckIsStale(check, now)) return next;
    return Math.min(next, Date.parse(check.page.report.expiresAt));
  }, Infinity);
  useEffect(() => {
    if (!Number.isFinite(nextExpiry)) return;
    const timer = setTimeout(
      () => refreshClock((tick) => tick + 1),
      Math.min(2_147_483_647, Math.max(0, nextExpiry - Date.now())),
    );
    return () => clearTimeout(timer);
  }, [clockTick, nextExpiry]);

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
          const check = contentChecks[languageId];
          const stale = check ? contentCheckIsStale(check, now) : false;
          const issues = language.issues;
          return (
            <details key={languageId} className="localization-center__language">
              <summary>
                <strong>{language.englishName}</strong> (<bdi>{language.locale}</bdi>) ·{" "}
                UI catalog: {catalogReadinessLabel(catalog)} · Last recorded activation:{" "}
                {language.activation.status.replaceAll("_", " ")} · Civic content:{" "}
                {contentCheckLabel(language, check, stale)}
              </summary>
              {count && catalog.publication !== "canonical_source" ? (
                <p className="hu-caption">
                  {count.missing} missing, {count.stale} outdated, {count.invalid} invalid ·{" "}
                  {count.unverified} historical unverified translations preserved ·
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
              {issues.some((issue) => issue.type !== "unverified_translations") ? (
                <ul className="localization-center__list">
                  {issues.filter((issue) => issue.type !== "unverified_translations").map((issue) => (
                    <li className="hu-caption" key={`${issue.resource}:${issue.type}`}>
                      <strong>
                        {issue.keyCount == null ? "" : `${issue.keyCount} keys: `}
                        {issue.reason}
                      </strong>{" "}
                      {issue.nextAction}
                      {issue.sampleKeys?.length ? (
                        <details>
                          <summary>Example keys</summary>
                          {issue.sampleKeys.map((key, index) => (
                            <span key={key}>
                              {index > 0 ? ", " : ""}
                              <bdi>
                                <code>{key}</code>
                              </bdi>
                            </span>
                          ))}
                        </details>
                      ) : null}
                    </li>
                  ))}
                </ul>
              ) : null}
              <details className="localization-center__language">
                <summary>Technical catalog details</summary>
                <p className="hu-caption">
                  Catalog writes: {catalogOwnershipLabel(catalog.writeAvailability)}.
                </p>
              </details>
              <LocalizationContentDiagnostics
                language={language}
                check={check}
                stale={stale}
                busy={busy}
                checking={checkingContentId === languageId}
                onCheck={(action) => onCheckContent(languageId, action)}
                runContentRequest={runContentRequest}
                invalidateEvidence={onInvalidateContent ? () => onInvalidateContent(languageId) : undefined}
              />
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
  const [contentChecks, setContentChecks] = useState<ContentChecks>({});
  const [requestingContent, setRequestingContent] = useState(false);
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
    const report = await fetchLocalizationSynchronizationPlan(AbortSignal.timeout(30_000)).catch((error) => {
      if (!signal?.aborted) setContentChecks(invalidateContentChecks);
      throw error;
    });
    if (!signal?.aborted) {
      setPlan(report);
      setContentChecks((previous) => reconcileContentChecks(previous, report));
      setReportWarning(null);
      setPreparationNotice(null);
    }
    return report;
  }, []);

  const check = useCallback(async () => {
    if (requestInFlight.current) return;
    requestInFlight.current = true;
    setChecking(true);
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
    const refreshAfterPricing = () => {
      void check();
    };
    window.addEventListener(LOCALIZATION_PRICING_SAVED_EVENT, refreshAfterPricing);
    return () => {
      mutationController.current?.abort();
      window.removeEventListener(LOCALIZATION_PRICING_SAVED_EVENT, refreshAfterPricing);
    };
  }, [check]);

  async function checkContent(languageId: string, action: ContentCheckAction) {
    if (requestInFlight.current || !plan) return;
    const language = plan.languages.find((item) => item.languageId === languageId);
    if (!language || !canCheckContent(language)) return;
    const previousCheck = contentChecks[languageId];
    const previousPage = previousCheck?.page;
    const cursor = action === "next" ? previousPage?.report.nextCursor : undefined;
    if (action === "next" && (cursor == null || !previousCheck || contentCheckIsStale(previousCheck, Date.now()))) {
      return;
    }

    requestInFlight.current = true;
    setCheckingContentId(languageId);
    try {
      const report = await fetchAdminLanguageContentLocalizationStatus(languageId, {
        cursor: cursor ?? undefined,
        refresh: action === "recheck" ? true : undefined,
        signal: AbortSignal.timeout(30_000),
      });
      const checkedAt = Date.parse(report?.checkedAt ?? "");
      const expiresAt = Date.parse(report?.expiresAt ?? "");
      if (
        !report ||
        typeof report.locale !== "string" ||
        !sameContentLocale(report.locale, language.locale) ||
        !Number.isFinite(checkedAt) ||
        !Number.isFinite(expiresAt) ||
        expiresAt <= checkedAt ||
        (report.nextCursor !== null && (typeof report.nextCursor !== "string" || !report.nextCursor)) ||
        !report.activation ||
        !Array.isArray(report.owners) ||
        !Array.isArray(report.entries)
      ) {
        throw new Error("Missing civic content status evidence");
      }
      setContentChecks((previous) => reconcileContentChecks({
        ...previous,
        [languageId]: {
          locale: language.locale,
          page: { report, number: action === "next" ? (previousPage?.number ?? 0) + 1 : 1 },
        },
      }, plan));
    } catch {
      setContentChecks((previous) => ({
        ...previous,
        [languageId]: { ...previous[languageId], locale: language.locale, failed: true },
      }));
    } finally {
      requestInFlight.current = false;
      setCheckingContentId(null);
    }
  }

  function invalidateLanguageContent(languageId: string) {
    setContentChecks((previous) => {
      const check = previous[languageId];
      return check && !check.invalidated
        ? { ...previous, [languageId]: { ...check, invalidated: true } }
        : previous;
    });
  }

  const runContentRequest: RunLocalizationRequest = async (operation) => {
    if (requestInFlight.current) return;
    requestInFlight.current = true;
    const controller = new AbortController();
    mutationController.current = controller;
    setRequestingContent(true);
    try {
      await operation(controller.signal);
    } finally {
      requestInFlight.current = false;
      mutationController.current = null;
      setRequestingContent(false);
    }
  };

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

  async function approveBulkReview(token: string, confirmLanguageNeutral: boolean) {
    if (requestInFlight.current || reportWarning || !plan || plan.reviewUnavailable) return;
    if (plan.bulkReview?.reviewToken !== token) return;

    requestInFlight.current = true;
    const controller = new AbortController();
    mutationController.current = controller;
    setApproving(true);
    setReviewNotice(null);
    try {
      await approveAdminLocalizationBulkReview(
        token,
        confirmLanguageNeutral,
        AbortSignal.timeout(120_000),
      ).catch(() => undefined);
      if (controller.signal.aborted) return;
      const report = await refreshReport(controller.signal);
      if (controller.signal.aborted) return;
      if (!report.bulkReview?.reviewToken) {
        setReviewNotice({
          ok: true,
          message:
            "The latest report shows the reviewed eligible set is approved. Synchronize separately to apply eligible changes.",
        });
      } else {
        setReviewNotice({
          ok: false,
          message: "The latest report did not confirm bulk approval. Check the current review status before retrying.",
        });
      }
    } catch {
      if (!controller.signal.aborted) {
        setReportWarning(
          "Could not verify bulk review status. Check synchronization status before approving or publishing.",
        );
      }
    } finally {
      requestInFlight.current = false;
      mutationController.current = null;
      setApproving(false);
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
  const busy = checking || checkingContentId != null || running || approving || preparing || requestingContent;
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
        {running ? (
          <button
            type="button"
            className="hu-button hu-button--secondary"
            onClick={() => mutationController.current?.abort()}
          >
            Stop synchronization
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
          {plan.geminiPreparation &&
          (plan.geminiPreparation.offer ||
            !["idle", "unavailable"].includes(plan.geminiPreparation.status)) ? (
            <LocalizationGeminiPreparationPanel
              preparation={plan.geminiPreparation}
              busy={busy || reportWarning != null}
              preparing={preparing}
              onPrepare={prepareWithGemini}
            />
          ) : null}
          {preparationNotice ? (
            <p role="status" className="hu-caption">{preparationNotice}</p>
          ) : null}
          {plan.bulkReview ? (
            <LocalizationBulkReview
              plan={plan.bulkReview}
              batches={reviewBatches ?? []}
              busy={busy || reportWarning != null}
              onApprove={(token, confirmLanguageNeutral) =>
                void approveBulkReview(token, confirmLanguageNeutral)
              }
              onApproveGroup={(id, token) => void approveReview(id, token)}
            />
          ) : (
            <LocalizationTranslationReview
              batches={reviewBatches}
              unavailable={plan.reviewUnavailable}
              busy={busy || reportWarning != null}
              onApprove={(id, token) => void approveReview(id, token)}
            />
          )}
          {plan.bulkReview ? (
            <details className="localization-center__language">
              <summary>Completed review history and technical evidence</summary>
              <LocalizationTranslationReview
                batches={reviewBatches?.filter((batch) => batch.state === "completed" || batch.state === "approved")}
                unavailable={plan.reviewUnavailable}
                busy={busy || reportWarning != null}
                onApprove={(id, token) => void approveReview(id, token)}
                compact
              />
            </details>
          ) : null}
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
            Published Localized Presentation. Check civic content by language below without calling a
            translation provider.
          </p>
        </>
      ) : null}
      {plan ? (
        <LocalizationGroupedRecovery
          languages={plan.languages}
          busy={checking || approving || preparing || requestingContent || checkingContentId != null}
          onInvalidateLanguages={(languageIds) => {
            for (const languageId of languageIds) invalidateLanguageContent(languageId);
          }}
        />
      ) : null}
      {plan ? (
        <LocalizationCenterReport
          plan={plan}
          contentChecks={contentChecks}
          checking={checking || approving || preparing || requestingContent}
          checkingContentId={checkingContentId}
          run={run}
          publicationNeedsRefresh={reportWarning != null}
          onCheckContent={(languageId, action) => void checkContent(languageId, action)}
          onPublishPrepared={(languageId) => void synchronize(languageId)}
          runContentRequest={runContentRequest}
          onInvalidateContent={invalidateLanguageContent}
        />
      ) : null}
    </section>
  );
}
