"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";

import type { AssistantAnalyticsPeriod, AssistantAnalyticsReport, AssistantCountRow, AuthUserPublic } from "@hu/types";

import { ProfileSection } from "../../../components/member/ProfileSection";
import { formatAuthFormError } from "../../../lib/api-client";
import { fetchAdminAssistantAnalytics } from "../assistant-admin-api";
import { AdminPanelNavigation } from "./AdminPanelNavigation";
import { AdminViewsNavigation } from "./AdminViewsNavigation";

import "./admin-panel.css";
import "./admin-traffic.css";
import "./admin-assistant.css";

const PERIODS: readonly AssistantAnalyticsPeriod[] = ["today", "7d", "30d", "90d"];
const TABS = ["overview", "usage", "knowledge", "costs", "quality"] as const;
type AssistantTab = (typeof TABS)[number];

function periodLabelKey(period: AssistantAnalyticsPeriod): "today" | "d7" | "d30" | "d90" {
  if (period === "7d") return "d7";
  if (period === "30d") return "d30";
  if (period === "90d") return "d90";
  return "today";
}

function countText(value: number | null, notRecorded: string): string {
  return value === null ? notRecorded : value.toLocaleString();
}

function usdText(
  value: number | null,
  notRecorded: string,
  t: (key: "units.usd", values: { amount: string }) => string,
): string {
  if (value === null) return notRecorded;
  return t("units.usd", {
    amount: value.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 6 }),
  });
}

function durationText(
  value: number | null,
  notRecorded: string,
  t: (key: "units.milliseconds", values: { count: string }) => string,
): string {
  if (value === null) return notRecorded;
  return t("units.milliseconds", { count: Math.round(value).toLocaleString() });
}

function rateText(value: number | null, notRecorded: string): string {
  if (value === null) return notRecorded;
  return `${(value * 100).toFixed(1)}%`;
}

