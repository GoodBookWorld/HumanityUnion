"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";

import type { AssistantDiagnosticsView } from "@hu/types";

import { ProfileSection } from "../../../components/member/ProfileSection";
import { Button } from "../../../design-system/components/Button";
import { formatAuthFormError } from "../../../lib/api-client";
import { fetchAdminAssistantDiagnostics, updateAdminAssistantOperations } from "../assistant-admin-api";

import "./admin-traffic.css";
import "./admin-assistant.css";

export function AdminAssistantDiagnostics() {
  const t = useTranslations("assistantAdmin");
  const [view, setView] = useState<AssistantDiagnosticsView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [budget, setBudget] = useState("");
  const [globalAttempts, setGlobalAttempts] = useState("");
  const [participantAttempts, setParticipantAttempts] = useState("");
  const [anonymousLimit, setAnonymousLimit] = useState("");
  const [generativeEnabled, setGenerativeEnabled] = useState(false);
  const [supplementaryEnabled, setSupplementaryEnabled] = useState(false);
  const [saving, setSaving] = useState(false);
  const [localeInput, setLocaleInput] = useState("");
  const [inspectedLocale, setInspectedLocale] = useState("");
  const notRecorded = t("notRecorded");

  function applyView(next: AssistantDiagnosticsView) {
    setView(next);
    setBudget(String(next.limits.estimatedUsdPerDay));
    setGlobalAttempts(String(next.limits.globalAttemptsPerDay));
    setParticipantAttempts(String(next.limits.participantAttemptsPerDay));
    setAnonymousLimit(String(next.limits.anonymousRequestsPerDay));
    setGenerativeEnabled(next.limits.generativeEnabled);
    setSupplementaryEnabled(next.limits.supplementaryEnabled);
  }

  useEffect(() => {
    let cancelled = false;
    void fetchAdminAssistantDiagnostics()
      .then((next) => {
        if (!cancelled) applyView(next);
      })
      .catch((reason: unknown) => {
        if (!cancelled) setError(formatAuthFormError(reason));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <ProfileSection id="diagnostics-ai-assistant" title={t("diagnostics.title")}>
      <div className="admin-assistant">
      <p className="hu-body">{t("diagnostics.intro")}</p>
      {error ? <p className="admin-traffic__unavailable">{t("unavailable")} {error}</p> : null}
      {!error && !view ? <p className="hu-body">{t("unavailable")}</p> : null}
      {view ? (
        <>
          <h2 className="admin-traffic__section-title">{t("diagnostics.policy")}</h2>
          <ul className="admin-traffic__summary">
            <li className="admin-traffic__card">
              <p className="admin-traffic__card-label">{t("metrics.policy")}</p>
              <p className="admin-traffic__card-value">{view.policy.version ?? notRecorded}</p>
            </li>
            <li className="admin-traffic__card">
              <p className="admin-traffic__card-label">{t("diagnostics.status")}</p>
              <p className="admin-traffic__card-value">
                {view.policy.loaded ? t("diagnostics.policyLoaded") : t("diagnostics.policyUnavailable")}
              </p>
            </li>
          </ul>
          {view.policy.text ? <pre className="admin-assistant__policy">{view.policy.text}</pre> : <p className="hu-body">{notRecorded}</p>}
          <h2 className="admin-traffic__section-title">{t("diagnostics.corpus")}</h2>
          <p className="hu-body">{view.corpusVersion}</p>
          <h2 className="admin-traffic__section-title">{t("diagnostics.localization")}</h2>
          <form
            className="admin-assistant__settings"
            onSubmit={(event) => {
              event.preventDefault();
              const locale = localeInput.trim();
              if (!locale) return;
              setError(null);
              void fetchAdminAssistantDiagnostics(locale)
                .then((next) => {
                  applyView(next);
                  setInspectedLocale(next.localization.locale ?? locale);
                })
                .catch((reason: unknown) => setError(formatAuthFormError(reason)));
            }}
          >
            <div className="admin-assistant__field">
              <label htmlFor="assistant-diagnostics-locale">{t("diagnostics.localeLabel")}</label>
              <input
                id="assistant-diagnostics-locale"
                className="admin-assistant__input"
                dir="ltr"
                value={localeInput}
                autoComplete="off"
                onChange={(event) => setLocaleInput(event.target.value)}
              />
            </div>
            <Button type="submit" variant="secondary">
              {t("diagnostics.inspectLocale")}
            </Button>
          </form>
          {view.localization.status === "unavailable" ? (
            <p className="hu-body">
              {t("diagnostics.localizationUnavailable", { locale: view.localization.locale ?? "" })}
            </p>
          ) : null}
          {view.localization.status === "source_locale" ? (
            <p className="hu-body">
              {t("diagnostics.localizationSourceLocale", { locale: view.localization.locale ?? "" })}
            </p>
          ) : null}
          {view.localization.status === "no_published_pack" ? (
            <p className="hu-body">
              {t("diagnostics.localizationNoPublishedPack", { locale: view.localization.locale ?? "" })}{" "}
              {t("diagnostics.localizationRegistered", {
                count: view.localization.answerKeyCount,
                missing: view.localization.missingKeyCount ?? 0,
                stale: view.localization.staleKeyCount ?? 0,
                current: view.localization.currentKeyCount ?? 0,
              })}
            </p>
          ) : null}
          {view.localization.status === "published" ? (
            <p className="hu-body">
              {t("diagnostics.localizationLocale", { locale: view.localization.locale ?? "" })}{" "}
              {t("diagnostics.localizationRegistered", {
                count: view.localization.answerKeyCount,
                missing: view.localization.missingKeyCount ?? 0,
                stale: view.localization.staleKeyCount ?? 0,
                current: view.localization.currentKeyCount ?? 0,
              })}
            </p>
          ) : null}
          <h2 className="admin-traffic__section-title">{t("diagnostics.providerMode")}</h2>
          <ul className="admin-traffic__summary">
            <li className="admin-traffic__card">
              <p className="admin-traffic__card-label">{t("diagnostics.providerMode")}</p>
              <p className="admin-traffic__card-value">{t(`codes.provider.${view.provider.mode}`)}</p>
            </li>
            <li className="admin-traffic__card">
              <p className="admin-traffic__card-label">{t("diagnostics.model")}</p>
              <p className="admin-traffic__card-value">{view.provider.model}</p>
            </li>
            <li className="admin-traffic__card">
              <p className="admin-traffic__card-label">{t("diagnostics.escalation")}</p>
              <p className="admin-traffic__card-value">
                {view.provider.escalationEnabled ? t("diagnostics.escalationOn") : t("diagnostics.escalationOff")}
              </p>
            </li>
            <li className="admin-traffic__card">
              <p className="admin-traffic__card-label">{t("diagnostics.escalationModel")}</p>
              <p className="admin-traffic__card-value">{view.provider.escalationModel}</p>
            </li>
          </ul>
          <h2 className="admin-traffic__section-title">{t("diagnostics.limits")}</h2>
          <p className="hu-caption admin-assistant__note">{t("diagnostics.reservedDisclaimer")}</p>
          <ul className="admin-traffic__summary">
            <li className="admin-traffic__card">
              <p className="admin-traffic__card-label">{t("diagnostics.globalAttempts")}</p>
              <p className="admin-traffic__card-value">{view.limits.globalAttemptsPerDay.toLocaleString()}</p>
            </li>
            <li className="admin-traffic__card">
              <p className="admin-traffic__card-label">{t("diagnostics.estimatedBudget")}</p>
              <p className="admin-traffic__card-value">{t("units.usd", { amount: view.limits.estimatedUsdPerDay.toLocaleString() })}</p>
            </li>
            <li className="admin-traffic__card">
              <p className="admin-traffic__card-label">{t("diagnostics.participantAttempts")}</p>
              <p className="admin-traffic__card-value">{view.limits.participantAttemptsPerDay.toLocaleString()}</p>
            </li>
            <li className="admin-traffic__card">
              <p className="admin-traffic__card-label">{t("diagnostics.anonymousLimit")}</p>
              <p className="admin-traffic__card-value">{view.limits.anonymousRequestsPerDay.toLocaleString()}</p>
            </li>
            <li className="admin-traffic__card">
              <p className="admin-traffic__card-label">{t("diagnostics.todayAttempts")}</p>
              <p className="admin-traffic__card-value">
                {view.limits.consumptionAvailable && view.limits.todayAttempts !== null
                  ? view.limits.todayAttempts.toLocaleString()
                  : notRecorded}
              </p>
            </li>
            <li className="admin-traffic__card">
              <p className="admin-traffic__card-label">{t("diagnostics.todayReserved")}</p>
              <p className="admin-traffic__card-value">
                {view.limits.consumptionAvailable && view.limits.todayReservedUsd !== null
                  ? t("units.usd", {
                      amount: view.limits.todayReservedUsd.toLocaleString(undefined, { maximumFractionDigits: 6 }),
                    })
                  : notRecorded}
              </p>
            </li>
            <li className="admin-traffic__card">
              <p className="admin-traffic__card-label">{t("diagnostics.todayAnonymous")}</p>
              <p className="admin-traffic__card-value">
                {view.limits.consumptionAvailable && view.limits.todayAnonymousRequests !== null
                  ? view.limits.todayAnonymousRequests.toLocaleString()
                  : notRecorded}
              </p>
            </li>
            <li className="admin-traffic__card">
              <p className="admin-traffic__card-label">{t("diagnostics.serverMaximum")}</p>
              <p className="admin-traffic__card-value">
                {t("units.usd", { amount: view.limits.serverEstimatedUsdPerDay.toLocaleString() })}
                {" · "}
                {view.limits.serverGlobalAttemptsPerDay.toLocaleString()}
              </p>
            </li>
            <li className="admin-traffic__card">
              <p className="admin-traffic__card-label">{t("diagnostics.todayEstimated")}</p>
              <p className="admin-traffic__card-value">
                {view.limits.todayEstimatedUsd === null
                  ? notRecorded
                  : t("units.usd", {
                      amount: view.limits.todayEstimatedUsd.toLocaleString(undefined, { maximumFractionDigits: 6 }),
                    })}
              </p>
            </li>
            <li className="admin-traffic__card">
              <p className="admin-traffic__card-label">{t("diagnostics.remainingBudget")}</p>
              <p className="admin-traffic__card-value">
                {view.limits.remainingReservationUsd === null
                  ? notRecorded
                  : t("units.usd", {
                      amount: view.limits.remainingReservationUsd.toLocaleString(undefined, { maximumFractionDigits: 6 }),
                    })}
              </p>
            </li>
            <li className="admin-traffic__card">
              <p className="admin-traffic__card-label">{t("diagnostics.remainingAttempts")}</p>
              <p className="admin-traffic__card-value">
                {view.limits.remainingAttempts === null ? notRecorded : view.limits.remainingAttempts.toLocaleString()}
              </p>
            </li>
            <li className="admin-traffic__card">
              <p className="admin-traffic__card-label">{t("diagnostics.generative")}</p>
              <p className="admin-traffic__card-value">
                {view.limits.generativeEnabled ? t("diagnostics.enabled") : t("diagnostics.disabled")}
              </p>
            </li>
            <li className="admin-traffic__card">
              <p className="admin-traffic__card-label">{t("diagnostics.supplementary")}</p>
              <p className="admin-traffic__card-value">
                {view.limits.supplementaryEnabled ? t("diagnostics.enabled") : t("diagnostics.disabled")}
              </p>
            </li>
          </ul>
          <p className="hu-caption admin-assistant__note">{t("diagnostics.billingNote")}</p>
          <form
            className="admin-assistant__settings"
            onSubmit={(event) => {
              event.preventDefault();
              if (!window.confirm(t("diagnostics.confirmSave"))) return;
              setSaving(true);
              setError(null);
              setNotice(null);
              void updateAdminAssistantOperations(
                {
                  confirm: true,
                  dailyBudgetUsd: Number(budget),
                  globalAttemptsPerDay: Number(globalAttempts),
                  participantAttemptsPerDay: Number(participantAttempts),
                  anonymousRequestsPerDay: Number(anonymousLimit),
                  generativeEnabled,
                  supplementaryEnabled,
                },
                inspectedLocale,
              )
                .then((next) => {
                  applyView(next);
                  setNotice(t("diagnostics.saved"));
                })
                .catch((reason: unknown) => setError(formatAuthFormError(reason)))
                .finally(() => setSaving(false));
            }}
          >
            <h2 className="admin-traffic__section-title">{t("diagnostics.save")}</h2>
            <div className="admin-assistant__settings-grid">
              <div className="admin-assistant__field">
                <label htmlFor="assistant-daily-budget">{t("diagnostics.budgetUsd")}</label>
                <input
                  id="assistant-daily-budget"
                  className="admin-assistant__input"
                  value={budget}
                  onChange={(event) => setBudget(event.target.value)}
                  inputMode="decimal"
                />
              </div>
              <div className="admin-assistant__field">
                <label htmlFor="assistant-global-attempts">{t("diagnostics.globalAttemptsInput")}</label>
                <input
                  id="assistant-global-attempts"
                  className="admin-assistant__input"
                  value={globalAttempts}
                  onChange={(event) => setGlobalAttempts(event.target.value)}
                  inputMode="numeric"
                />
              </div>
              <div className="admin-assistant__field">
                <label htmlFor="assistant-participant-attempts">{t("diagnostics.participantAttemptsInput")}</label>
                <input
                  id="assistant-participant-attempts"
                  className="admin-assistant__input"
                  value={participantAttempts}
                  onChange={(event) => setParticipantAttempts(event.target.value)}
                  inputMode="numeric"
                />
              </div>
              <div className="admin-assistant__field">
                <label htmlFor="assistant-anonymous-limit">{t("diagnostics.anonymousInput")}</label>
                <input
                  id="assistant-anonymous-limit"
                  className="admin-assistant__input"
                  value={anonymousLimit}
                  onChange={(event) => setAnonymousLimit(event.target.value)}
                  inputMode="numeric"
                />
              </div>
            </div>
            <div className="admin-assistant__switches">
              <label className="admin-assistant__switch" htmlFor="assistant-generative">
                <input
                  id="assistant-generative"
                  type="checkbox"
                  checked={generativeEnabled}
                  onChange={(event) => setGenerativeEnabled(event.target.checked)}
                />
                <span>{t("diagnostics.generativeSwitch")}</span>
              </label>
              <label className="admin-assistant__switch" htmlFor="assistant-supplementary">
                <input
                  id="assistant-supplementary"
                  type="checkbox"
                  checked={supplementaryEnabled}
                  onChange={(event) => setSupplementaryEnabled(event.target.checked)}
                />
                <span>{t("diagnostics.supplementarySwitch")}</span>
              </label>
            </div>
            <div className="admin-assistant__actions">
              <Button type="submit" variant="primary" disabled={saving} aria-busy={saving}>
                {t("diagnostics.save")}
              </Button>
            </div>
            {notice ? <p className="hu-body">{notice}</p> : null}
          </form>
          <h2 id="diagnostics-knowledge-modules" className="admin-traffic__section-title">
            {t("diagnostics.modules")}
          </h2>
          {view.modules.map((module) => (
            <section key={module.moduleId} className="admin-assistant__module">
              <h3 className="admin-traffic__section-title">{module.label}</h3>
              <p className="hu-body admin-assistant__module-meta">
                {module.moduleId} · {t("diagnostics.visibility")} {t(`codes.visibility.${module.visibility}`)} · {t("diagnostics.audiences")}{" "}
                {module.audiences.map((audience) => t(`codes.audience.${audience}`)).join(", ")} · {t("diagnostics.revision")} {module.revision} · {t("diagnostics.status")}{" "}
                {t(`codes.status.${module.status}`)} · {t("diagnostics.factCount")} {module.factCount}
              </p>
              <div className="admin-traffic__table-wrap admin-assistant__facts">
                <table className="admin-traffic__table">
                  <thead>
                    <tr>
                      <th scope="col">{t("table.key")}</th>
                      <th scope="col">{t("diagnostics.facts")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {module.facts.map((fact) => (
                      <tr key={fact.factId}>
                        <th scope="row">{fact.factId}</th>
                        <td>{fact.statement}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          ))}
        </>
      ) : null}
      </div>
    </ProfileSection>
  );
}
