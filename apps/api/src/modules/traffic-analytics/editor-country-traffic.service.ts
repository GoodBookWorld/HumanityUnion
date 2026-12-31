/**
 * HU-EDITOR-PANEL-03 — COUNTRY visitor-origin traffic analytics for Editors.
 * Unknown visitor-origin geography is excluded. Global datasets are not returned.
 */
import type {
  EditorAnalyticsPeriod,
  EditorCountryTrafficAnalyticsResponse,
  TrafficPeriodComparison,
  TrafficTrendPoint,
} from "@hu/types";
import { EDITOR_ANALYTICS_PERIODS } from "@hu/types";

import { isMongoConfigured } from "../../infrastructure/mongodb/mongo-config.js";
import { assertActiveCountryEditorCapability } from "../editor-grants/editor-grant.authorization.js";
import { rejectForgedEditorCountryParameter } from "../editor-grants/editor-country-scope.js";
import { EDITOR_TRAFFIC_METRIC_KIND } from "../editor-grants/editor-territorial-read.contracts.js";
import {
  listCountryAggregatesBetween,
  sumCountryAggregatesBetween,
  utcDayKey,
  type TrafficDailyAggregateDocument,
} from "./traffic-aggregate.repository.js";
import {
  aggregateTrafficDailyTrendForCountry,
  aggregateTrafficSummaryForCountry,
} from "./traffic-analytics.repository.js";
import {
  eachUtcDay,
  eachUtcMonth,
  formatDayLabel,
  formatMonthLabel,
  monthKeyFromDay,
  percentChange,
  resolveInsightsPeriodWindow,
} from "./traffic-insights-period.js";

const RAW_EVENT_RETENTION_DAYS = 90;

function comparisonFromTotals(
  current: { views: number; visitors: number; sessions: number },
  previous: { views: number; visitors: number; sessions: number },
): TrafficPeriodComparison {
  const viewsDelta = percentChange(current.views, previous.views);
  const visitorsDelta = percentChange(current.visitors, previous.visitors);
  const sessionsDelta = percentChange(current.sessions, previous.sessions);
  return {
    previousViews: previous.views,
    previousVisitors: previous.visitors,
    previousSessions: previous.sessions,
    viewsChangePercent: viewsDelta.percent,
    visitorsChangePercent: visitorsDelta.percent,
    sessionsChangePercent: sessionsDelta.percent,
    viewsIsNew: viewsDelta.isNew,
    visitorsIsNew: visitorsDelta.isNew,
    sessionsIsNew: sessionsDelta.isNew,
  };
}

function dailyTrendFromRows(
  startDay: string,
  endDay: string,
  rows: Array<{ day: string; views: number; visitors: number; sessions: number }>,
): TrafficTrendPoint[] {
  const byDay = new Map(rows.map((row) => [row.day, row]));
  return eachUtcDay(startDay, endDay).map((day) => {
    const row = byDay.get(day);
    return {
      bucket: day,
      label: formatDayLabel(day),
      views: row?.views ?? 0,
      visitors: row?.visitors ?? 0,
      sessions: row?.sessions ?? 0,
    };
  });
}

function monthlyTrendFromDaily(
  startDay: string,
  endDay: string,
  rows: TrafficDailyAggregateDocument[] | Array<{ day: string; views: number; visitors: number; sessions: number }>,
): TrafficTrendPoint[] {
  const months = eachUtcMonth(startDay, endDay);
  const totals = new Map<string, { views: number; visitors: number; sessions: number }>();
  for (const month of months) {
    totals.set(month, { views: 0, visitors: 0, sessions: 0 });
  }
  for (const row of rows) {
    const month = monthKeyFromDay(row.day);
    const bucket = totals.get(month);
    if (!bucket) {
      continue;
    }
    bucket.views += row.views;
    bucket.visitors += row.visitors;
    bucket.sessions += row.sessions;
  }
  return months.map((month) => {
    const bucket = totals.get(month)!;
    return {
      bucket: month,
      label: formatMonthLabel(month),
      views: bucket.views,
      visitors: bucket.visitors,
      sessions: bucket.sessions,
    };
  });
}