function CountTable({
  rows,
  emptyLabel,
  keyLabel,
  countLabel,
  labelFor,
}: {
  rows: readonly AssistantCountRow[];
  emptyLabel: string;
  keyLabel: string;
  countLabel: string;
  labelFor?: (key: string) => string;
}) {
  if (rows.length === 0) {
    return <p className="hu-body">{emptyLabel}</p>;
  }
  return (
    <div className="admin-traffic__table-wrap">
      <table className="admin-traffic__table">
        <thead>
          <tr>
            <th scope="col">{keyLabel}</th>
            <th scope="col">{countLabel}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.key}>
              <td>{labelFor ? labelFor(row.key) : row.key}</td>
              <td>{row.count.toLocaleString()}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function SummaryCard({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <li className="admin-traffic__card">
      <p className="admin-traffic__card-label">{label}</p>
      <p className="admin-traffic__card-value">{value}</p>
      {hint ? <p className="hu-caption admin-assistant__note">{hint}</p> : null}
    </li>
  );
}

export function AdminViewsAssistantSection({ user: _user }: { user: AuthUserPublic }) {
  const t = useTranslations("assistantAdmin");
  const [period, setPeriod] = useState<AssistantAnalyticsPeriod>("7d");
  const [tab, setTab] = useState<AssistantTab>("overview");
  const [report, setReport] = useState<AssistantAnalyticsReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const notRecorded = t("notRecorded");

  const load = useCallback(async (next: AssistantAnalyticsPeriod) => {
    setError(null);
    try {
      setReport(await fetchAdminAssistantAnalytics(next));
    } catch (reason) {
      setReport(null);
      setError(formatAuthFormError(reason));
    }
  }, []);

  useEffect(() => {
    void load(period);
  }, [load, period]);

  const unavailable = error !== null || report?.available === false;
  const categoryLabel = (key: string) => {
    const known = [
      "native_knowledge",
      "native_clarification",
      "knowledge_gap",
      "gemini_grounded",
      "gemini_general",
      "gemini_generative",
      "restricted",
      "out_of_scope",
    ];
    return known.includes(key) ? t(`categories.${key}` as "categories.native_knowledge") : key;
  };

  return (
    <div className="admin-panel admin-assistant">
      <AdminPanelNavigation />
      <AdminViewsNavigation />
      <ProfileSection title={t("title")}>
        <p className="hu-body">{t("intro")}</p>
        <div className="admin-traffic__period">
          <span className="admin-traffic__period-label">{t("period.label")}</span>
          <div className="admin-traffic__period-options" role="group" aria-label={t("period.label")}>
            {PERIODS.map((item) => (
              <button
                key={item}
                type="button"
                className={`admin-traffic__period-btn${item === period ? " admin-traffic__period-btn--active" : ""}`}
                aria-pressed={item === period}
                onClick={() => setPeriod(item)}
              >
                {t(`period.${periodLabelKey(item)}`)}
              </button>
            ))}
          </div>
        </div>
        <div className="admin-assistant__tabs" role="tablist" aria-label={t("title")}>
          {TABS.map((item) => (
            <button
              key={item}
              type="button"
              role="tab"
              aria-selected={item === tab}
              className={`admin-traffic__period-btn${item === tab ? " admin-traffic__period-btn--active" : ""}`}
              onClick={() => setTab(item)}
            >
              {t(`tabs.${item}`)}
            </button>
          ))}
        </div>
        {unavailable ? (
          <p className="admin-traffic__unavailable" role="status">
            {t("unavailable")}
            {error ? ` ${error}` : ""}
          </p>
        ) : null}
        {!unavailable && report && tab === "overview" ? (
          <ul className="admin-traffic__summary">
            <SummaryCard label={t("metrics.logicalRequests")} value={countText(report.logicalRequests, notRecorded)} />
            <SummaryCard
              label={t("metrics.nativeResolution")}
              value={rateText(report.nativeResolutionRate, notRecorded)}
              hint={t("metrics.nativeResolutionHint")}
            />
            <SummaryCard label={t("metrics.externalGemini")} value={countText(report.externalGeminiRequests, notRecorded)} />
            <SummaryCard
              label={t("metrics.estimatedExpenditure")}
              value={usdText(report.estimatedUsd, notRecorded, t)}
              hint={t("metrics.estimateDisclaimer")}
            />
            <SummaryCard label={t("metrics.averageDuration")} value={durationText(report.averageResponseDurationMs, notRecorded, t)} />
            <SummaryCard label={t("metrics.successful")} value={countText(report.successfulRequests, notRecorded)} />
            <SummaryCard label={t("metrics.unsuccessful")} value={countText(report.unsuccessfulRequests, notRecorded)} />
            <SummaryCard label={t("metrics.restricted")} value={countText(report.restrictedRequests, notRecorded)} />
          </ul>
        ) : null}
        {!unavailable && report && tab === "usage" ? (
          <>
            <ul className="admin-traffic__summary">
              <SummaryCard label={t("metrics.anonymous")} value={countText(report.anonymousRequests, notRecorded)} />
              <SummaryCard label={t("metrics.authenticated")} value={countText(report.authenticatedRequests, notRecorded)} />
              <SummaryCard label={t("metrics.generative")} value={countText(report.generativeRequests, notRecorded)} />
              <SummaryCard label={t("metrics.supplementary")} value={countText(report.supplementaryRequests, notRecorded)} />
            </ul>
            <h2 className="admin-traffic__section-title">{t("metrics.locale")}</h2>
            <CountTable rows={report.byLocale} emptyLabel={notRecorded} keyLabel={t("table.key")} countLabel={t("table.count")} />
            <h2 className="admin-traffic__section-title">{t("metrics.surface")}</h2>
            <CountTable rows={report.bySurface} emptyLabel={notRecorded} keyLabel={t("table.key")} countLabel={t("table.count")} />
            <h2 className="admin-traffic__section-title">{t("metrics.operation")}</h2>
            <CountTable rows={report.byOperation} emptyLabel={notRecorded} keyLabel={t("table.key")} countLabel={t("table.count")} />
            <h2 className="admin-traffic__section-title">{t("metrics.category")}</h2>
            <CountTable rows={report.byCategory} emptyLabel={notRecorded} keyLabel={t("table.key")} countLabel={t("table.count")} labelFor={categoryLabel} />
          </>
        ) : null}
        {!unavailable && report && tab === "knowledge" ? (
          <>
            <ul className="admin-traffic__summary">
              <SummaryCard label={t("metrics.gaps")} value={countText(report.knowledgeGaps, notRecorded)} />
              <SummaryCard label={t("metrics.clarifications")} value={countText(report.clarifications, notRecorded)} />
              <SummaryCard label={t("metrics.corpus")} value={report.activeCorpusVersion} />
            </ul>
            <h2 className="admin-traffic__section-title">{t("metrics.modules")}</h2>
            <CountTable rows={report.moduleUsage} emptyLabel={notRecorded} keyLabel={t("table.key")} countLabel={t("table.count")} />
          </>
        ) : null}
        {!unavailable && report && tab === "costs" ? (
          <>
            <p className="hu-caption admin-assistant__note">{t("metrics.estimateDisclaimer")}</p>
            <ul className="admin-traffic__summary">
              <SummaryCard label={t("metrics.externalLogical")} value={countText(report.externalGeminiRequests, notRecorded)} />
              <SummaryCard label={t("metrics.attempts")} value={countText(report.transportAttempts, notRecorded)} />
              <SummaryCard label={t("metrics.retries")} value={countText(report.transportRetries, notRecorded)} />
              <SummaryCard label={t("metrics.inputTokens")} value={countText(report.inputTokens, notRecorded)} />
              <SummaryCard label={t("metrics.outputTokens")} value={countText(report.outputTokens, notRecorded)} />
              <SummaryCard label={t("metrics.thinkingTokens")} value={countText(report.thinkingTokens, notRecorded)} />
              <SummaryCard label={t("metrics.estimatedExpenditure")} value={usdText(report.estimatedUsd, notRecorded, t)} />
              <SummaryCard
                label={t("metrics.coverage")}
                value={
                  report.usageMetadataReports === null || report.transportAttempts === null
                    ? notRecorded
                    : `${report.usageMetadataReports.toLocaleString()} / ${report.transportAttempts.toLocaleString()}`
                }
              />
            </ul>
          </>
        ) : null}
        {!unavailable && report && tab === "quality" ? (
          <ul className="admin-traffic__summary">
            <SummaryCard label={t("metrics.providerErrors")} value={countText(report.providerErrors, notRecorded)} />
            <SummaryCard label={t("metrics.validationFailures")} value={countText(report.validationFailures, notRecorded)} />
            <SummaryCard label={t("metrics.providerFallbacks")} value={countText(report.providerFailureFallbacks, notRecorded)} />
            <SummaryCard label={t("metrics.budgetFallbacks")} value={countText(report.budgetLimitFallbacks, notRecorded)} />
            <SummaryCard label={t("metrics.intentionalDeterministic")} value={countText(report.intentionalDeterministic, notRecorded)} />
            <SummaryCard label={t("metrics.restricted")} value={countText(report.restrictedRequests, notRecorded)} />
            <SummaryCard label={t("metrics.rateLimits")} value={countText(report.rateLimitRejections, notRecorded)} />
            <SummaryCard label={t("metrics.policy")} value={report.activePolicyVersion ?? notRecorded} />
            <SummaryCard label={t("metrics.contract")} value={report.activeResponseContractVersion} />
          </ul>
        ) : null}
      </ProfileSection>
    </div>
  );
}
