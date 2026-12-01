"use client";

import { useState } from "react";

import { Button } from "../../../design-system/components/Button";
import { StatusBanner } from "../../../design-system/components/StatusBanner";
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
    <details
      className="admin-languages__content-translations"
      onToggle={(event) => {
        if (event.currentTarget.open && !options && !loadingOptions) {
          void loadOptions();
        }
      }}
    >
      <summary>Content translations</summary>
      <p className="hu-caption">
        Check is read-only and describes the next batch of 25 records that still
        need recovery. Update continues through that same language and content type,
        25 records at a time, and skips records that are already current or pending.
        Queued work is not a completed translation.
      </p>
      {loadingOptions ? <p className="hu-caption">Loading languages and content types.</p> : null}
      {optionsError ? <StatusBanner title="Content translations" message={optionsError} /> : null}
      {options ? (
        <div className="admin-languages__content-translations-controls">
          <label>
            Language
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
          <label>
            Content type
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
          <Button type="button" variant="secondary" onClick={() => void onCheck()} disabled={checking || updating}>
            {checking ? "Checking…" : "Check content translations"}
          </Button>
        </div>
      ) : null}
      <p className="hu-caption">
        Content translation freeze: {frozen ? "on" : "off"}.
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
          <ul className="hu-caption">
            <li>Current translations: {check.classification.current}</li>
            <li>Missing: {check.classification.missing}</li>
            <li>Stale: {check.classification.stale}</li>
            <li>Invalid or incomplete: {check.classification.invalid}</li>
            <li>Failed: {check.classification.failed}</li>
            <li>Pending: {check.classification.pending}</li>
            <li>Eligible recovery records: {check.eligibleRecoveryRecords}</li>
          </ul>
          <p className="hu-caption">
            Update will queue recovery for {localeLabel} and {kindLabel}. Each pass
            stays within 25 records. The selection is not expanded.
            {check.workRemains
              ? " Further eligible records remain after this batch."
              : ""}
          </p>
          <Button
            type="button"
            variant="primary"
            onClick={() => void onUpdate()}
            disabled={!planReady || updating || checking || frozen}
          >
            {updating ? "Queuing…" : "Update content translations"}
          </Button>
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
  );
}
