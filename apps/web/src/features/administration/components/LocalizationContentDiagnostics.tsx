import type {
  LocalizationContentStatus,
  LocalizationContentStatusOwner,
  LocalizationLanguagePlan,
} from "@hu/types";
import React from "react";

import {
  canCheckContent,
  type ContentCheck,
  type ContentCheckAction,
} from "../localization-content-check";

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

function ContentPageEvidence({ report }: { readonly report: LocalizationContentStatus }) {
  return (
    <details className="localization-center__language">
      <summary>CT/PLP evidence and exact recovery details</summary>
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
        states do not prove worker liveness. These details are read-only.
      </p>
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
            </li>
          ))}
        </ul>
      )}
    </details>
  );
}

export function LocalizationContentDiagnostics({
  language,
  check,
  stale,
  busy,
  checking,
  onCheck,
}: {
  readonly language: LocalizationLanguagePlan;
  readonly check?: ContentCheck;
  readonly stale: boolean;
  readonly busy: boolean;
  readonly checking: boolean;
  readonly onCheck: (action: ContentCheckAction) => void;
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
      </p>
      <p className="hu-caption" role="status">
        Content Translation / Published Localized Presentation:{" "}
        {contentCheckLabel(language, check, stale)}.
        {page ? (
          <>
            {" "}
            Checked <LocalTime value={page.report.checkedAt} /> · Expires{" "}
            <LocalTime value={page.report.expiresAt} />. Counts describe this checked page only.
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
              {hasCounts(owner) ? ` · ${owner.checked} checked · ${owner.current} current` : ""}
              {hasCounts(owner) || owner.gaps > 0
                ? ` · ${owner.gaps} ${owner.gaps === 1 ? "gap" : "gaps"}`
                : ""}
              .
            </li>
          ))}
        </ul>
      ) : null}
      {page ? <ContentPageEvidence report={page.report} /> : null}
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
    </>
  );
}
