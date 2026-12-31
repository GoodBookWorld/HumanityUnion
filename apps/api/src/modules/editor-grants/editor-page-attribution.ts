/**
 * HU-EDITOR-PANEL-03 — content-territory page attribution.
 * Locale prefixes are stripped; geography is resolved from authoritative identifiers.
 * Collapsed initiative/election paths cannot yield individual views.
 */
import {
  findRegionsByNameSlug,
  getCountries,
  getCountryByCode,
  getRegionByIsoCode,
  getRegionsByCountry,
  normalizeCountryInput,
  normalizeRegionInput,
} from "@hu/geography";
import { parsePublicSeoLocalePrefixedPath } from "@hu/types";

import { getKnownInitiativeCommunity } from "../initiatives/initiative-communities.js";
import { loadCommunitiesForRegion } from "../participation-area/participation-area-community.loader.js";

export type TerritorialPageAttribution =
  | {
      attributed: true;
      level: "country" | "region" | "community";
      countryCode: string;
      regionCode?: string;
      communitySlug?: string;
      canonicalPath: string;
    }
  | { attributed: false; reason: string };

const COLLAPSED_INITIATIVE_PATHS = [
  "/initiatives/public/:initiativeId",
  "/initiatives/:initiativeId/experience",
];

function decodeSegment(value: string): string {
  try {
    return decodeURIComponent(value).trim();
  } catch {
    return value.trim();
  }
}

export function stripLocalePrefixFromTrafficPath(pathname: string): string {
  const parsed = parsePublicSeoLocalePrefixedPath(pathname);
  if (parsed) {
    return parsed.localeFreePath;
  }

  const match = pathname.match(
    /^\/([A-Za-z]{2}(?:-[A-Za-z0-9]+)?)\/(countries|country|region|community)(\/.*)?$/,
  );
  if (!match) {
    return pathname;
  }
  const rest = match[3] && match[3].length > 0 ? match[3] : "";
  return `/${match[2]}${rest}`;
}

function resolveRegionSlug(regionParam: string): { regionCode: string; countryCode: string } | null {
  const value = decodeSegment(regionParam);
  if (!value) {
    return null;
  }
  const byCode = getRegionByIsoCode(value);
  if (byCode) {
    return { regionCode: byCode.code, countryCode: byCode.countryCode };
  }
  const byName = findRegionsByNameSlug(value);
  if (byName.length === 1 && byName[0]) {
    return { regionCode: byName[0].code, countryCode: byName[0].countryCode };
  }
  return null;
}

function resolveCommunitySlug(slug: string): {
  countryCode: string;
  regionCode: string;
  communitySlug: string;
} | null {
  const normalizedSlug = decodeSegment(slug).toLowerCase();
  if (!normalizedSlug) {
    return null;
  }

  const known = getKnownInitiativeCommunity(normalizedSlug);
  if (known) {
    const countryCode = normalizeCountryInput(known.countrySlug);
    const regionCode = countryCode
      ? normalizeRegionInput(countryCode, known.regionSlug)
      : null;
    if (!countryCode || !regionCode) {
      return null;
    }
    return {
      countryCode,
      regionCode,
      communitySlug: known.slug,
    };
  }

  const matches: Array<{ countryCode: string; regionCode: string; communitySlug: string }> = [];
  for (const country of getCountries()) {
    for (const region of getRegionsByCountry(country.code)) {
      const records = loadCommunitiesForRegion(country.code, region.code);
      for (const record of records) {
        if (
          record.code.toLowerCase() === normalizedSlug ||
          record.label.trim().toLowerCase().replace(/\s+/g, "-") === normalizedSlug
        ) {
          matches.push({
            countryCode: country.code,
            regionCode: region.code,
            communitySlug: record.code,
          });
        }
      }
    }
  }

  if (matches.length === 1) {
    return matches[0]!;
  }
  return null;
}

export function resolveTerritorialPageAttribution(pathname: string): TerritorialPageAttribution {
  const localeFree = stripLocalePrefixFromTrafficPath(pathname);
  const path = localeFree.length > 1 && localeFree.endsWith("/") ? localeFree.slice(0, -1) : localeFree;

  if (COLLAPSED_INITIATIVE_PATHS.includes(path) || path.includes(":initiativeId") || path.includes(":id")) {
    return { attributed: false, reason: "collapsed-or-opaque-path" };
  }

  const countryMatch = path.match(/^\/countries\/([^/]+)$/i) ?? path.match(/^\/country\/([^/]+)$/i);
  if (countryMatch?.[1]) {
    const countryCode = normalizeCountryInput(decodeSegment(countryMatch[1]));
    if (!countryCode || !getCountryByCode(countryCode)) {
      return { attributed: false, reason: "unresolved-country" };
    }
    return {
      attributed: true,
      level: "country",
      countryCode,
      canonicalPath: `/countries/${countryCode}`,
    };
  }

  const regionMatch = path.match(/^\/region\/([^/]+)$/i);
  if (regionMatch?.[1]) {
    const region = resolveRegionSlug(regionMatch[1]);
    if (!region) {
      return { attributed: false, reason: "unresolved-or-ambiguous-region" };
    }
    return {
      attributed: true,
      level: "region",
      countryCode: region.countryCode,
      regionCode: region.regionCode,
      canonicalPath: `/region/${encodeURIComponent(region.regionCode)}`,
    };
  }

  const communityMatch = path.match(/^\/community\/([^/]+)$/i);
  if (communityMatch?.[1]) {
    const community = resolveCommunitySlug(communityMatch[1]);
    if (!community) {
      return { attributed: false, reason: "unresolved-or-ambiguous-community" };
    }
    return {
      attributed: true,
      level: "community",
      countryCode: community.countryCode,
      regionCode: community.regionCode,
      communitySlug: community.communitySlug,
      canonicalPath: `/community/${encodeURIComponent(community.communitySlug)}`,
    };
  }

  return { attributed: false, reason: "unrelated-path" };
}
