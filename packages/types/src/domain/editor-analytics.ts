/**
 * HU-EDITOR-PANEL-03 — territorial analytics, civic activity, geographic development,
 * and Regional Development Program overview contracts.
 *
 * Visitor-origin and content-territory metrics remain distinct.
 * Unavailable metrics are never represented as measured zeros.
 */

import type { TrafficInsightsPeriod, TrafficPeriodComparison, TrafficTrendPoint } from "./traffic-analytics.js";

export type CivicMetricKind = "inventory" | "period-event";

export type CivicMetricValue =
  | {
      available: true;
      value: number;
      kind: CivicMetricKind;
    }
  | {
      available: false;
      reason: string;
      kind: CivicMetricKind;
    };

export type EditorAnalyticsPeriod = TrafficInsightsPeriod;

export const EDITOR_ANALYTICS_PERIODS: readonly EditorAnalyticsPeriod[] = [
  "30d",
  "90d",
  "12m",
  "all",
] as const;

export const EDITOR_PAGE_ANALYTICS_RETENTION_DAYS = 90;
export const EDITOR_SMALL_GROUP_THRESHOLD = 3;
export const EDITOR_PAGE_PATH_AGGREGATION_LIMIT = 4000;

export interface EditorCountryTrafficAnalyticsResponse {
  readonly metricKind: "visitor-origin";
  readonly countryCode: string;
  readonly period: EditorAnalyticsPeriod;
  readonly periodLabel: string;
  readonly periodStart: string | null;
  readonly periodEnd: string;
  readonly bucketGranularity: "day" | "month";
  readonly views: number;
  readonly visitors: number;
  readonly sessions: number;
  readonly visitorsAreSummedDailyUniques: boolean;
  readonly unknownOriginExcluded: true;
  readonly allTimeExactVisitorsAvailable: false;
  readonly trend: readonly TrafficTrendPoint[];
  readonly comparison: TrafficPeriodComparison | null;
  readonly availablePeriods: readonly EditorAnalyticsPeriod[];
}

export interface EditorTerritorialPageRow {
  readonly path: string;
  readonly level: "country" | "region" | "community";
  readonly countryCode: string;
  readonly regionCode?: string;
  readonly communitySlug?: string;
  readonly views: number;
  readonly visitors: number;
}

export interface EditorCountryPageAnalyticsResponse {
  readonly metricKind: "content-territory";
  readonly countryCode: string;
  readonly period: EditorAnalyticsPeriod;
  readonly periodLabel: string;
  readonly periodStart: string | null;
  readonly periodEnd: string;
  readonly historicalCoverage: {
    readonly rawEventRetentionDays: typeof EDITOR_PAGE_ANALYTICS_RETENTION_DAYS;
    readonly available: boolean;
    readonly coverageStart: string | null;
    readonly coverageEnd: string;
    readonly limitation: string;
  };
  readonly countryPageViews: CivicMetricValue;
  readonly regionPageViews: CivicMetricValue;
  readonly communityPageViews: CivicMetricValue;
  readonly topPages: readonly EditorTerritorialPageRow[];
  readonly trend: readonly TrafficTrendPoint[];
  readonly comparison: TrafficPeriodComparison | null;
  readonly collapsedInitiativePathsExcluded: true;
  readonly visitorOriginIndependent: true;
  readonly pathAggregationTruncated: boolean;
  readonly availablePeriods: readonly EditorAnalyticsPeriod[];
}

export interface CivicActivityMetricInventory {
  readonly participants: CivicMetricValue;
  readonly members: CivicMetricValue;
  readonly publishedStandardInitiatives: CivicMetricValue;
  readonly publicChoiceElections: CivicMetricValue;
  readonly initiativeSupportSignals: CivicMetricValue;
  readonly discussionComments: CivicMetricValue;
  readonly publicChoiceVotes: CivicMetricValue;
  readonly publicChoiceCandidateSelections: CivicMetricValue;
  readonly publicChoiceUniqueParticipants: CivicMetricValue;
  readonly collectiveDecisions: CivicMetricValue;
  readonly implementationCommitments: CivicMetricValue;
  readonly implementationTracking: CivicMetricValue;
  readonly officialResponses: CivicMetricValue;
  readonly publicImpacts: CivicMetricValue;
  readonly civicArchiveRecords: CivicMetricValue;
}

export interface CivicActivityPeriodEvents {
  readonly initiativeSupportSignals: CivicMetricValue;
  readonly discussionComments: CivicMetricValue;
  readonly publicChoiceVotes: CivicMetricValue;
  readonly publicChoiceCandidateSelections: CivicMetricValue;
  readonly publicChoiceUniqueParticipants: CivicMetricValue;
  readonly collectiveDecisionsOpened: CivicMetricValue;
  readonly implementationCommitmentsPublished: CivicMetricValue;
  readonly officialResponsesPublished: CivicMetricValue;
  readonly publicImpactsPublished: CivicMetricValue;
  readonly civicArchiveRecordsArchived: CivicMetricValue;
}

