/**
 * HU-EDITOR-PANEL-03 — Country Editor Geographic Development.
 * Catalogs are authoritative. Small groups are suppressed. Unsupported metrics are unavailable.
 */
import type {
  CivicMetricValue,
  EditorGeoDevelopmentCommunityRow,
  EditorGeoDevelopmentRegionRow,
  EditorGeoDevelopmentResponse,
} from "@hu/types";
import { EDITOR_SMALL_GROUP_THRESHOLD, resolveInitiativeLifecycleProfile } from "@hu/types";
import {
  getCommunityLabel,
  getRegionLabel,
  getRegionsByCountry,
  normalizeCountryInput,
  normalizeRegionInput,
} from "@hu/geography";

import { isMongoConfigured } from "../../infrastructure/mongodb/mongo-config.js";
import { findAuthUsersByIds, findAuthUsersByMemberIds } from "../auth/auth-user.repository.js";
import { getCountryStatisticsPayload } from "../country-statistics/country-statistics.service.js";
import { isWorldScopedInitiativeExcludedFromTerritorialCivicAnalytics } from "./editor-territorial-read.contracts.js";
import { resolveInitiativeSearchGeography } from "../initiatives/initiative-geography.js";
import { isInitiativeEligibleForPublicProjection } from "../initiatives/initiative-public-projection.access.js";
import { listInitiatives } from "../initiatives/initiative.store.js";
import {
  findMemberProfilesByUserIds,
  listActivePublicMemberProfilesByCountryCandidates,
  listActivePublicMemberProfilesByParticipationAreaIds,
} from "../member-profile/member-profile.repository.js";
import { findMembershipsByUserIds } from "../membership/membership.repository.js";
import { loadCommunitiesForRegion } from "../participation-area/participation-area-community.loader.js";
import {
  getActiveParticipationAreaForParticipant,
  getParticipationAreaById,
  listActiveParticipationAreas,
} from "../participation-area/participation-area.store.js";
import { assertActiveCountryEditorCapability } from "./editor-grant.authorization.js";
import { rejectForgedEditorCountryParameter, parseBoundedLimit, parseBoundedOffset } from "./editor-country-scope.js";
import {
  isEditorDirectoryProfileEligible,
  resolveEditorDirectoryAffiliation,
  toEditorDirectoryEntry,
} from "./editor-directory.projection.js";

const DEMONSTRATION_INITIATIVE_ID_PREFIX = "initiative-bootstrap-";

function available(value: number): CivicMetricValue {
  return { available: true, value, kind: "inventory" };
}

function unavailable(reason: string): CivicMetricValue {
  return { available: false, reason, kind: "inventory" };
}

function suppressSmallGroup(value: number, visible: boolean): CivicMetricValue {
  if (!visible) {
    return unavailable("This geographic breakdown is not publicly visible.");
  }
  if (value > 0 && value < EDITOR_SMALL_GROUP_THRESHOLD) {
    return unavailable("Small groups are suppressed to protect privacy.");
  }
  return available(value);
}

async function loadVisibleDirectoryRows(countryCode: string) {
  const country = normalizeCountryInput(countryCode) ?? countryCode;
  const areas = listActiveParticipationAreas().filter(
    (area) => normalizeCountryInput(area.countrySlug) === country,
  );
  const usersByMember = await findAuthUsersByMemberIds(areas.map((area) => area.participantId));
  const paUserIds = [...usersByMember.values()].map((user) => user.userId);
  const countryLabelCandidates = [
    country,
    country.toLowerCase(),
    country.charAt(0) + country.slice(1).toLowerCase(),
  ];
  const [locationProfiles, paProfilesByArea, paProfilesByUser] = await Promise.all([
    listActivePublicMemberProfilesByCountryCandidates(countryLabelCandidates),
    listActivePublicMemberProfilesByParticipationAreaIds(areas.map((area) => area.participationAreaId)),
    findMemberProfilesByUserIds(paUserIds),
  ]);

  const profiles = new Map<string, (typeof locationProfiles)[number]>();
  for (const profile of [...locationProfiles, ...paProfilesByArea, ...paProfilesByUser.values()]) {
    if (isEditorDirectoryProfileEligible(profile)) {
      profiles.set(profile.userId, profile);
    }
  }

  const userIds = [...profiles.keys()];
  const [users, memberships] = await Promise.all([
    findAuthUsersByIds(userIds),
    findMembershipsByUserIds(userIds),
  ]);

  return [...profiles.values()].flatMap((profile) => {
    const user = users.get(profile.userId);
    if (user?.status !== "active") {
      return [];
    }
    const participationArea =
      (profile.participationAreaId ? getParticipationAreaById(profile.participationAreaId) : null) ??
      (user.memberId ? getActiveParticipationAreaForParticipant(user.memberId) : null);
    const affiliation = resolveEditorDirectoryAffiliation({
      profile,
      participationArea,
      grantCountryCode: country,
    });
    if (!affiliation) {
      return [];
    }
    return [
      {
        affiliation,
        entry: toEditorDirectoryEntry({
          profile,
          membership: memberships.get(profile.userId) ?? null,
          affiliation,
        }),
      },
    ];
  });
}

