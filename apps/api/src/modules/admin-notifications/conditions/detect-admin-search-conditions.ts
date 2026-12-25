/**
 * AUTO-07B.4B — Search synchronization and Google sitemap detectors.
 * Uses stored status only. Never-synced and disabled sync do not open incidents.
 */
import type { GoogleSitemapStatus } from "../../seo-search-performance/search-performance.types.js";
import type { SearchProviderStatus } from "../../seo-search-performance/search-performance.service.js";
import type { AdminConditionDetection, DetectedAdminCondition } from "./admin-condition.types.js";

export const ADMIN_SEARCH_GOOGLE_CONDITION_KEY = "search:google" as const;
export const ADMIN_SEARCH_BING_CONDITION_KEY = "search:bing" as const;
export const ADMIN_SEARCH_GOOGLE_SITEMAPS_CONDITION_KEY = "search:google-sitemaps" as const;
export const ADMIN_SEARCH_PERFORMANCE_HREF = "/admin/seo?view=search-performance";

export const ADMIN_SEARCH_CONDITION_KEYS = [
  ADMIN_SEARCH_GOOGLE_CONDITION_KEY,
  ADMIN_SEARCH_BING_CONDITION_KEY,
  ADMIN_SEARCH_GOOGLE_SITEMAPS_CONDITION_KEY,
] as const;

export interface AdminSearchProviderEvidence {
  readonly configured: boolean;
  readonly status: SearchProviderStatus;
}

export interface AdminGoogleSitemapEvidence {
  readonly status: SearchProviderStatus;
  readonly snapshotExpiresAt: string | null;
  readonly sitemaps: readonly GoogleSitemapStatus[] | null;
}

function searchCondition(
  dedupeKey: typeof ADMIN_SEARCH_GOOGLE_CONDITION_KEY | typeof ADMIN_SEARCH_BING_CONDITION_KEY,
  providerLabel: string,
  evidence: AdminSearchProviderEvidence,
): DetectedAdminCondition | null {
  if (evidence.status === "error") {
    return {
      dedupeKey,
      severity: "critical",
      title: `${providerLabel} search synchronization failed`,
      targetLabel: `${providerLabel} Search Console synchronization is in error.`,
      targetHref: ADMIN_SEARCH_PERFORMANCE_HREF,
    };
  }
  if (evidence.status === "stale") {
    return {
      dedupeKey,
      severity: "warning",
      title: `${providerLabel} search data is stale`,
      targetLabel: `${providerLabel} search performance data is older than 36 hours.`,
      targetHref: ADMIN_SEARCH_PERFORMANCE_HREF,
    };
  }
  if (evidence.status === "not_configured" || !evidence.configured) {
    return {
      dedupeKey,
      severity: "warning",
      title: `${providerLabel} search is not configured`,
      targetLabel: `${providerLabel} search synchronization is enabled, but provider credentials are incomplete.`,
      targetHref: ADMIN_SEARCH_PERFORMANCE_HREF,
    };
  }
  return null;
}

export function detectAdminSearchProviderCondition(
  dedupeKey: typeof ADMIN_SEARCH_GOOGLE_CONDITION_KEY | typeof ADMIN_SEARCH_BING_CONDITION_KEY,
  providerLabel: string,
  syncEnabled: boolean,
  evidence: AdminSearchProviderEvidence | null,
): AdminConditionDetection {
  if (!syncEnabled) {
    return { evidence: "confirmed", conditions: [] };
  }
  if (!evidence) {
    return { evidence: "unavailable", conditions: [] };
  }
  const condition = searchCondition(dedupeKey, providerLabel, evidence);
  return { evidence: "confirmed", conditions: condition ? [condition] : [] };
}

function sitemapErrorsComplete(
  sitemaps: readonly GoogleSitemapStatus[] | null,
): sitemaps is readonly GoogleSitemapStatus[] {
  if (!sitemaps) {
    return false;
  }
  return sitemaps.every(
    (entry) => typeof entry.errors === "number" && Number.isFinite(entry.errors) && entry.errors >= 0,
  );
}

export function detectAdminGoogleSitemapCondition(input: {
  readonly syncEnabled: boolean;
  readonly now: Date;
  readonly evidence: AdminGoogleSitemapEvidence | null;
}): AdminConditionDetection {
  if (!input.syncEnabled) {
    return { evidence: "confirmed", conditions: [] };
  }
  if (!input.evidence) {
    return { evidence: "unavailable", conditions: [] };
  }
  if (input.evidence.status !== "fresh") {
    return { evidence: "unavailable", conditions: [] };
  }
  const expiresAt = input.evidence.snapshotExpiresAt
    ? Date.parse(input.evidence.snapshotExpiresAt)
    : Number.NaN;
  if (!Number.isFinite(expiresAt) || expiresAt <= input.now.getTime()) {
    return { evidence: "unavailable", conditions: [] };
  }
  if (!sitemapErrorsComplete(input.evidence.sitemaps)) {
    return { evidence: "unavailable", conditions: [] };
  }
  const failing = input.evidence.sitemaps.filter((entry) => (entry.errors ?? 0) > 0);
  if (failing.length === 0) {
    return { evidence: "confirmed", conditions: [] };
  }
  return {
    evidence: "confirmed",
    conditions: [
      {
        dedupeKey: ADMIN_SEARCH_GOOGLE_SITEMAPS_CONDITION_KEY,
        severity: "warning",
        title: "Google sitemap errors need attention",
        targetLabel:
          failing.length === 1
            ? "1 stored Google sitemap reports errors."
            : `${failing.length} stored Google sitemaps report errors.`,
        targetHref: ADMIN_SEARCH_PERFORMANCE_HREF,
      },
    ],
  };
}
