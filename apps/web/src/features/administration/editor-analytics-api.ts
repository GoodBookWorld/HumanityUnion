import type {
  CivicActivityAnalyticsResponse,
  EditorAnalyticsPeriod,
  EditorCountryPageAnalyticsResponse,
  EditorCountryTrafficAnalyticsResponse,
  EditorGeoDevelopmentResponse,
  EditorRrpOverviewResponse,
} from "@hu/types";

import { apiRequest } from "../../lib/api-client";

function periodQuery(period: EditorAnalyticsPeriod): string {
  return `period=${encodeURIComponent(period)}`;
}

export async function fetchEditorTrafficAnalytics(
  period: EditorAnalyticsPeriod,
): Promise<EditorCountryTrafficAnalyticsResponse> {
  return apiRequest(`/api/v1/workspace/editor/analytics/traffic?${periodQuery(period)}`);
}

export async function fetchEditorPageAnalytics(
  period: EditorAnalyticsPeriod,
): Promise<EditorCountryPageAnalyticsResponse> {
  return apiRequest(`/api/v1/workspace/editor/analytics/pages?${periodQuery(period)}`);
}

export async function fetchEditorCivicActivity(
  period: EditorAnalyticsPeriod,
): Promise<CivicActivityAnalyticsResponse> {
  return apiRequest(`/api/v1/workspace/editor/analytics/civic-activity?${periodQuery(period)}`);
}

export async function fetchEditorGeoDevelopment(input: {
  search?: string;
  regionCode?: string;
  communityCode?: string;
  sort?: string;
  limit?: number;
  offset?: number;
}): Promise<EditorGeoDevelopmentResponse> {
  const params = new URLSearchParams();
  if (input.search) params.set("search", input.search);
  if (input.regionCode) params.set("regionCode", input.regionCode);
  if (input.communityCode) params.set("communityCode", input.communityCode);
  if (input.sort) params.set("sort", input.sort);
  if (input.limit != null) params.set("limit", String(input.limit));
  if (input.offset != null) params.set("offset", String(input.offset));
  const query = params.toString();
  return apiRequest(`/api/v1/workspace/editor/geo-development${query ? `?${query}` : ""}`);
}

export async function fetchEditorRrpOverview(): Promise<EditorRrpOverviewResponse> {
  return apiRequest("/api/v1/workspace/editor/rrp-overview");
}

export async function fetchAdminCivicActivity(
  period: EditorAnalyticsPeriod,
): Promise<CivicActivityAnalyticsResponse> {
  return apiRequest(`/api/v1/admin/analytics/civic-activity?${periodQuery(period)}`);
}

export async function fetchAdminRrpOverview(): Promise<import("@hu/types").AdminRrpOverviewResponse> {
  return apiRequest("/api/v1/admin/rrp-applications/overview");
}
