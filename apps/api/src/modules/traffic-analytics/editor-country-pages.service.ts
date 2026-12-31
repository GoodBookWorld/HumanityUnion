/**
 * HU-EDITOR-PANEL-03 — COUNTRY content-territory page analytics for Editors.
 * Visitor origin is independent. Historical coverage is limited to retained raw events.
 */
import type {
  EditorAnalyticsPeriod,
  EditorCountryPageAnalyticsResponse,
  EditorTerritorialPageRow,
  TrafficPeriodComparison,
  TrafficTrendPoint,
} from "@hu/types";
import {
  EDITOR_ANALYTICS_PERIODS,
  EDITOR_PAGE_ANALYTICS_RETENTION_DAYS,
  EDITOR_PAGE_PATH_AGGREGATION_LIMIT,
} from "@hu/types";

import { isMongoConfigured } from "../../infrastructure/mongodb/mongo-config.js";
import { assertActiveCountryEditorCapability } from "../editor-grants/editor-grant.authorization.js";
import { rejectForgedEditorCountryParameter } from "../editor-grants/editor-country-scope.js";
import { resolveTerritorialPageAttribution } from "../editor-grants/editor-page-attribution.js";
import { EDITOR_PAGE_ANALYTICS_METRIC_KIND } from "../editor-grants/editor-territorial-read.contracts.js";
import { utcDayKey } from "./traffic-aggregate.repository.js";
import {
  aggregateTrafficPathDailyTrend,
  aggregateTrafficPathViews,
} from "./traffic-analytics.repository.js";
import {
  eachUtcDay,
  percentChange,
  resolveInsightsPeriodWindow,
} from "./traffic-insights-period.js";

function addUtcDays(day: string, delta: number): string {
  const [y, m, d] = day.split("-").map(Number);
  const date = new Date(Date.UTC(y!, m! - 1, d!));
  date.setUTCDate(date.getUTCDate() + delta);
  return utcDayKey(date);
}

function availableMetric(value: number): EditorCountryPageAnalyticsResponse["countryPageViews"] {
  return { available: true, value, kind: "period-event" };
}

function comparisonFromTotals(
  currentViews: number,
  previousViews: number,
  currentVisitors: number,
  previousVisitors: number,
): TrafficPeriodComparison {
  const viewsDelta = percentChange(currentViews, previousViews);
  const visitorsDelta = percentChange(currentVisitors, previousVisitors);
  return {
    previousViews,
    previousVisitors,
    previousSessions: 0,
    viewsChangePercent: viewsDelta.percent,
    visitorsChangePercent: visitorsDelta.percent,
    sessionsChangePercent: null,
    viewsIsNew: viewsDelta.isNew,
    visitorsIsNew: visitorsDelta.isNew,
    sessionsIsNew: false,
  };
}

function clampRawWindow(input: {
  startInclusive: Date | null;
  endExclusive: Date;
  endDay: string;
}): { start: Date; end: Date; startDay: string; coverageLimited: boolean } {
  const retentionStartDay = addUtcDays(input.endDay, -(EDITOR_PAGE_ANALYTICS_RETENTION_DAYS - 1));
  const retentionStart = new Date(`${retentionStartDay}T00:00:00.000Z`);
  if (!input.startInclusive || input.startInclusive < retentionStart) {
    return {
      start: retentionStart,
      end: input.endExclusive,
      startDay: retentionStartDay,
      coverageLimited: true,
    };
  }
  return {
    start: input.startInclusive,
    end: input.endExclusive,
    startDay: utcDayKey(input.startInclusive),
    coverageLimited: false,
  };
}

