"use client";

import { useState } from "react";

import { StatusBanner } from "../../../design-system/components/StatusBanner";
import { AdminActionButton, AdminHelpTip } from "./AdminHelpTip";
import { formatAuthFormError } from "../../../lib/api-client";
import {
  checkAdminContentTranslations,
  fetchAdminContentTranslationOptions,
  updateAdminContentTranslations,
  type AdminContentTranslationCheckResult,
  type AdminContentTranslationRecoveryOptions,
  type AdminContentTranslationUpdateResult,
} from "../admin-languages-api";

const CONTENT_TYPE_LABELS: Record<string, string> = {
  initiative: "Initiatives",
  discussion_comment: "Discussion",
  collaborative_analysis: "Collaborative analysis",
  petition: "Petitions",
  improvement_proposal: "Improvement proposals",
  initiative_revision: "Revisions",
  decision_session: "Decision sessions",
  collective_decision: "Collective decisions",
  implementation_commitment: "Implementation commitments",
  implementation_tracking: "Implementation tracking",
  official_response: "Official responses",
  public_impact: "Public impact reports",
  civic_archive: "Civic archive versions",
  blog_post: "Blog",
  civic_media: "Civic media",
  public_news: "Public news",
};

function contentTypeLabel(kind: string): string {
  return CONTENT_TYPE_LABELS[kind] ?? kind;
}

function scopeKey(locale: string, sourceKind: string): string {
  return `${locale}|${sourceKind}`;
}

