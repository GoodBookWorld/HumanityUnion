/**
 * AUTO-07B.4B — production origin and indexing detectors.
 * Evidence must come from trusted WEB helpers, not browser-submitted booleans.
 */
import type { PlatformMode } from "@hu/types";

import type { AdminConditionDetection, DetectedAdminCondition } from "./admin-condition.types.js";

export const ADMIN_SEO_PRODUCTION_ORIGIN_CONDITION_KEY = "seo:production-origin" as const;
export const ADMIN_SEO_PRODUCTION_INDEXING_CONDITION_KEY = "seo:production-indexing" as const;
export const ADMIN_SEO_DIAGNOSTICS_HREF = "/admin/seo?view=diagnostics";

export const ADMIN_SEO_CONDITION_KEYS = [
  ADMIN_SEO_PRODUCTION_ORIGIN_CONDITION_KEY,
  ADMIN_SEO_PRODUCTION_INDEXING_CONDITION_KEY,
] as const;

export const TRUSTED_WEB_INDEXING_MODES = [
  "production",
  "staging",
  "development",
  "beta",
  "other",
] as const;

export type TrustedWebIndexingMode = (typeof TRUSTED_WEB_INDEXING_MODES)[number];

export interface TrustedWebSeoEvidence {
  readonly siteOriginConfigured: boolean;
  readonly indexingAllowed: boolean;
  readonly indexingMode: TrustedWebIndexingMode;
}

export function parseTrustedWebSeoEvidence(value: unknown): TrustedWebSeoEvidence | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  const record = value as Record<string, unknown>;
  if (typeof record.siteOriginConfigured !== "boolean") {
    return null;
  }
  if (typeof record.indexingAllowed !== "boolean") {
    return null;
  }
  if (
    typeof record.indexingMode !== "string" ||
    !(TRUSTED_WEB_INDEXING_MODES as readonly string[]).includes(record.indexingMode)
  ) {
    return null;
  }
  return {
    siteOriginConfigured: record.siteOriginConfigured,
    indexingAllowed: record.indexingAllowed,
    indexingMode: record.indexingMode as TrustedWebIndexingMode,
  };
}

function originCondition(): DetectedAdminCondition {
  return {
    dedupeKey: ADMIN_SEO_PRODUCTION_ORIGIN_CONDITION_KEY,
    severity: "critical",
    title: "Production public site origin is missing",
    targetLabel: "Production canonical links, sitemap URLs, and JSON-LD need NEXT_PUBLIC_SITE_URL.",
    targetHref: ADMIN_SEO_DIAGNOSTICS_HREF,
  };
}

function indexingCondition(evidence: TrustedWebSeoEvidence): DetectedAdminCondition {
  return {
    dedupeKey: ADMIN_SEO_PRODUCTION_INDEXING_CONDITION_KEY,
    severity: "warning",
    title: "Production indexing policy needs attention",
    targetLabel: evidence.indexingAllowed
      ? `API platform mode is production while Web indexing mode is “${evidence.indexingMode}”.`
      : "Platform mode is production but search indexing is currently disallowed.",
    targetHref: ADMIN_SEO_DIAGNOSTICS_HREF,
  };
}

export function detectAdminSeoConditions(input: {
  readonly platformMode: PlatformMode;
  readonly evidence: TrustedWebSeoEvidence | null;
}): {
  origin: AdminConditionDetection;
  indexing: AdminConditionDetection;
} {
  if (input.platformMode !== "production") {
    return {
      origin: { evidence: "confirmed", conditions: [] },
      indexing: { evidence: "confirmed", conditions: [] },
    };
  }
  if (!input.evidence) {
    return {
      origin: { evidence: "unavailable", conditions: [] },
      indexing: { evidence: "unavailable", conditions: [] },
    };
  }

  const origin: AdminConditionDetection = input.evidence.siteOriginConfigured
    ? { evidence: "confirmed", conditions: [] }
    : { evidence: "confirmed", conditions: [originCondition()] };

  const indexingMismatch =
    input.evidence.indexingMode !== "production" && input.evidence.indexingMode !== "beta";
  const indexing: AdminConditionDetection =
    !input.evidence.indexingAllowed || indexingMismatch
      ? { evidence: "confirmed", conditions: [indexingCondition(input.evidence)] }
      : { evidence: "confirmed", conditions: [] };

  return { origin, indexing };
}