export async function getEditorGeoDevelopment(input: {
  actorUserId: string;
  clientCountryCode?: string | null;
  search?: string;
  regionCode?: string;
  communityCode?: string;
  sort?: string;
  limit?: number;
  offset?: number;
}): Promise<EditorGeoDevelopmentResponse> {
  const { countryCode } = await assertActiveCountryEditorCapability({
    actorUserId: input.actorUserId,
    capability: "GEO_DEVELOPMENT_READ",
  });
  rejectForgedEditorCountryParameter({
    grantCountryCode: countryCode,
    clientCountryCode: input.clientCountryCode,
  });

  const limit = parseBoundedLimit(input.limit);
  const offset = parseBoundedOffset(input.offset);
  const search = input.search?.trim().toLowerCase() ?? "";
  const regionFilter = input.regionCode
    ? normalizeRegionInput(countryCode, input.regionCode) ?? input.regionCode
    : "";
  const communityFilter = input.communityCode?.trim().toLowerCase() ?? "";

  const population = isMongoConfigured()
    ? await getCountryStatisticsPayload(countryCode)
    : null;

  const catalogRegions = getRegionsByCountry(countryCode);
  const civicByRegion = new Map<string, { initiatives: number; elections: number }>();
  const civicByCommunity = new Map<string, { initiatives: number; elections: number }>();
  let countryInitiatives = 0;
  let countryElections = 0;

  for (const initiative of listInitiatives()) {
    if (initiative.initiativeId.startsWith(DEMONSTRATION_INITIATIVE_ID_PREFIX)) {
      continue;
    }
    if (!isInitiativeEligibleForPublicProjection(initiative)) {
      continue;
    }
    if (
      isWorldScopedInitiativeExcludedFromTerritorialCivicAnalytics({
        participationScope: initiative.metadata.participationScope,
      })
    ) {
      continue;
    }
    const geography = resolveInitiativeSearchGeography(initiative);
    if (geography.country !== countryCode) {
      continue;
    }
    const isElection =
      resolveInitiativeLifecycleProfile(initiative.lifecycleProfile) === "PUBLIC_CHOICE";
    if (isElection) {
      countryElections += 1;
    } else {
      countryInitiatives += 1;
    }
    if (geography.region) {
      const bucket = civicByRegion.get(geography.region) ?? { initiatives: 0, elections: 0 };
      if (isElection) {
        bucket.elections += 1;
      } else {
        bucket.initiatives += 1;
      }
      civicByRegion.set(geography.region, bucket);
    }
    if (geography.community) {
      const bucket = civicByCommunity.get(geography.community) ?? { initiatives: 0, elections: 0 };
      if (isElection) {
        bucket.elections += 1;
      } else {
        bucket.initiatives += 1;
      }
      civicByCommunity.set(geography.community, bucket);
    }
  }

  let visibleRows: Awaited<ReturnType<typeof loadVisibleDirectoryRows>> = [];
  let directoryAvailable = true;
  try {
    visibleRows = isMongoConfigured() ? await loadVisibleDirectoryRows(countryCode) : [];
    if (!isMongoConfigured()) {
      directoryAvailable = false;
    }
  } catch {
    directoryAvailable = false;
  }

  const visibleByRegion = new Map<string, { participants: number; members: number }>();
  const visibleByCommunity = new Map<string, { participants: number; members: number }>();
  let visibleParticipants = 0;
  let visibleMembers = 0;
  for (const row of visibleRows) {
    if (row.entry.membershipDesignation === "member") {
      visibleMembers += 1;
    } else {
      visibleParticipants += 1;
    }
    if (row.affiliation.regionCode) {
      const bucket = visibleByRegion.get(row.affiliation.regionCode) ?? { participants: 0, members: 0 };
      if (row.entry.membershipDesignation === "member") {
        bucket.members += 1;
      } else {
        bucket.participants += 1;
      }
      visibleByRegion.set(row.affiliation.regionCode, bucket);
    }
    if (row.affiliation.communityCode) {
      const bucket =
        visibleByCommunity.get(row.affiliation.communityCode) ?? { participants: 0, members: 0 };
      if (row.entry.membershipDesignation === "member") {
        bucket.members += 1;
      } else {
        bucket.participants += 1;
      }
      visibleByCommunity.set(row.affiliation.communityCode, bucket);
    }
  }

  const regionRows: EditorGeoDevelopmentRegionRow[] = catalogRegions
    .map((region) => {
      const civic = civicByRegion.get(region.code) ?? { initiatives: 0, elections: 0 };
      const visible = visibleByRegion.get(region.code) ?? { participants: 0, members: 0 };
      return {
        regionCode: region.code,
        regionLabel: getRegionLabel(countryCode, region.code) ?? region.name,
        visibleParticipants: directoryAvailable
          ? suppressSmallGroup(visible.participants, true)
          : unavailable("Visible directory counts are unavailable."),
        visibleMembers: directoryAvailable
          ? suppressSmallGroup(visible.members, true)
          : unavailable("Visible directory counts are unavailable."),
        populationParticipants: unavailable(
          "Region population counts cannot be derived from public affiliation rules.",
        ),
        populationMembers: unavailable(
          "Region Member population is not a membership-country statistic.",
        ),
        standardInitiatives: available(civic.initiatives),
        publicChoiceElections: available(civic.elections),
      };
    })
    .filter((row) => {
      if (regionFilter && row.regionCode !== regionFilter) {
        return false;
      }
      if (search && !row.regionLabel.toLowerCase().includes(search) && !row.regionCode.toLowerCase().includes(search)) {
        return false;
      }
      return true;
    });

  const communityRows: EditorGeoDevelopmentCommunityRow[] = [];
  for (const region of catalogRegions) {
    if (regionFilter && region.code !== regionFilter) {
      continue;
    }
    for (const community of loadCommunitiesForRegion(countryCode, region.code)) {
      if (communityFilter && community.code.toLowerCase() !== communityFilter) {
        continue;
      }
      const label = getCommunityLabel(countryCode, region.code, community.code) ?? community.label;
      if (
        search &&
        !label.toLowerCase().includes(search) &&
        !community.code.toLowerCase().includes(search)
      ) {
        continue;
      }
      const civic = civicByCommunity.get(community.code.toLowerCase()) ?? { initiatives: 0, elections: 0 };
      const visible = visibleByCommunity.get(community.code.toLowerCase()) ?? {
        participants: 0,
        members: 0,
      };
      communityRows.push({
        communitySlug: community.code,
        communityLabel: label,
        regionCode: region.code,
        visibleParticipants: directoryAvailable
          ? suppressSmallGroup(visible.participants, true)
          : unavailable("Visible directory counts are unavailable."),
        visibleMembers: directoryAvailable
          ? suppressSmallGroup(visible.members, true)
          : unavailable("Visible directory counts are unavailable."),
        populationParticipants: unavailable(
          "Community population counts cannot be derived from public affiliation rules.",
        ),
        populationMembers: unavailable(
          "Community Member population is not a membership-country statistic.",
        ),
        standardInitiatives: available(civic.initiatives),
        publicChoiceElections: available(civic.elections),
      });
    }
  }

  const sortKey = input.sort === "name" ? "name" : "initiatives";
  regionRows.sort((left, right) => {
    if (sortKey === "name") {
      return left.regionLabel.localeCompare(right.regionLabel);
    }
    const leftValue = left.standardInitiatives.available ? left.standardInitiatives.value : -1;
    const rightValue = right.standardInitiatives.available ? right.standardInitiatives.value : -1;
    return rightValue - leftValue || left.regionLabel.localeCompare(right.regionLabel);
  });
  communityRows.sort((left, right) => left.communityLabel.localeCompare(right.communityLabel));

  return {
    countryCode,
    overview: {
      participants: population
        ? available(population.data.participants)
        : unavailable("Country Participant counts require persistence."),
      members: population
        ? available(population.data.members)
        : unavailable("Country Member counts require persistence."),
      standardInitiatives: available(countryInitiatives),
      publicChoiceElections: available(countryElections),
      visibleDirectoryParticipants: directoryAvailable
        ? suppressSmallGroup(visibleParticipants, true)
        : unavailable("Visible directory counts are unavailable."),
      visibleDirectoryMembers: directoryAvailable
        ? suppressSmallGroup(visibleMembers, true)
        : unavailable("Visible directory counts are unavailable."),
    },
    regions: regionRows.slice(offset, offset + limit),
    communities: communityRows.slice(offset, offset + limit),
    regionTotal: regionRows.length,
    communityTotal: communityRows.length,
    limit,
    offset,
    hasMoreRegions: offset + limit < regionRows.length,
    hasMoreCommunities: offset + limit < communityRows.length,
  };
}
