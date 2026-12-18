import {
  getCountryLabel,
  getRegionLabel,
  normalizeCountryInput,
  normalizeRegionInput,
  selectPublicGeographyByScope,
  type PublicGeographyInput as SharedPublicGeographyInput,
} from "@hu/geography";

import { getKnownInitiativeCommunity } from "../modules/initiatives/initiative-communities.js";

export interface PublicGeographyInput {
  participationScope?: SharedPublicGeographyInput["participationScope"];
  countryCode?: string;
  regionCode?: string;
  communitySlug?: string;
  regionLabel?: string;
  communityAssociation?: string;
}

export interface ResolvedPublicGeography {
  countryCode?: string;
  regionCode?: string;
  cityCommunity?: string;
  country?: string;
  region?: string;
  city?: string;
  label: string;
}

export function resolvePublicGeography(rawInput: PublicGeographyInput): ResolvedPublicGeography {
  const knownCommunity = rawInput.communitySlug
    ? getKnownInitiativeCommunity(rawInput.communitySlug)
    : undefined;
  const input = selectPublicGeographyByScope({
    ...rawInput,
    knownCommunityCountrySlug: knownCommunity?.countrySlug,
    knownCommunityRegionSlug: knownCommunity?.regionSlug,
    knownCommunityCountryLabel: knownCommunity?.countryLabel,
    knownCommunityRegionLabel: knownCommunity?.regionLabel,
    knownCommunityName: knownCommunity?.name,
  });

  const countryCode =
    normalizeCountryInput(input.countryCode ?? input.knownCommunityCountrySlug) ?? undefined;

  const regionCode =
    countryCode && (input.regionCode || input.knownCommunityRegionSlug)
      ? normalizeRegionInput(countryCode, input.regionCode ?? input.knownCommunityRegionSlug)
      : undefined;

  const country =
    (countryCode ? getCountryLabel(countryCode) : undefined) ?? input.knownCommunityCountryLabel;

  const region =
    (countryCode && regionCode ? getRegionLabel(countryCode, regionCode) : undefined) ??
    input.knownCommunityRegionLabel ??
    input.regionLabel?.trim();

  const city = input.knownCommunityName ?? input.communityAssociation?.trim() ?? undefined;

  const label = formatPublicGeographyLabel({ city, region, country });

  return {
    countryCode,
    regionCode,
    cityCommunity: city,
    country,
    region,
    city,
    label,
  };
}

export function formatPublicGeographyLabel(input: {
  city?: string;
  region?: string;
  country?: string;
}): string {
  const city = input.city?.trim();
  const region = input.region?.trim();
  const country = input.country?.trim();

  if (city && region && country) {
    return `${city} · ${region} · ${country}`;
  }

  if (city && country && !region) {
    return `${city} · ${country}`;
  }

  if (region && country) {
    return `${region} · ${country}`;
  }

  if (country) {
    return country;
  }

  return "World";
}

export function formatPublicGeography(input: PublicGeographyInput): string {
  return resolvePublicGeography(input).label;
}
