import type {
  LocalizationActivationReconciliation,
  LocalizationContentStatus,
  LocalizationContentStatusEntry,
  LocalizationContentStatusOwner,
  LocalizationLanguagePlan,
} from "@hu/types";
import React, { useState } from "react";

import {
  checkAdminLanguageActivationReconciliation,
  reconcileAdminLanguageActivationStatus,
} from "../admin-languages-api";
import {
  canCheckContent,
  sameContentLocale,
  type ContentCheck,
  type ContentCheckAction,
} from "../localization-content-check";
import {
  exactRecoveryIdentity,
  LocalizationContentRecovery,
  type RunLocalizationRequest,
} from "./LocalizationContentRecovery";

const ownerLabel = {
  ct: "Content Translation",
  plp: "Published Localized Presentation",
};

const measurementLabel = {
  complete: "complete for this check",
  partial: "partially measured",
  unavailable: "measurement unavailable",
  not_applicable: "not applicable",
};

const reconciliationLabel = {
  candidate: "candidate",
  requires_more_evidence: "requires more evidence",
  not_applicable: "not applicable",
};

function Exact({ children }: { readonly children: string }) {
  return (
    <bdi>
      <code>{children}</code>
    </bdi>
  );
}

function LocalTime({ value }: { readonly value: string }) {
  return <time dateTime={value}>{new Date(value).toLocaleString()}</time>;
}

function hasCounts(owner: LocalizationContentStatusOwner) {
  return owner.measurement === "complete" || owner.measurement === "partial";
}

function formatObservedEvidence(owner: LocalizationContentStatusOwner) {
  const counts: readonly (readonly [number, string])[] = [
    [owner.potential, "potential"],
    [owner.unknown, "unknown"],
    [owner.ineligible, "ineligible"],
    [owner.pending, "pending"],
    [owner.running, "running"],
    [
      owner.historicalFailures,
      owner.historicalFailures === 1 ? "historical failure" : "historical failures",
    ],
    [owner.satisfied, "satisfied"],
    [owner.obsolete, "obsolete"],
  ];
  // The job history can still yield exact evidence when source inventory is unavailable.
  return counts
    .filter(([count]) => count > 0)
    .map(([count, label]) => `${count} ${label}`)
    .join(" · ");
}

export function contentCheckLabel(
  language: LocalizationLanguagePlan,
  check: ContentCheck | undefined,
  stale: boolean,
) {
  if (check?.page) {
    return stale
      ? `Stale — last checked page ${check.page.number}`
      : `Checked page ${check.page.number}`;
  }
  if (check?.failed) return "Check unavailable";
  switch (language.content.status) {
    case "disabled":
      return "Disabled for this language";
    case "frozen":
      return "Frozen by configuration";
    case "not_applicable":
      return "Not applicable";
    default:
      return "Not checked";
  }
}

