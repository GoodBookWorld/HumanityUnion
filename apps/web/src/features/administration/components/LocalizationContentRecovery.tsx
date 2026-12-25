import type {
  LocalizationContentStatus,
  LocalizationContentStatusEntry,
  LocalizationLanguagePlan,
  LocalizationRecoveryIdentity,
  LocalizationRecoveryPreview,
  LocalizationRecoveryRun,
} from "@hu/types";
import React, { useEffect, useState, type ReactNode } from "react";

import {
  fetchAdminLanguageLocalizationRecovery,
  fetchAdminLanguageLocalizationRecoveryActivity,
  previewAdminLanguageLocalizationRecovery,
  startAdminLanguageLocalizationRecovery,
} from "../admin-languages-api";
import { sameContentLocale } from "../localization-content-check";

export type RunLocalizationRequest = (
  operation: (signal: AbortSignal) => Promise<void>,
) => Promise<void>;

export function exactRecoveryIdentity(
  entry: LocalizationContentStatusEntry,
  locale: string,
): LocalizationRecoveryIdentity | null {
  if (
    entry.state !== "gap" ||
    !entry.recoveryCandidate ||
    !entry.version ||
    !sameContentLocale(entry.locale, locale)
  ) return null;

  const { owner, kind, sourceId, version, schemaVersion } = entry;
  return {
    owner, kind, sourceId, version, locale: entry.locale,
    ...(schemaVersion !== undefined ? { schemaVersion } : {}),
  };
}

function sameIdentity(a: LocalizationRecoveryIdentity | undefined, b: LocalizationRecoveryIdentity) {
  return a?.owner === b.owner && a.locale === b.locale && a.kind === b.kind &&
    a.sourceId === b.sourceId && a.version === b.version && a.schemaVersion === b.schemaVersion;
}

const previewLabels = {
  ready: "Ready for confirmation",
  excluded: "Excluded from recovery",
  unavailable: "Recovery unavailable",
} satisfies Record<LocalizationRecoveryPreview["state"], string>;

const runLabels = {
  queued: "Queued",
  running: "Running",
  succeeded: "Succeeded",
  skipped: "Skipped",
  failed: "Failed",
  uncertain: "Uncertain",
} satisfies Record<LocalizationRecoveryRun["state"], string>;

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

type ReadyPreview = LocalizationRecoveryPreview & { readonly state: "ready" } & Required<Pick<
  LocalizationRecoveryPreview,
  "token" | "expiresAt" | "operations" | "estimatedRequests" | "maxRequests" | "maxRetries" |
  "estimatedInputTokens" | "maxOutputTokens" | "estimatedUsdMicros" |
  "pricingRevision" | "executionExpiresAt"
>>;

function isReadyPreview(preview: LocalizationRecoveryPreview): preview is ReadyPreview {
  return preview.state === "ready" && typeof preview.token === "string" && Boolean(preview.token) &&
    typeof preview.expiresAt === "string" && Number.isFinite(Date.parse(preview.expiresAt)) &&
    Array.isArray(preview.operations) && preview.operations.length > 0 &&
    preview.operations.every((operation) => typeof operation === "string" && operation.length > 0) &&
    isCount(preview.estimatedRequests) && isCount(preview.maxRequests) &&
    preview.estimatedRequests <= preview.maxRequests && preview.maxRetries === 0 &&
    isCount(preview.estimatedInputTokens) && isCount(preview.maxOutputTokens) &&
    isCount(preview.estimatedUsdMicros) &&
    typeof preview.pricingRevision === "string" && Boolean(preview.pricingRevision) &&
    typeof preview.executionExpiresAt === "string" && Number.isFinite(Date.parse(preview.executionExpiresAt)) &&
    (preview.classification === undefined || typeof preview.classification === "string") &&
    (preview.maxRequestBytes === undefined || isCount(preview.maxRequestBytes)) &&
    (preview.providerTimeoutMs === undefined || isCount(preview.providerTimeoutMs)) &&
    (preview.executionWindowSeconds === undefined || isCount(preview.executionWindowSeconds)) &&
    (preview.model === undefined || typeof preview.model === "string");
}