export async function getEditorCountryPageAnalytics(input: {
  actorUserId: string;
  period: EditorAnalyticsPeriod;
  clientCountryCode?: string | null;
  now?: Date;
}): Promise<EditorCountryPageAnalyticsResponse> {
  const { countryCode } = await assertActiveCountryEditorCapability({
    actorUserId: input.actorUserId,
    capability: "ANALYTICS_PAGES_READ",
  });
  rejectForgedEditorCountryParameter({
    grantCountryCode: countryCode,
    clientCountryCode: input.clientCountryCode,
  });

  if (!isMongoConfigured()) {
    throw new Error("Page analytics unavailable.");
  }

  const now = input.now ?? new Date();
  const window = resolveInsightsPeriodWindow(input.period, now);
  const raw = clampRawWindow({
    startInclusive: window.startInclusive,
    endExclusive: window.endExclusive,
    endDay: window.endDay,
  });

  const pathRowsWithSentinel = await aggregateTrafficPathViews(
    raw.start,
    raw.end,
    EDITOR_PAGE_PATH_AGGREGATION_LIMIT + 1,
  );
  const pathAggregationTruncated = pathRowsWithSentinel.length > EDITOR_PAGE_PATH_AGGREGATION_LIMIT;
  const pathRows = pathRowsWithSentinel.slice(0, EDITOR_PAGE_PATH_AGGREGATION_LIMIT);

  const merged = new Map<string, EditorTerritorialPageRow>();
  const territorialPaths: string[] = [];
  for (const row of pathRows) {
    const attribution = resolveTerritorialPageAttribution(row.path);
    if (!attribution.attributed || attribution.countryCode !== countryCode) {
      continue;
    }
    territorialPaths.push(row.path);
    const existing = merged.get(attribution.canonicalPath);
    if (existing) {
      merged.set(attribution.canonicalPath, {
        ...existing,
        views: existing.views + row.views,
        visitors: existing.visitors + row.visitors,
      });
    } else {
      merged.set(attribution.canonicalPath, {
        path: attribution.canonicalPath,
        level: attribution.level,
        countryCode: attribution.countryCode,
        ...(attribution.regionCode ? { regionCode: attribution.regionCode } : {}),
        ...(attribution.communitySlug ? { communitySlug: attribution.communitySlug } : {}),
        views: row.views,
        visitors: row.visitors,
      });
    }
  }

  const pages = [...merged.values()].sort((left, right) => right.views - left.views || left.path.localeCompare(right.path));
  const countryPageViews = pages.filter((page) => page.level === "country").reduce((sum, page) => sum + page.views, 0);
  const regionPageViews = pages.filter((page) => page.level === "region").reduce((sum, page) => sum + page.views, 0);
  const communityPageViews = pages.filter((page) => page.level === "community").reduce((sum, page) => sum + page.views, 0);

  const daily = await aggregateTrafficPathDailyTrend(raw.start, raw.end, territorialPaths);
  const byDay = new Map(daily.map((row) => [row.day, row]));
  const trend: TrafficTrendPoint[] = eachUtcDay(raw.startDay, window.endDay).map((day) => {
    const row = byDay.get(day);
    return {
      bucket: day,
      label: day,
      views: row?.views ?? 0,
      visitors: row?.visitors ?? 0,
      sessions: row?.sessions ?? 0,
    };
  });

  let comparison: TrafficPeriodComparison | null = null;
  if (window.previous && !raw.coverageLimited && !pathAggregationTruncated) {
    const previousStart = new Date(`${window.previous.startDay}T00:00:00.000Z`);
    const previousEnd = new Date(`${addUtcDays(window.previous.endDay, 1)}T00:00:00.000Z`);
    const previousPathsWithSentinel = await aggregateTrafficPathViews(
      previousStart,
      previousEnd,
      EDITOR_PAGE_PATH_AGGREGATION_LIMIT + 1,
    );
    if (previousPathsWithSentinel.length <= EDITOR_PAGE_PATH_AGGREGATION_LIMIT) {
      const previousPaths = previousPathsWithSentinel;
      let previousViews = 0;
      let previousVisitors = 0;
      for (const row of previousPaths) {
        const attribution = resolveTerritorialPageAttribution(row.path);
        if (attribution.attributed && attribution.countryCode === countryCode) {
          previousViews += row.views;
          previousVisitors += row.visitors;
        }
      }
      comparison = comparisonFromTotals(
        countryPageViews + regionPageViews + communityPageViews,
        previousViews,
        pages.reduce((sum, page) => sum + page.visitors, 0),
        previousVisitors,
      );
    }
  }

  return {
    metricKind: EDITOR_PAGE_ANALYTICS_METRIC_KIND,
    countryCode,
    period: window.period,
    periodLabel: window.periodLabel,
    periodStart: raw.start.toISOString(),
    periodEnd: window.endExclusive.toISOString(),
    historicalCoverage: {
      rawEventRetentionDays: EDITOR_PAGE_ANALYTICS_RETENTION_DAYS,
      available: true,
      coverageStart: raw.start.toISOString(),
      coverageEnd: window.endExclusive.toISOString(),
      limitation:
        "Page analytics use retained raw traffic events only. Historical coverage beyond 90 days is unavailable.",
    },
    countryPageViews: pathAggregationTruncated
      ? {
          available: false,
          reason:
            "Page analytics path aggregation reached its safety bound. Totals are incomplete and are not shown as complete.",
          kind: "period-event",
        }
      : availableMetric(countryPageViews),
    regionPageViews: pathAggregationTruncated
      ? {
          available: false,
          reason:
            "Page analytics path aggregation reached its safety bound. Totals are incomplete and are not shown as complete.",
          kind: "period-event",
        }
      : availableMetric(regionPageViews),
    communityPageViews: pathAggregationTruncated
      ? {
          available: false,
          reason:
            "Page analytics path aggregation reached its safety bound. Totals are incomplete and are not shown as complete.",
          kind: "period-event",
        }
      : availableMetric(communityPageViews),
    topPages: pages.slice(0, 50),
    trend,
    comparison,
    collapsedInitiativePathsExcluded: true,
    visitorOriginIndependent: true,
    pathAggregationTruncated,
    availablePeriods: EDITOR_ANALYTICS_PERIODS,
  };
}