export function AdminContentTranslationsPanel() {
  const [options, setOptions] = useState<AdminContentTranslationRecoveryOptions | null>(null);
  const [optionsError, setOptionsError] = useState<string | null>(null);
  const [loadingOptions, setLoadingOptions] = useState(false);
  const [locale, setLocale] = useState("all");
  const [sourceKind, setSourceKind] = useState("all");
  const [checking, setChecking] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [check, setCheck] = useState<AdminContentTranslationCheckResult | null>(null);
  const [checkedScope, setCheckedScope] = useState<string | null>(null);
  const [update, setUpdate] = useState<AdminContentTranslationUpdateResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function loadOptions(): Promise<void> {
    setLoadingOptions(true);
    setOptionsError(null);
    try {
      setOptions(await fetchAdminContentTranslationOptions());
    } catch (loadError) {
      setOptionsError(formatAuthFormError(loadError));
    } finally {
      setLoadingOptions(false);
    }
  }

  async function onCheck(): Promise<void> {
    setChecking(true);
    setError(null);
    setUpdate(null);
    try {
      const result = await checkAdminContentTranslations({ locale, sourceKind });
      setCheck(result);
      setCheckedScope(scopeKey(locale, sourceKind));
    } catch (checkError) {
      setError(formatAuthFormError(checkError));
    } finally {
      setChecking(false);
    }
  }

  async function onUpdate(): Promise<void> {
    const languageScope = locale === "all" ? "all eligible languages" : locale;
    const contentScope =
      sourceKind === "all" ? "all registered public content types" : contentTypeLabel(sourceKind);
    const confirmed = window.confirm(
      `Update content translations for ${languageScope} and ${contentScope}.\n\nEach pass queues at most 25 sources.\nOne operation runs at most 20 passes (500 sources).\nQueued work is not a completed translation.\nThis can later incur provider cost.`,
    );
    if (!confirmed) {
      setError("Update content translations cancelled.");
      return;
    }
    setUpdating(true);
    setError(null);
    try {
      const result = await updateAdminContentTranslations({ locale, sourceKind });
      setUpdate(result);
    } catch (updateError) {
      setError(formatAuthFormError(updateError));
    } finally {
      setUpdating(false);
    }
  }

  const planReady = check != null && checkedScope === scopeKey(locale, sourceKind);
  const frozen = update?.frozen ?? check?.frozen ?? options?.frozen ?? false;
  const localeLabel = locale === "all" ? "all eligible languages" : locale;
  const kindLabel = sourceKind === "all" ? "all registered public content types" : contentTypeLabel(sourceKind);

  return (
    <section className="admin-languages__group admin-languages__group--translation">
    <details
      className="admin-languages__content-translations"
      onToggle={(event) => {
        if (event.currentTarget.open && !options && !loadingOptions) {
          void loadOptions();
        }
      }}
    >
      <summary>Legacy content translation check and update</summary>
      <p className="hu-caption">
        This is the legacy broad content update. It is separate from scoped CT/PLP recovery
        in Localization Center. Check is read-only and describes the next batch of 25 records that still
        need recovery. Update continues through that same language and content type,
        25 records at a time, and skips records that are already current or pending.
        Queued work is not a completed translation.
      </p>
      {loadingOptions ? <p className="hu-caption">Loading languages and content types.</p> : null}
      {optionsError ? <StatusBanner title="Content translations" message={optionsError} /> : null}
      {options ? (
        <div className="admin-languages__content-translations-controls">
          <label className="admin-languages__choice">
            Language
            <AdminHelpTip
              label="Content translation language"
              text="Limits the check and update to one eligible language, or to every eligible language. This is not the language picker above."
            />
            <select
              className="admin-panel__input"
              value={locale}
              onChange={(event) => {
                setLocale(event.target.value);
                setUpdate(null);
              }}
            >
              <option value="all">All eligible languages</option>
              {options.availableLocales.map((code) => (
                <option key={code} value={code}>
                  {code}
                </option>
              ))}
            </select>
          </label>
          <label className="admin-languages__choice">
            Content type
            <AdminHelpTip
              label="Content type"
              text="Limits the check and update to one public content type, or to every registered public content type."
            />
            <select
              className="admin-panel__input"
              value={sourceKind}
              onChange={(event) => {
                setSourceKind(event.target.value);
                setUpdate(null);
              }}
            >
              <option value="all">All registered public content types</option>
              {options.availableSourceKinds.map((kind) => (
                <option key={kind} value={kind}>
                  {contentTypeLabel(kind)}
                </option>
              ))}
            </select>
          </label>
          <AdminActionButton
            helpLabel="Check content translations"
            help="Count stored translation coverage for the next eligible sources. This does not queue recovery or call a provider."
            variant="secondary"
            onClick={() => void onCheck()}
            disabled={checking || updating}
          >
            {checking ? "Checking…" : "Check content translations"}
          </AdminActionButton>
        </div>
      ) : null}
      <p className="hu-caption admin-languages__choice">
        Content translation freeze: {frozen ? "on" : "off"}.
        <AdminHelpTip
          label="Content translation freeze"
          text="While freeze is on, Update content translations stays disabled. Check still runs."
        />
      </p>
      {error ? <StatusBanner title="Content translations" message={error} /> : null}
      {check && planReady ? (
        <div className="admin-languages__content-translations-results">
          {check.countsArePartial ? (
            <p className="hu-caption">
              These counts cover the checked records only. They are not corpus totals.
              Discovered records: {check.discoveredRecords}. Checked records: {check.checkedRecords}.
            </p>
          ) : (
            <p className="hu-caption">Checked records: {check.checkedRecords}.</p>
          )}
          <div className="admin-languages__diagnostic-grid">
            <div className="admin-languages__diagnostic-card">
              <h3 className="admin-languages__group-title">Translation coverage</h3>
              <p className="hu-caption">
                These counts are stored source-and-locale translations. They are not recovery attempts.
                {check.coverage?.countsArePartial
                  ? " This check did not cover the whole selected scope."
                  : ""}
              </p>
              <ul className="hu-caption">
                <li>Checked sources: {check.coverage?.checkedSources ?? check.checkedRecords}</li>
                <li>Discovered sources: {check.coverage?.discoveredSources ?? check.discoveredRecords}</li>
                <li>Translation identities: {check.coverage?.identityCount ?? "Unavailable"}</li>
                <li>Current: {check.classification.current}</li>
                <li>Missing: {check.classification.missing}</li>
                <li>Stale: {check.classification.stale}</li>
                <li>Invalid or incomplete: {check.classification.invalid}</li>
                <li>Coverage failed: {check.classification.failed}</li>
                <li>Coverage pending: {check.classification.pending}</li>
                <li>
                  Coverage:{" "}
                  {check.coverage?.coveragePercent == null
                    ? "Unavailable"
                    : `${check.coverage.coveragePercent}% of checked identities`}
                </li>
              </ul>
            </div>
            <div className="admin-languages__diagnostic-card">
              <h3 className="admin-languages__group-title">Recovery execution</h3>
              <p className="hu-caption">
                Latest retained attempt for each checked source. A published attempt does not
                prove that every translation is valid. An invalid translation can still have a
                pending or failed attempt.
              </p>
              <ul className="hu-caption">
                <li>Published attempts: {check.execution?.published ?? "Unavailable"}</li>
                <li>Failed attempts: {check.execution?.failed ?? "Unavailable"}</li>
                <li>Pending attempts: {check.execution?.pending ?? "Unavailable"}</li>
                <li>No attempt: {check.execution?.noAttempt ?? "Unavailable"}</li>
                <li>Outside selected languages: {check.execution?.outsideScope ?? "Unavailable"}</li>
                <li>Locale relationship unavailable: {check.execution?.unspecifiedScope ?? "Unavailable"}</li>
                <li>Pacing deferred: {check.execution?.pacingDeferred ?? "Unavailable"}</li>
              </ul>
            </div>
            <div className="admin-languages__diagnostic-card">
              <h3 className="admin-languages__group-title">Recovery eligibility</h3>
              <p className="hu-caption">
                Eligible sources are records that can be queued. They are not individual translations.
              </p>
              <ul className="hu-caption">
                <li>Eligible sources: {check.eligibility?.eligibleSources ?? check.eligibleRecoveryRecords}</li>
                <li>Excluded while pending: {check.eligibility?.excludedPendingSources ?? "Unavailable"}</li>
                <li>{check.eligibility?.workRemains ?? check.workRemains ? "More eligible sources remain." : "No further eligible sources in the checked batch."}</li>
                <li>Partial check: {(check.eligibility?.countsArePartial ?? check.countsArePartial) ? "yes" : "no"}</li>
                <li>Frozen: {(check.eligibility?.frozen ?? check.frozen) ? "yes" : "no"}</li>
              </ul>
            </div>
          </div>
          <details>
            <summary>Diagnostic details</summary>
            <ul className="hu-caption">
              {(check.coverage?.bySourceKind ?? []).map((row) => (
                <li key={row.sourceKind}>
                  {contentTypeLabel(row.sourceKind)} — current {row.current}, missing {row.missing}, stale {row.stale}, invalid {row.invalid}
                </li>
              ))}
              {(check.coverage?.byLocale ?? []).map((row) => (
                <li key={row.locale}>
                  {row.locale} — current {row.current}, missing {row.missing}, stale {row.stale}, invalid {row.invalid}
                </li>
              ))}
              {(check.coverage?.invalidityReasonCodes ?? []).length === 0 ? (
                <li>Invalidity reason codes: Unavailable</li>
              ) : (
                check.coverage.invalidityReasonCodes.map((row) => (
                  <li key={row.code}>
                    Invalidity {row.code}: {row.count}
                  </li>
                ))
              )}
              {(check.execution?.attempts ?? []).slice(0, 25).map((attempt, index) => (
                <li key={`${attempt.sourceKind}-${attempt.status}-${index}`}>
                  {contentTypeLabel(attempt.sourceKind)} — {attempt.status}
                  {attempt.scopeRelation === "outside" ? ", outside selected languages" : ""}
                  {attempt.scopeRelation === "unspecified" ? ", locale relationship unavailable" : ""}
                  {attempt.attemptAt ? `, ${attempt.attemptAt}` : ""}
                  {attempt.failureReasonCode ? `, ${attempt.failureReasonCode}` : ""}
                  {attempt.pendingAgeMs != null ? `, pending ${Math.round(attempt.pendingAgeMs / 1000)}s` : ""}
                  {attempt.pacingDeferral === "deferred" ? ", pacing deferred" : ""}
                </li>
              ))}
            </ul>
          </details>
          <p className="hu-caption">
            Update will queue recovery for {localeLabel} and {kindLabel}. Each pass
            stays within 25 records. The selection is not expanded.
            {check.workRemains
              ? " Further eligible records remain after this batch."
              : ""}
          </p>
          <AdminActionButton
            helpLabel="Update content translations"
            help="Queue recovery for up to 25 sources per pass and 20 passes. Queued is not completed, and this can later incur provider cost."
            variant="primary"
            onClick={() => void onUpdate()}
            disabled={!planReady || updating || checking || frozen}
          >
            {updating ? "Queuing…" : "Update content translations"}
          </AdminActionButton>
        </div>
      ) : null}
      {update ? (
        <ul className="hu-caption">
          <li>Queued work: {update.queued}</li>
          <li>Already queued: {update.deduped}</li>
          <li>Enqueue failed: {update.enqueueFailed}</li>
          <li>Completed translations: {update.completed}</li>
          <li>Passes: {update.passes}</li>
          <li>{update.workRemains ? "Eligible records remain in this scope." : "No further eligible records in this scope."}</li>
        </ul>
      ) : null}
    </details>
    </section>
  );
}