function isRunForLocale(run: LocalizationRecoveryRun, locale: string) {
  const identity = run?.identity;
  return identity &&
    (identity.owner === "ct" || identity.owner === "plp") &&
    typeof identity.locale === "string" && sameContentLocale(identity.locale, locale) &&
    typeof identity.kind === "string" && typeof identity.sourceId === "string" &&
    typeof identity.version === "string" &&
    (identity.schemaVersion === undefined || typeof identity.schemaVersion === "string") &&
    typeof run.id === "string" && Boolean(run.id) && Object.hasOwn(runLabels, run.state) &&
    typeof run.reason === "string" && Number.isFinite(Date.parse(run.updatedAt)) &&
    isCount(run.requests) && isCount(run.maxRequests) &&
    (run.inputTokens === null || isCount(run.inputTokens)) &&
    (run.generatedTokens === null || isCount(run.generatedTokens)) &&
    isCount(run.estimatedUsdMicros) && (run.observedUsdMicros === null || isCount(run.observedUsdMicros));
}

function usd(micros: number) {
  return `${(micros / 1_000_000).toLocaleString("en-US", {
    style: "currency", currency: "USD", maximumFractionDigits: 6,
  })} USD`;
}

function Exact({ children }: { readonly children: string }) {
  return <bdi><code>{children}</code></bdi>;
}

function Identity({ identity }: { readonly identity: LocalizationRecoveryIdentity }) {
  return (
    <>
      Owner: <Exact>{identity.owner}</Exact> · Kind: <Exact>{identity.kind}</Exact> · Source ID:{" "}
      <Exact>{identity.sourceId}</Exact> · Version: <Exact>{identity.version}</Exact> · Locale:{" "}
      <Exact>{identity.locale}</Exact>
      {identity.schemaVersion !== undefined ? <> · Schema: <Exact>{identity.schemaVersion}</Exact></> : null}
    </>
  );
}

function LocalTime({ value }: { readonly value: string }) {
  return <time dateTime={value}>{new Date(value).toLocaleString()}</time>;
}

type PreviewSelection = {
  readonly evidence: LocalizationContentStatus;
  readonly entry: LocalizationContentStatusEntry;
  readonly identity: LocalizationRecoveryIdentity;
} & (
  | { readonly phase: "checking" | "failed" | "expired" }
  | { readonly phase: "checked"; readonly preview: LocalizationRecoveryPreview; readonly confirmed: boolean }
);

function evidenceIsCurrent(report: LocalizationContentStatus) {
  return Date.parse(report.expiresAt) > Date.now();
}

function requestDeadline(signal: AbortSignal) {
  return AbortSignal.any([signal, AbortSignal.timeout(30_000)]);
}

