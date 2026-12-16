/**
 * Process-wide counters for the Web memory sampler.
 * Stored on globalThis so a duplicated server module still shares one set of integers.
 * Values are counts only. No paths, locales, or identifiers.
 *
 * SEO eligibility/evidence queue gauges are read from the live gate state so they
 * cannot drift from the real queues.
 */

import {
  readActiveSeoEvidenceFetches,
  readWaitingSeoEvidenceFetches,
} from "../seo/seo-evidence-fetch-gate";
import {
  readActiveSeoMetadataEligibilityPermits,
  readPeakWaitingSeoMetadataEligibilityOperations,
  readWaitingSeoMetadataEligibilityOperations,
} from "../seo/seo-metadata-eligibility-gate";
import { readSeoMetadataDedupeSnapshot } from "../seo/seo-metadata-inflight-dedupe";
import {
  readSitemapBuildSingleFlightSnapshot,
  resetSitemapBuildSingleFlightForTests,
} from "../seo/sitemap/sitemap-build-singleflight";

const ACTIVE_SITEMAP_BUILDS_KEY = "__huActiveSitemapBuilds";
const SEO_OPERATION_GAUGES_KEY = "__huSeoOperationGauges";

interface SeoOperationGauges {
  metadata: number;
  eligibility: number;
}

export interface WebWorkloadGauges {
  readonly activeSitemapBuilds: number;
  readonly activeSeoMetadataOperations: number;
  readonly activeSeoEligibilityOperations: number;
  readonly waitingSeoMetadataEligibilityOperations: number;
  readonly activeSeoMetadataEligibilityPermits: number;
  readonly peakWaitingSeoMetadataEligibilityOperations: number;
  readonly activeSeoEvidenceFetches: number;
  readonly waitingSeoEvidenceFetches: number;
  readonly activeSeoMetadataDedupeKeys: number;
  readonly activeSeoMetadataDedupeFollowers: number;
  readonly seoMetadataDedupeHits: number;
  readonly seoMetadataDedupeBypasses: number;
  readonly peakSeoMetadataDedupeKeys: number;
  readonly peakSeoMetadataDedupeFollowers: number;
  /** Aggregate leaders that started an actual public sitemap build. */
  readonly sitemapSingleFlightBuilds: number;
  /** Aggregate joiners that shared an in-flight public sitemap build. */
  readonly sitemapSingleFlightJoins: number;
  /** Live in-flight single-flight identities (0 when idle). */
  readonly sitemapSingleFlightInFlight: number;
}

function seoGauges(): SeoOperationGauges {
  const host = globalThis as unknown as Record<string, SeoOperationGauges | undefined>;
  const existing = host[SEO_OPERATION_GAUGES_KEY];
  if (existing) {
    return existing;
  }
  const created: SeoOperationGauges = { metadata: 0, eligibility: 0 };
  host[SEO_OPERATION_GAUGES_KEY] = created;
  return created;
}

function nonNegativeCount(value: number): number {
  if (!Number.isFinite(value) || value <= 0) {
    return 0;
  }
  return Math.floor(value);
}

export function publishActiveSitemapBuilds(count: number): void {
  (globalThis as unknown as Record<string, number>)[ACTIVE_SITEMAP_BUILDS_KEY] = nonNegativeCount(count);
}

export function readActiveSitemapBuilds(): number {
  const value = (globalThis as unknown as Record<string, unknown>)[ACTIVE_SITEMAP_BUILDS_KEY];
  return typeof value === "number" ? nonNegativeCount(value) : 0;
}

function adjust(field: keyof SeoOperationGauges, delta: number): void {
  const gauges = seoGauges();
  gauges[field] = nonNegativeCount(gauges[field] + delta);
}

export function enterSeoMetadataOperation(): void {
  adjust("metadata", 1);
}

export function leaveSeoMetadataOperation(): void {
  adjust("metadata", -1);
}

export function enterSeoEligibilityOperation(): void {
  adjust("eligibility", 1);
}

export function leaveSeoEligibilityOperation(): void {
  adjust("eligibility", -1);
}

export function readWebWorkloadGauges(): WebWorkloadGauges {
  const gauges = seoGauges();
  const singleFlight = readSitemapBuildSingleFlightSnapshot();
  return {
    activeSitemapBuilds: readActiveSitemapBuilds(),
    activeSeoMetadataOperations: nonNegativeCount(gauges.metadata),
    activeSeoEligibilityOperations: nonNegativeCount(gauges.eligibility),
    waitingSeoMetadataEligibilityOperations: nonNegativeCount(
      readWaitingSeoMetadataEligibilityOperations(),
    ),
    activeSeoMetadataEligibilityPermits: nonNegativeCount(
      readActiveSeoMetadataEligibilityPermits(),
    ),
    peakWaitingSeoMetadataEligibilityOperations: nonNegativeCount(
      readPeakWaitingSeoMetadataEligibilityOperations(),
    ),
    activeSeoEvidenceFetches: nonNegativeCount(readActiveSeoEvidenceFetches()),
    waitingSeoEvidenceFetches: nonNegativeCount(readWaitingSeoEvidenceFetches()),
    ...readSeoMetadataDedupeGauges(),
    sitemapSingleFlightBuilds: nonNegativeCount(singleFlight.builds),
    sitemapSingleFlightJoins: nonNegativeCount(singleFlight.joins),
    sitemapSingleFlightInFlight: nonNegativeCount(singleFlight.activeInFlight),
  };
}

function readSeoMetadataDedupeGauges(): Pick<
  WebWorkloadGauges,
  | "activeSeoMetadataDedupeKeys"
  | "activeSeoMetadataDedupeFollowers"
  | "seoMetadataDedupeHits"
  | "seoMetadataDedupeBypasses"
  | "peakSeoMetadataDedupeKeys"
  | "peakSeoMetadataDedupeFollowers"
> {
  const snapshot = readSeoMetadataDedupeSnapshot();
  return {
    activeSeoMetadataDedupeKeys: nonNegativeCount(snapshot.activeKeys),
    activeSeoMetadataDedupeFollowers: nonNegativeCount(snapshot.activeFollowers),
    seoMetadataDedupeHits: nonNegativeCount(snapshot.hits),
    seoMetadataDedupeBypasses: nonNegativeCount(snapshot.bypasses),
    peakSeoMetadataDedupeKeys: nonNegativeCount(snapshot.peakKeys),
    peakSeoMetadataDedupeFollowers: nonNegativeCount(snapshot.peakFollowers),
  };
}

export function resetSeoOperationGaugesForTests(): void {
  const gauges = seoGauges();
  gauges.metadata = 0;
  gauges.eligibility = 0;
  publishActiveSitemapBuilds(0);
  resetSitemapBuildSingleFlightForTests();
}