function addUtcDays(day: string, delta: number): string {
  const [y, m, d] = day.split("-").map(Number);
  const date = new Date(Date.UTC(y!, m! - 1, d!));
  date.setUTCDate(date.getUTCDate() + delta);
  return utcDayKey(date);
}

export async function getEditorCountryTrafficAnalytics(input: {
  actorUserId: string;
  period: EditorAnalyticsPeriod;
  clientCountryCode?: string | null;
  now?: Date;
}): Promise<EditorCountryTrafficAnalyticsResponse> {
  const { countryCode } = await assertActiveCountryEditorCapability({
    actorUserId: input.actorUserId,
    capability: "ANALYTICS_TRAFFIC_READ",
  });
  rejectForgedEditorCountryParameter({
    grantCountryCode: countryCode,
    clientCountryCode: input.clientCountryCode,
  });

  if (!isMongoConfigured()) {
    throw new Error("Traffic analytics unavailable.");
  }

  const now = input.now ?? new Date();
  const window = resolveInsightsPeriodWindow(input.period, now);
  const rawCutoffDay = addUtcDays(window.endDay, -(RAW_EVENT_RETENTION_DAYS - 1));
  const useRawEvents =
    window.startDay !== null && window.startDay >= rawCutoffDay && window.bucketGranularity === "day";

  let views = 0;
  let visitors = 0;
  let sessions = 0;
  let visitorsAreSummedDailyUniques = false;
  let trend: TrafficTrendPoint[] = [];
  let comparison: TrafficPeriodComparison | null = null;

  if (useRawEvents && window.startInclusive) {
    const summary = await aggregateTrafficSummaryForCountry(
      window.startInclusive,
      window.endExclusive,
      countryCode,
    );
    views = summary.views;
    visitors = summary.visitors;
    sessions = summary.sessions;
    const daily = await aggregateTrafficDailyTrendForCountry(
      window.startInclusive,
      window.endExclusive,
      countryCode,
    );
    trend = dailyTrendFromRows(window.startDay!, window.endDay, daily);
    if (window.previous) {
      const previousSummary = await aggregateTrafficSummaryForCountry(
        new Date(`${window.previous.startDay}T00:00:00.000Z`),
        new Date(`${addUtcDays(window.previous.endDay, 1)}T00:00:00.000Z`),
        countryCode,
      );
      comparison = comparisonFromTotals(summary, previousSummary);
    }
  } else {
    const rangeStartDay = window.startDay ?? addUtcDays(window.endDay, -364);
    const rows = await listCountryAggregatesBetween(countryCode, rangeStartDay, window.endDay);
    const totals =
      window.startDay === null
        ? await sumCountryAggregatesBetween(countryCode, "0000-01-01", window.endDay)
        : await sumCountryAggregatesBetween(countryCode, window.startDay, window.endDay);
    views = totals.views;
    visitors = totals.visitors;
    sessions = totals.sessions;
    visitorsAreSummedDailyUniques = true;
    trend =
      window.bucketGranularity === "month"
        ? monthlyTrendFromDaily(rangeStartDay, window.endDay, rows)
        : dailyTrendFromRows(rangeStartDay, window.endDay, rows);
    if (window.previous) {
      const previousTotals = await sumCountryAggregatesBetween(
        countryCode,
        window.previous.startDay,
        window.previous.endDay,
      );
      comparison = comparisonFromTotals(totals, previousTotals);
    }
  }

  return {
    metricKind: EDITOR_TRAFFIC_METRIC_KIND,
    countryCode,
    period: window.period,
    periodLabel: window.periodLabel,
    periodStart: window.startInclusive?.toISOString() ?? null,
    periodEnd: window.endExclusive.toISOString(),
    bucketGranularity: window.bucketGranularity,
    views,
    visitors,
    sessions,
    visitorsAreSummedDailyUniques,
    unknownOriginExcluded: true,
    allTimeExactVisitorsAvailable: false,
    trend,
    comparison,
    availablePeriods: EDITOR_ANALYTICS_PERIODS,
  };
}