export function LocalizationContentRecovery({
  language,
  evidence,
  busy,
  runRequest,
  invalidateEvidence,
  children,
}: {
  readonly language: LocalizationLanguagePlan;
  readonly evidence: LocalizationContentStatus | null;
  readonly busy: boolean;
  readonly runRequest: RunLocalizationRequest;
  readonly invalidateEvidence: () => void;
  readonly children: (onPreview?: (entry: LocalizationContentStatusEntry) => void) => ReactNode;
}) {
  const [selection, setSelection] = useState<PreviewSelection | null>(null);
  const [pending, setPending] = useState<"apply" | "activity" | null>(null);
  const [approvalUnknown, setApprovalUnknown] = useState(false);
  const [activityFailed, setActivityFailed] = useState(false);
  const [runs, setRuns] = useState<readonly LocalizationRecoveryRun[] | null>(null);
  // An offer belongs to the exact observed page, not to an arbitrary row with a matching ID.
  const current = evidence && selection?.evidence === evidence ? selection : null;
  const preview = current?.phase === "checked" ? current.preview : null;
  const ready = preview && isReadyPreview(preview) ? preview : null;
  const expiresAt = ready?.expiresAt;
  const expired = current?.phase === "expired" ||
    (expiresAt !== undefined && Date.parse(expiresAt) <= Date.now());
  const token = !expired ? ready?.token : undefined;

  useEffect(() => {
    setSelection((selected) => selected?.evidence === evidence ? selected : null);
  }, [evidence]);

  useEffect(() => {
    if (!expiresAt || expired) return;
    const timer = setTimeout(() => {
      setSelection((selected) => selected?.phase === "checked" && selected.preview === preview
        ? { evidence: selected.evidence, entry: selected.entry, identity: selected.identity, phase: "expired" }
        : selected);
    }, Math.min(2_147_483_647, Math.max(0, Date.parse(expiresAt) - Date.now())));
    return () => clearTimeout(timer);
  }, [expired, expiresAt, preview]);

  function startPreview(entry: LocalizationContentStatusEntry) {
    if (busy || !evidence || !evidenceIsCurrent(evidence) || !evidence.entries.includes(entry)) return;
    const identity = exactRecoveryIdentity(entry, language.locale);
    if (!identity) return;
    const selected = { evidence, entry, identity };

    void runRequest(async (signal) => {
      setSelection({ ...selected, phase: "checking" });
      try {
        const result = await previewAdminLanguageLocalizationRecovery(
          language.languageId, identity, requestDeadline(signal),
        );
        if (
          !result || !sameIdentity(result.identity, identity) ||
          !Object.hasOwn(previewLabels, result.state) || typeof result.reason !== "string" ||
          (result.state === "ready" && !isReadyPreview(result))
        ) throw new Error("Missing exact recovery terms");

        if (!signal.aborted && evidenceIsCurrent(evidence)) {
          setSelection(isReadyPreview(result) && Date.parse(result.expiresAt) <= Date.now()
            ? { ...selected, phase: "expired" }
            : { ...selected, phase: "checked", preview: result, confirmed: false });
        }
      } catch {
        if (!signal.aborted && evidenceIsCurrent(evidence)) setSelection({ ...selected, phase: "failed" });
      }
    });
  }

  function approve() {
    if (
      busy || !evidence || !evidenceIsCurrent(evidence) || !token || !expiresAt ||
      Date.parse(expiresAt) <= Date.now() || current?.phase !== "checked" || !current.confirmed
    ) return;
    const identity = current.identity;

    void runRequest(async (signal) => {
      // Discard the offer on every submission, including a lost response. Never replay it here.
      setSelection(null);
      setApprovalUnknown(false);
      setPending("apply");
      invalidateEvidence();
      try {
        const run = await startAdminLanguageLocalizationRecovery(
          language.languageId, token, requestDeadline(signal),
        );
        if (!isRunForLocale(run, language.locale) || !sameIdentity(run.identity, identity)) {
          throw new Error("Missing approved recovery run");
        }
        if (!signal.aborted) {
          setRuns((previous) => [run, ...(previous?.filter(({ id }) => id !== run.id) ?? [])]);
        }
      } catch {
        if (!signal.aborted) setApprovalUnknown(true);
      } finally {
        if (!signal.aborted) setPending(null);
      }
    });
  }

  function refreshActivity(knownRun?: LocalizationRecoveryRun) {
    if (busy) return;
    void runRequest(async (signal) => {
      setPending("activity");
      setActivityFailed(false);
      try {
        const deadline = requestDeadline(signal);
        const result = knownRun
          ? [await fetchAdminLanguageLocalizationRecovery(language.languageId, knownRun.id, deadline)]
          : await fetchAdminLanguageLocalizationRecoveryActivity(language.languageId, deadline);
        if (!Array.isArray(result) || !result.every((run) => isRunForLocale(run, language.locale))) {
          throw new Error("Missing locale recovery activity");
        }
        if (knownRun && (result[0]?.id !== knownRun.id || !sameIdentity(result[0]?.identity, knownRun.identity))) {
          throw new Error("Missing requested recovery run");
        }
        if (!signal.aborted) {
          setRuns((previous) => knownRun
            ? previous?.map((run) => run.id === knownRun.id ? result[0]! : run) ?? result
            : result);
          if (evidence && result.some((run) =>
            Date.parse(run.updatedAt) >= Date.parse(evidence.checkedAt) ||
            runs?.some((previous) => previous.id === run.id && previous.state !== run.state),
          )) {
            invalidateEvidence();
          }
        }
      } catch {
        if (!signal.aborted) setActivityFailed(true);
      } finally {
        if (!signal.aborted) setPending(null);
      }
    });
  }

  return (
    <>
      {children(evidence ? startPreview : undefined)}
      {current ? (
        <div>
          <h4 className="hu-caption">CT/PLP recovery preview</h4>
          <p className="hu-caption">
            <Identity identity={current.identity} /> · Confirmed gap: <Exact>{current.entry.reason}</Exact>.
          </p>
          {expired ? (
            <p className="hu-caption" role="status">0 candidates · Preview expired. Preview this gap again.</p>
          ) : current.phase === "checking" ? (
            <p className="hu-caption" role="status">Checking recovery eligibility and limits…</p>
          ) : current.phase === "failed" ? (
            <p className="hu-caption" role="alert">0 candidates · Could not verify recovery terms. Preview this gap again.</p>
          ) : preview ? (
            <>
              <p className="hu-caption" role="status">
                <strong>{token ? "1 candidate" : "0 candidates"} · {previewLabels[preview.state]}.</strong>{" "}
                <bdi>{preview.reason}</bdi>
                {preview.classification ? <> · Classification: <Exact>{preview.classification}</Exact></> : null}
              </p>
              {token && ready && current.phase === "checked" ? (
                <>
                  <p className="hu-caption">
                    Operations: {ready.operations.map((operation, index) => (
                      <React.Fragment key={index}>{index > 0 ? ", " : ""}<Exact>{operation}</Exact></React.Fragment>
                    ))}
                    {ready.model ? <> · Model: <Exact>{ready.model}</Exact></> : null}.
                  </p>
                  <p className="hu-caption">
                    Estimated provider requests: {ready.estimatedRequests} · Request limit: {ready.maxRequests} ·
                    Retry attempts: {ready.maxRetries}. Estimated input: {ready.estimatedInputTokens} tokens ·
                    Estimated output: up to {ready.maxOutputTokens} tokens (limit).
                    {ready.maxRequestBytes !== undefined ? <> Request size limit: {ready.maxRequestBytes} bytes.</> : null}{" "}
                    {ready.providerTimeoutMs !== undefined ? <> Provider timeout: {ready.providerTimeoutMs / 1000} seconds.</> : null}
                    {ready.executionWindowSeconds !== undefined ? <> Dispatch window: up to {ready.executionWindowSeconds / 60} minutes.</> : null}{" "}
                    Estimated cost: {usd(ready.estimatedUsdMicros)} (not a billing total).
                    Pricing revision: <Exact>{ready.pricingRevision}</Exact>.
                    Approve before <LocalTime value={ready.expiresAt} />.
                    Execution expires <LocalTime value={ready.executionExpiresAt} />.
                  </p>
                  <p className="hu-caption">
                    <label>
                      <input
                        type="checkbox"
                        checked={current.confirmed}
                        disabled={busy}
                        onChange={(event) => setSelection({ ...current, confirmed: event.target.checked })}
                      />{" "}
                      I approve recovery for this one item only and authorize provider use within the listed limits.
                    </label>
                  </p>
                  <button
                    type="button"
                    className="hu-button hu-button--secondary"
                    disabled={busy || !current.confirmed}
                    onClick={approve}
                  >
                    Approve CT/PLP recovery
                  </button>
                </>
              ) : null}
            </>
          ) : null}
        </div>
      ) : null}
      <h4 className="hu-caption">CT/PLP recovery activity</h4>
      <p className="hu-caption">
        Paid scoped recovery stays unavailable until it is enabled and Gemini pricing is current.
        Previewing a confirmed gap does not start recovery.
      </p>
      {pending === "apply" ? (
        <p className="hu-caption" role="status">Submitting approved recovery…</p>
      ) : null}
      {approvalUnknown ? (
        <p className="hu-caption" role="alert">
          Could not confirm whether recovery was queued. Refresh recovery activity before trying again.
        </p>
      ) : null}
      {activityFailed ? (
        <p className="hu-caption" role="alert">Could not refresh recovery activity. Any shown run is the last known status.</p>
      ) : null}
      <button type="button" className="hu-button hu-button--secondary" disabled={busy} onClick={() => refreshActivity()}>
        {pending === "activity" ? "Refreshing recovery activity…" : "Refresh recovery activity"}
      </button>
      {runs?.length === 0 ? <p className="hu-caption" role="status">No recent recovery runs for this locale.</p> : null}
      {runs?.length ? (
        <details className="localization-center__language">
          <summary>Recovery run history</summary>
        <ul className="localization-center__list">
          {runs.map((run) => (
            <li className="hu-caption" key={run.id}>
              <div role="status">
                <strong>{runLabels[run.state]}</strong> · <bdi>{run.reason}</bdi> · Run ID: <Exact>{run.id}</Exact>
                {" "}· Updated <LocalTime value={run.updatedAt} />.
                <p><Identity identity={run.identity} />.</p>
                <p>
                  Provider requests: {run.requests} of {run.maxRequests} · Usage: {run.inputTokens ?? "unknown"} input
                  tokens · {run.generatedTokens ?? "unknown"} generated tokens. Estimated cost: {usd(run.estimatedUsdMicros)} ·
                  Observed usage cost: {run.observedUsdMicros === null ? "unknown" : usd(run.observedUsdMicros)}.
                  These are not billing totals.
                </p>
              </div>
              <button
                type="button"
                className="hu-button hu-button--secondary"
                disabled={busy}
                aria-label={`Refresh recovery run ${run.id}`}
                onClick={() => refreshActivity(run)}
              >
                Refresh run
              </button>
            </li>
          ))}
        </ul>
        </details>
      ) : null}
    </>
  );
}