export interface CivicActivityAnalyticsResponse {
  readonly scope: "platform" | "country";
  readonly countryCode: string | null;
  readonly period: EditorAnalyticsPeriod;
  readonly periodLabel: string;
  readonly periodStart: string | null;
  readonly periodEnd: string;
  readonly inventory: CivicActivityMetricInventory;
  readonly periodEvents: CivicActivityPeriodEvents;
  readonly worldScopedInitiativesIncluded: boolean;
  readonly historicalSnapshotsReconstructed: false;
  readonly comparison: {
    readonly previousPeriodEvents: CivicActivityPeriodEvents;
    readonly votesChangePercent: number | null;
    readonly commentsChangePercent: number | null;
    readonly supportChangePercent: number | null;
    readonly votesIsNew: boolean;
    readonly commentsIsNew: boolean;
    readonly supportIsNew: boolean;
  } | null;
  readonly availablePeriods: readonly EditorAnalyticsPeriod[];
}

export interface EditorGeoDevelopmentMetric {
  readonly participants: CivicMetricValue;
  readonly members: CivicMetricValue;
  readonly standardInitiatives: CivicMetricValue;
  readonly publicChoiceElections: CivicMetricValue;
}

export interface EditorGeoDevelopmentRegionRow {
  readonly regionCode: string;
  readonly regionLabel: string;
  readonly visibleParticipants: CivicMetricValue;
  readonly visibleMembers: CivicMetricValue;
  readonly populationParticipants: CivicMetricValue;
  readonly populationMembers: CivicMetricValue;
  readonly standardInitiatives: CivicMetricValue;
  readonly publicChoiceElections: CivicMetricValue;
}

export interface EditorGeoDevelopmentCommunityRow {
  readonly communitySlug: string;
  readonly communityLabel: string;
  readonly regionCode: string;
  readonly visibleParticipants: CivicMetricValue;
  readonly visibleMembers: CivicMetricValue;
  readonly populationParticipants: CivicMetricValue;
  readonly populationMembers: CivicMetricValue;
  readonly standardInitiatives: CivicMetricValue;
  readonly publicChoiceElections: CivicMetricValue;
}

export interface EditorGeoDevelopmentResponse {
  readonly countryCode: string;
  readonly overview: {
    readonly participants: CivicMetricValue;
    readonly members: CivicMetricValue;
    readonly standardInitiatives: CivicMetricValue;
    readonly publicChoiceElections: CivicMetricValue;
    readonly visibleDirectoryParticipants: CivicMetricValue;
    readonly visibleDirectoryMembers: CivicMetricValue;
  };
  readonly regions: readonly EditorGeoDevelopmentRegionRow[];
  readonly communities: readonly EditorGeoDevelopmentCommunityRow[];
  readonly regionTotal: number;
  readonly communityTotal: number;
  readonly limit: number;
  readonly offset: number;
  readonly hasMoreRegions: boolean;
  readonly hasMoreCommunities: boolean;
}

export interface RrpOverviewStatusCount {
  readonly status: string;
  readonly count: CivicMetricValue;
}

export interface RrpOverviewCountryCount {
  readonly countryCode: string;
  readonly applications: CivicMetricValue;
  readonly activeAppointments: CivicMetricValue;
}

export interface RrpOverviewTrendPoint {
  readonly bucket: string;
  readonly label: string;
  readonly applications: number;
}

export interface AdminRrpOverviewResponse {
  readonly applicationsReceived: CivicMetricValue;
  readonly statusDistribution: readonly RrpOverviewStatusCount[];
  readonly approvedApplications: CivicMetricValue;
  readonly activeAppointments: CivicMetricValue;
  readonly countryDistribution: readonly RrpOverviewCountryCount[];
  readonly regionalCoverage: CivicMetricValue;
  readonly communityCoverage: CivicMetricValue;
  readonly trend: readonly RrpOverviewTrendPoint[];
  readonly includesHiddenTestApplications: true;
}

export interface EditorRrpPublicRepresentative {
  readonly name: string;
  readonly roleOrPosition?: string | null;
  readonly entryType: "TEAM_MEMBER" | "PARTNER";
  readonly websiteUrl?: string | null;
}

export interface EditorRrpOverviewResponse {
  readonly accessKind: "aggregate-plus-public-representatives";
  readonly countryCode: string;
  readonly applicationsReceived: CivicMetricValue;
  readonly statusDistribution: readonly RrpOverviewStatusCount[];
  readonly approvedApplications: CivicMetricValue;
  readonly activeAppointments: CivicMetricValue;
  readonly regionalCoverage: CivicMetricValue;
  readonly communityCoverage: CivicMetricValue;
  readonly publicRepresentatives: readonly EditorRrpPublicRepresentative[];
  readonly publicProgramHref: "/regional-program";
  readonly hiddenTestApplicationsExcluded: true;
}
