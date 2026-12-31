/**
 * HU-EDITOR-PANEL-02 — Editor-safe directory projection and country membership.
 * Territory is never taken from client-supplied country identity.
 */
import {
  getCommunityLabel,
  getCountryLabel,
  getRegionLabel,
  normalizeCountryInput,
  normalizeRegionInput,
} from "@hu/geography";
import type {
  EditorDirectoryEntry,
  EditorDirectoryMembershipDesignation,
  MemberProfile,
  MembershipRecord,
  ParticipationArea,
} from "@hu/types";

import { resolvePublicMembershipFields } from "../member-profile/member-profile.projection.js";

export interface EditorDirectoryAffiliation {
  readonly countryCode: string;
  readonly regionCode?: string;
  readonly communityCode?: string;
  readonly regionCommunityPublic: boolean;
}

export function isEditorDirectoryProfileEligible(
  profile: Pick<MemberProfile, "status" | "profileVisibility" | "displayName" | "publicName">,
): boolean {
  if (profile.status !== "active") {
    return false;
  }
  if (profile.profileVisibility !== "public") {
    return false;
  }
  return Boolean(profile.displayName?.trim() && profile.publicName?.trim());
}

export function isPublicParticipationAreaVisible(
  profile: Pick<MemberProfile, "showParticipationArea" | "participationVisibility">,
): boolean {
  return profile.showParticipationArea === true && profile.participationVisibility === "public";
}

/**
 * Country membership uses only publicly visible geography.
 * Unambiguous Participation Area country slugs are preferred.
 * Location labels are accepted only when `showLocation` is true and
 * `normalizeCountryInput` succeeds. Hidden geography is excluded.
 */
export function resolveEditorDirectoryAffiliation(input: {
  profile: MemberProfile;
  participationArea: ParticipationArea | null;
  grantCountryCode: string;
}): EditorDirectoryAffiliation | null {
  const grantCountry = normalizeCountryInput(input.grantCountryCode);
  if (!grantCountry) {
    return null;
  }

  if (isPublicParticipationAreaVisible(input.profile) && input.participationArea) {
    const areaCountry = normalizeCountryInput(input.participationArea.countrySlug);
    if (!areaCountry) {
      return null;
    }
    if (areaCountry !== grantCountry) {
      return null;
    }
    const regionCode = input.participationArea.regionSlug
      ? normalizeRegionInput(areaCountry, input.participationArea.regionSlug)
      : undefined;
    const communityCode = input.participationArea.communitySlug?.trim().toLowerCase() || undefined;
    return {
      countryCode: areaCountry,
      ...(regionCode ? { regionCode } : {}),
      ...(communityCode ? { communityCode } : {}),
      regionCommunityPublic: true,
    };
  }

  if (input.profile.showLocation !== true) {
    return null;
  }

  const locationCountry = input.profile.country
    ? normalizeCountryInput(input.profile.country)
    : undefined;
  if (!locationCountry || locationCountry !== grantCountry) {
    return null;
  }

  return {
    countryCode: locationCountry,
    regionCommunityPublic: false,
  };
}

export function toEditorDirectoryEntry(input: {
  profile: MemberProfile;
  membership: MembershipRecord | null;
  affiliation: EditorDirectoryAffiliation;
}): EditorDirectoryEntry {
  const membershipFields = resolvePublicMembershipFields(input.profile, input.membership);
  const designation: EditorDirectoryMembershipDesignation =
    membershipFields.membershipStatus === "member" ? "member" : "participant";
  const publicName = input.profile.publicName.trim();
  const countryLabel = getCountryLabel(input.affiliation.countryCode);
  const regionLabel =
    input.affiliation.regionCode != null
      ? getRegionLabel(input.affiliation.countryCode, input.affiliation.regionCode)
      : undefined;
  const communityLabel =
    input.affiliation.regionCode && input.affiliation.communityCode
      ? getCommunityLabel(
          input.affiliation.countryCode,
          input.affiliation.regionCode,
          input.affiliation.communityCode,
        )
      : undefined;

  return {
    displayName: input.profile.displayName.trim(),
    publicName,
    publicProfileHref: `/member/${encodeURIComponent(publicName)}`,
    countryCode: input.affiliation.countryCode,
    ...(input.affiliation.regionCode ? { regionCode: input.affiliation.regionCode } : {}),
    ...(input.affiliation.communityCode ? { communityCode: input.affiliation.communityCode } : {}),
    ...(countryLabel ? { countryLabel } : {}),
    ...(regionLabel ? { regionLabel } : {}),
    ...(communityLabel ? { communityLabel } : {}),
    membershipDesignation: designation,
  };
}

export function editorDirectoryEntryMatchesFilters(
  entry: EditorDirectoryEntry,
  input: {
    search?: string;
    regionCode?: string;
    communityCode?: string;
    membership?: EditorDirectoryMembershipDesignation;
  },
): boolean {
  if (input.membership && entry.membershipDesignation !== input.membership) {
    return false;
  }

  if (input.regionCode) {
    const entryRegion =
      entry.countryCode && entry.regionCode
        ? (normalizeRegionInput(entry.countryCode, entry.regionCode) ?? entry.regionCode)
        : entry.regionCode;
    const wanted = entry.countryCode
      ? (normalizeRegionInput(entry.countryCode, input.regionCode) ?? input.regionCode.trim())
      : input.regionCode.trim();
    if (!entryRegion || !wanted || entryRegion.toUpperCase() !== wanted.toUpperCase()) {
      return false;
    }
  }

  if (input.communityCode) {
    const community = input.communityCode.trim().toLowerCase();
    if (!entry.communityCode || entry.communityCode !== community) {
      return false;
    }
  }

  const search = input.search?.trim().toLowerCase();
  if (search) {
    const haystack = `${entry.displayName} ${entry.publicName ?? ""}`.toLowerCase();
    if (!haystack.includes(search)) {
      return false;
    }
  }

  return true;
}
