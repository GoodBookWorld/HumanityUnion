"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";

import type {
  CivicActivityAnalyticsResponse,
  CivicMetricValue,
  EditorAnalyticsPeriod,
  EditorCapabilityId,
  EditorCountryPageAnalyticsResponse,
  EditorCountryTrafficAnalyticsResponse,
} from "@hu/types";

import { ProfileSection } from "../../../components/member/ProfileSection";
import { formatAuthFormError } from "../../../lib/api-client";
import {
  fetchEditorCivicActivity,
  fetchEditorPageAnalytics,
  fetchEditorTrafficAnalytics,
} from "../editor-analytics-api";
import { TrafficInsightsTrendChart } from "./TrafficInsightsTrendChart";

type AnalyticsView = "traffic" | "pages" | "civic";

function formatMetric(metric: CivicMetricValue, unavailableLabel: string): string {
  return metric.available ? String(metric.value) : unavailableLabel;
}

export function EditorAnalyticsSection({
  capabilities,
}: {
  capabilities: readonly EditorCapabilityId[];
}) {
  const t = useTranslations("editorPanel");
  const canTraffic = capabilities.includes("ANALYTICS_TRAFFIC_READ");
  const canPages = capabilities.includes("ANALYTICS_PAGES_READ");
  const canCivic = capabilities.includes("CIVIC_ACTIVITY_READ");
  const [view, setView] = useState<AnalyticsView>(
    canTraffic ? "traffic" : canPages ? "pages" : "civic",
  );
  const [period, setPeriod] = useState<EditorAnalyticsPeriod>("30d");
  const [traffic, setTraffic] = useState<EditorCountryTrafficAnalyticsResponse | null>(null);
  const [pages, setPages] = useState<EditorCountryPageAnalyticsResponse | null>(null);
  const [civic, setCivic] = useState<CivicActivityAnalyticsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);

    const load = async () => {
      if (view === "traffic" && canTraffic) {
        const result = await fetchEditorTrafficAnalytics(period);
        if (!cancelled) setTraffic(result);
        return;
      }
      if (view === "pages" && canPages) {
        const result = await fetchEditorPageAnalytics(period);
        if (!cancelled) setPages(result);
        return;
      }
      if (view === "civic" && canCivic) {
        const result = await fetchEditorCivicActivity(period);
        if (!cancelled) setCivic(result);
      }
    };

    void load()
      .catch((err: unknown) => {
        if (!cancelled) setError(formatAuthFormError(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [view, period, canTraffic, canPages, canCivic]);

  return (
    <ProfileSection title={t("nav.analytics")}>
      <div className="editor-panel__filters" role="tablist" aria-label={t("analyticsViewsAria")}>
        {canTraffic ? (
          <button type="button" onClick={() => setView("traffic")} aria-pressed={view === "traffic"}>
            {t("nav.traffic")}
          </button>
        ) : null}
        {canPages ? (
          <button type="button" onClick={() => setView("pages")} aria-pressed={view === "pages"}>
            {t("nav.pageViews")}
          </button>
        ) : null}
        {canCivic ? (
          <button type="button" onClick={() => setView("civic")} aria-pressed={view === "civic"}>
            {t("nav.civicActivity")}
          </button>
        ) : null}
      </div>

      <label>
        {t("period")}
        <select
          value={period}
          onChange={(event) => setPeriod(event.target.value as EditorAnalyticsPeriod)}
        >
          <option value="30d">{t("period30d")}</option>
          <option value="90d">{t("period90d")}</option>
          <option value="12m">{t("period12m")}</option>
          <option value="all">{t("periodAll")}</option>
        </select>
      </label>

      {loading ? <p className="hu-body">{t("sectionLoading")}</p> : null}
      {error ? <p className="hu-body">{error}</p> : null}

      {!loading && !error && view === "traffic" && traffic ? (
        <>
          <p className="hu-caption">{t("trafficOriginHint")}</p>
          <ul className="editor-panel__stats">
            <li>
              <span>{t("pageViews")}</span>
              <strong>{traffic.views}</strong>
            </li>
            <li>
              <span>
                {traffic.visitorsAreSummedDailyUniques ? t("summedDailyVisitors") : t("visitors")}
              </span>
              <strong>{traffic.visitors}</strong>
            </li>
            <li>
              <span>{t("sessions")}</span>
              <strong>{traffic.sessions}</strong>
            </li>
          </ul>
          {traffic.visitorsAreSummedDailyUniques ? (
            <p className="hu-caption">{t("summedDailyVisitorsHint")}</p>
          ) : null}
          {traffic.comparison ? (
            <p className="hu-caption">
              {t("previousPeriod")}: {t("pageViews")} {traffic.comparison.previousViews},{" "}
              {t("visitors")} {traffic.comparison.previousVisitors}
              {traffic.comparison.viewsChangePercent != null
                ? ` (${traffic.comparison.viewsChangePercent}%)`
                : traffic.comparison.viewsIsNew
                  ? ` (${t("newActivity")})`
                  : ""}
            </p>
          ) : null}
          <TrafficInsightsTrendChart
            points={traffic.trend}
            emptyMessage={t("analyticsEmpty")}
            seriesLabels={{
              views: t("pageViews"),
              visitors: traffic.visitorsAreSummedDailyUniques
                ? t("summedDailyVisitors")
                : t("visitors"),
              sessions: t("sessions"),
            }}
          />
        </>
      ) : null}

      {!loading && !error && view === "pages" && pages ? (
        <>
          <p className="hu-caption">{t("contentTerritoryHint")}</p>
          <p className="hu-caption">{t("pageHistoryHint")}</p>
          {pages.pathAggregationTruncated ? (
            <p className="hu-caption">{t("pageAggregationTruncated")}</p>
          ) : null}
          <ul className="editor-panel__stats">
            <li>
              <span>{t("countryPageViews")}</span>
              <strong>{formatMetric(pages.countryPageViews, t("unavailable"))}</strong>
            </li>
            <li>
              <span>{t("regionPageViews")}</span>
              <strong>{formatMetric(pages.regionPageViews, t("unavailable"))}</strong>
            </li>
            <li>
              <span>{t("communityPageViews")}</span>
              <strong>{formatMetric(pages.communityPageViews, t("unavailable"))}</strong>
            </li>
          </ul>
          {pages.topPages.length === 0 ? (
            <p className="hu-caption">{t("analyticsEmpty")}</p>
          ) : (
            <div className="editor-panel__table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>{t("path")}</th>
                    <th>{t("pageViews")}</th>
                    <th>{t("visitors")}</th>
                  </tr>
                </thead>
                <tbody>
                  {pages.topPages.map((row) => (
                    <tr key={row.path}>
                      <td>{row.path}</td>
                      <td>{row.views}</td>
                      <td>{row.visitors}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <TrafficInsightsTrendChart
            points={pages.trend}
            emptyMessage={t("analyticsEmpty")}
            seriesLabels={{
              views: t("pageViews"),
              visitors: t("visitors"),
              sessions: t("sessions"),
            }}
          />
        </>
      ) : null}

      {!loading && !error && view === "civic" && civic ? (
        <>
          <p className="hu-caption">{t("civicInventoryHint")}</p>
          <ul className="editor-panel__stats">
            {(
              [
                ["participants", civic.inventory.participants],
                ["members", civic.inventory.members],
                ["publishedStandardInitiatives", civic.inventory.publishedStandardInitiatives],
                ["publicChoiceElections", civic.inventory.publicChoiceElections],
                ["initiativeSupportSignals", civic.inventory.initiativeSupportSignals],
                ["discussionComments", civic.inventory.discussionComments],
                ["publicChoiceVotes", civic.inventory.publicChoiceVotes],
                ["publicChoiceCandidateSelections", civic.inventory.publicChoiceCandidateSelections],
                ["publicChoiceUniqueParticipants", civic.inventory.publicChoiceUniqueParticipants],
                ["collectiveDecisions", civic.inventory.collectiveDecisions],
                ["implementationCommitments", civic.inventory.implementationCommitments],
                ["implementationTracking", civic.inventory.implementationTracking],
                ["officialResponses", civic.inventory.officialResponses],
                ["publicImpacts", civic.inventory.publicImpacts],
                ["civicArchiveRecords", civic.inventory.civicArchiveRecords],
              ] as const
            ).map(([key, metric]) => (
              <li key={key}>
                <span>{t(`metrics.${key}`)}</span>
                <strong>{formatMetric(metric, t("unavailable"))}</strong>
              </li>
            ))}
          </ul>
          <p className="hu-caption">{t("civicPeriodHint")}</p>
          <ul className="editor-panel__stats">
            {(
              [
                ["initiativeSupportSignals", civic.periodEvents.initiativeSupportSignals],
                ["discussionComments", civic.periodEvents.discussionComments],
                ["publicChoiceVotes", civic.periodEvents.publicChoiceVotes],
                ["publicChoiceCandidateSelections", civic.periodEvents.publicChoiceCandidateSelections],
                ["publicChoiceUniqueParticipants", civic.periodEvents.publicChoiceUniqueParticipants],
              ] as const
            ).map(([key, metric]) => (
              <li key={`period-${key}`}>
                <span>{t(`metrics.${key}`)}</span>
                <strong>{formatMetric(metric, t("unavailable"))}</strong>
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </ProfileSection>
  );
}