function ContentPageEvidence({
  report,
  busy,
  onPreview,
}: {
  readonly report: LocalizationContentStatus;
  readonly busy: boolean;
  readonly onPreview?: (entry: LocalizationContentStatusEntry) => void;
}) {
  return (
    <>
      <p className="hu-caption">
        Activation observed at check: {report.activation.status.replaceAll("_", " ")}
        {report.activation.updatedAt ? (
          <>
            {" "}
            · updated <LocalTime value={report.activation.updatedAt} />
          </>
        ) : (
          ""
        )}
        . Reconciliation screening: {reconciliationLabel[report.activation.reconciliation]}. This is
        not a completion decision or permission to write.
      </p>
      {report.owners.length > 0 ? (
        <ul className="localization-center__list">
          {report.owners.map((owner) => (
            <li className="hu-caption" key={owner.owner}>
              <strong>{ownerLabel[owner.owner]}:</strong>{" "}
              {formatObservedEvidence(owner) || "No additional evidence reported"}.
              {owner.unmeasured.length > 0 ? (
                <>
                  {" "}
                  Unmeasured:{" "}
                  {owner.unmeasured.map((scope, index) => (
                    <React.Fragment key={scope}>
                      {index ? ", " : ""}
                      <Exact>{scope}</Exact>
                    </React.Fragment>
                  ))}
                  .
                </>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      <p className="hu-caption">
        Historical failures are not current gaps. CT failure history covers the last 30 days. Queue
        states do not prove worker liveness. A recovery candidate is a confirmed current gap with no
        active work for that identity. Paid recovery stays unavailable until it is enabled; candidate
        status is not authorization to preview or approve.
      </p>
      {onPreview && !report.entries.some((entry) => exactRecoveryIdentity(entry, report.locale)) ? (
        <p className="hu-caption">0 recovery candidates on this page.</p>
      ) : null}
      {report.entries.length === 0 ? (
        <p className="hu-caption">No item details on this page.</p>
      ) : (
        <ul className="localization-center__list">
          {report.entries.map((entry, index) => (
            <li className="hu-caption" key={index}>
              Owner: <Exact>{entry.owner}</Exact> · Kind: <Exact>{entry.kind}</Exact> · Source ID:{" "}
              <Exact>{entry.sourceId}</Exact> · Locale: <Exact>{entry.locale}</Exact> · Version:{" "}
              {entry.version === null ? "not available" : <Exact>{entry.version}</Exact>}
              {entry.schemaVersion !== undefined ? (
                <>
                  {" "}
                  · Schema: <Exact>{entry.schemaVersion}</Exact>
                </>
              ) : null}{" "}
              · State: <Exact>{entry.state}</Exact> · Reason: <Exact>{entry.reason}</Exact>
              {entry.recoveryCandidate ? " · Recovery candidate at check" : ""}
              {onPreview && exactRecoveryIdentity(entry, report.locale) ? (
                <div className="localization-center__actions">
                  <button
                    type="button"
                    className="hu-button hu-button--secondary"
                    aria-label={`Preview recovery for ${entry.owner} ${entry.kind} ${entry.sourceId}`}
                    disabled={busy}
                    onClick={() => onPreview(entry)}
                  >
                    Preview recovery
                  </button>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

const activationReconciliationLabel = {
  ready: "Ready for confirmation",
  completed: "Activation is complete",
  gap: "Current coverage gap",
  active: "Activation or content work is active",
  insufficient: "Not enough evidence",
  concurrent: "Status could not be reconciled",
} satisfies Record<LocalizationActivationReconciliation["state"], string>;

type ReconciliationCheck =
  | { readonly phase: "idle" | "checking" | "applying" | "check_failed" | "apply_failed" }
  | { readonly phase: "checked"; readonly report: LocalizationActivationReconciliation };

function ActivationStatusReconciliation({
  language,
  busy,
  runRequest,
  invalidateEvidence,
}: {
  readonly language: LocalizationLanguagePlan;
  readonly busy: boolean;
  readonly runRequest: RunLocalizationRequest;
  readonly invalidateEvidence?: () => void;
}) {
  const [check, setCheck] = useState<ReconciliationCheck>({ phase: "idle" });
  const [confirmed, setConfirmed] = useState(false);
  const report = check.phase === "checked" ? check.report : null;
  const token = report?.state === "ready" ? report.token : undefined;

  function run(action: "check" | "apply") {
    if (busy || (action === "apply" && (!confirmed || !token))) return;
    void runRequest(async (signal) => {
      // Discard the previous token and confirmation on every attempt, including unknown outcomes.
      setConfirmed(false);
      setCheck({ phase: action === "check" ? "checking" : "applying" });
      if (action === "apply") invalidateEvidence?.();
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(30_000)]);
      try {
        const result = await (action === "apply" && token
          ? reconcileAdminLanguageActivationStatus(language.languageId, token, deadline)
          : checkAdminLanguageActivationReconciliation(language.languageId, deadline));
        if (
          !result ||
          typeof result.locale !== "string" ||
          !sameContentLocale(result.locale, language.locale) ||
          !Object.hasOwn(activationReconciliationLabel, result.state) ||
          typeof result.reason !== "string" ||
          typeof result.checkedAt !== "string" ||
          !Number.isFinite(Date.parse(result.checkedAt)) ||
          (result.state === "ready" &&
            (action !== "check" || typeof result.token !== "string" || !result.token))
        ) {
          throw new Error("Missing activation reconciliation evidence");
        }
        if (!signal.aborted) setCheck({ phase: "checked", report: result });
      } catch {
        if (!signal.aborted) setCheck({ phase: action === "check" ? "check_failed" : "apply_failed" });
      }
    });
  }

  return (
    <>
      <h4 className="hu-caption">Status-only activation reconciliation</h4>
      <p className="hu-caption">
        Check whether the existing activation record can be marked complete. This only updates
        activation status; it doesn’t run translation or change UI catalogs.
        Reconciliation stays unavailable until it is enabled for this environment.
      </p>
      {report ? (
        <p className="hu-caption" role="status">
          <strong>{activationReconciliationLabel[report.state]}.</strong>{" "}
          <bdi>{report.reason}</bdi> · Checked <LocalTime value={report.checkedAt} />.
          {report.state === "concurrent" ? " Run a fresh check before trying again." : null}
        </p>
      ) : check.phase === "check_failed" || check.phase === "apply_failed" ? (
        <p className="hu-caption" role="alert">
          {check.phase === "check_failed"
            ? "Could not check whether activation can be reconciled."
            : "Could not confirm the activation status update."}{" "}
          Run a fresh check before trying again.
        </p>
      ) : check.phase === "applying" ? (
        <p className="hu-caption" role="status">
          Rechecking evidence before updating activation status…
        </p>
      ) : null}
      {token ? (
        <p className="hu-caption">
          <label>
            <input
              type="checkbox"
              checked={confirmed}
              disabled={busy}
              onChange={(event) => setConfirmed(event.target.checked)}
            />{" "}
            I confirm updating only the activation status for {language.englishName} (
            <bdi>{language.locale}</bdi>).
          </label>
        </p>
      ) : null}
      <div className="localization-center__actions">
        <button
          type="button"
          className="hu-button hu-button--secondary"
          disabled={busy}
          onClick={() => run("check")}
        >
          {check.phase === "checking"
            ? "Checking activation status for reconciliation…"
            : check.phase === "idle"
              ? "Check activation status for reconciliation"
              : "Recheck activation status for reconciliation"}
        </button>
        {token ? (
          <button
            type="button"
            className="hu-button hu-button--secondary"
            disabled={busy || !confirmed}
            onClick={() => run("apply")}
          >
            Reconcile activation status
          </button>
        ) : null}
      </div>
    </>
  );
}

export function LocalizationContentDiagnostics({
  language,
  check,
  stale,
  busy,
  checking,
  onCheck,
  runContentRequest,
  invalidateEvidence,
}: {
  readonly language: LocalizationLanguagePlan;
  readonly check?: ContentCheck;
  readonly stale: boolean;
  readonly busy: boolean;
  readonly checking: boolean;
  readonly onCheck: (action: ContentCheckAction) => void;
  readonly runContentRequest?: RunLocalizationRequest;
  readonly invalidateEvidence?: () => void;
}) {
  const { activation } = language;
  const page = check?.page;
  const recheck = Boolean(page || check?.failed);

  return (
    <>
      <h3 className="hu-caption">Activation and CT/PLP diagnostics</h3>
      <p className="hu-caption">
        Search localization: {language.searchEnabled ? "enabled" : "off"} · Translated Search
        coverage is not checked.
      </p>
      <p className="hu-caption">
        Last recorded activation: {activation.status.replaceAll("_", " ")}
        {activation.updatedAt ? (
          <>
            {" "}
            · <LocalTime value={activation.updatedAt} />
          </>
        ) : (
          ""
        )}
        {" "}(at the last synchronization check). A persisted status is not proof of active processing.
      </p>
      <p className="hu-caption" role="status">
        Content Translation / Published Localized Presentation:{" "}
        {contentCheckLabel(language, check, stale)}.
        {page ? (
          <>
            {" "}
            Checked <LocalTime value={page.report.checkedAt} /> · Expires{" "}
            <LocalTime value={page.report.expiresAt} />. These counts describe this checked page only
            and are not the complete source inventory.
            {page.report.nextCursor !== null && !stale ? " More pages are available." : ""}
          </>
        ) : null}
      </p>
      {check?.failed ? (
        <p role="alert" className="hu-caption">
          Could not check civic content coverage for this language. Recheck to start from the first
          page.
        </p>
      ) : null}
      {page?.report.owners.length ? (
        <ul className="localization-center__list">
          {page.report.owners.map((owner) => (
            <li className="hu-caption" key={owner.owner}>
              <strong>{ownerLabel[owner.owner]}:</strong> {measurementLabel[owner.measurement]}
              {hasCounts(owner)
                ? ` · Source identities inspected: ${owner.checked} · Current among inspected sources: ${owner.current}`
                : ""}
              {hasCounts(owner) || owner.gaps > 0
                ? ` · Confirmed gaps reported: ${owner.gaps}`
                : ""}
              {owner.gaps > 0
                ? " · Confirmed gaps can include additional defects found from historical evidence beyond the inspected source identities"
                : ""}
              {owner.measurement === "partial" || owner.measurement === "unavailable" || owner.unmeasured.length > 0
                ? " · Measurement incomplete"
                : ""}
              .
            </li>
          ))}
        </ul>
      ) : null}
      {page || (runContentRequest && invalidateEvidence) ? (
        <details className="localization-center__language">
          <summary>CT/PLP evidence and exact recovery details</summary>
          {runContentRequest && invalidateEvidence ? (
            <LocalizationContentRecovery
              key={language.locale}
              language={language}
              evidence={page && !stale && !checking && canCheckContent(language) ? page.report : null}
              busy={busy}
              runRequest={runContentRequest}
              invalidateEvidence={invalidateEvidence}
            >
              {(onPreview) => page ? (
                <>
                  {stale && canCheckContent(language) ? (
                    <p className="hu-caption">Recheck civic content coverage to preview recovery again.</p>
                  ) : null}
                  <ContentPageEvidence report={page.report} busy={busy} onPreview={onPreview} />
                </>
              ) : (
                <p className="hu-caption">Check civic content coverage to find exact recovery candidates.</p>
              )}
            </LocalizationContentRecovery>
          ) : page ? <ContentPageEvidence report={page.report} busy={busy} /> : null}
        </details>
      ) : null}
      {canCheckContent(language) ? (
        <div className="localization-center__actions">
          <button
            type="button"
            className="hu-button hu-button--secondary"
            disabled={busy}
            onClick={() => onCheck(recheck ? "recheck" : "first")}
          >
            {checking
              ? "Checking content…"
              : recheck
                ? "Recheck civic content coverage"
                : "Check civic content coverage"}
          </button>
          {page && page.report.nextCursor !== null && !stale ? (
            <button
              type="button"
              className="hu-button hu-button--secondary"
              disabled={busy}
              onClick={() => onCheck("next")}
            >
              Next civic content page
            </button>
          ) : null}
        </div>
      ) : null}
      {runContentRequest && activation.status !== "not_applicable" ? (
        <ActivationStatusReconciliation
          key={language.locale}
          language={language}
          busy={busy}
          runRequest={runContentRequest}
          invalidateEvidence={invalidateEvidence}
        />
      ) : null}
    </>
  );
}
