"use client";

import {
  normalizeCountryInput,
  normalizeRegionInput,
  OTHER_COMMUNITY_SLUG,
} from "@hu/geography";
import type { ParticipationScope } from "@hu/types";
import { useTranslations } from "next-intl";
import { useGeographyCommunityOptions } from "../geography-integrity/useGeographyCommunityOptions";

/** Resolve the community from the existing geography dataset, not the election title. */
export function usePublicInitiativeCommunityName(input: {
  participationScope?: ParticipationScope;
  countryCode?: string;
  regionCode?: string;
  communitySlug?: string;
}): string | undefined {
  const t = useTranslations("initiativeExperience");
  const community = !input.participationScope || input.participationScope === "community"
    ? input.communitySlug
    : undefined;
  const country = community && community !== OTHER_COMMUNITY_SLUG
    ? normalizeCountryInput(input.countryCode) ?? ""
    : "";
  const region = country ? normalizeRegionInput(country, input.regionCode) ?? "" : "";
  const { options } = useGeographyCommunityOptions(country, region, false);

  if (community === OTHER_COMMUNITY_SLUG) return t("manage.geography.otherNotListed");
  return options.find((option) =>
    option.countrySlug === country && option.regionSlug === region && option.slug === community
  )?.label;
}
