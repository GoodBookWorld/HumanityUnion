/**
 * HU-EDITOR-PANEL-02 — read-only COUNTRY-scoped Editor directory.
 */
import type {
  EditorDirectoryMembershipDesignation,
  EditorDirectoryResponse,
  MemberProfile,
  MembershipRecord,
  ParticipationArea,
} from "@hu/types";

import { AdministrationScopeMismatchError, AdministrationValidationError } from "../administration/administration.errors.js";
import { getCountryByCode, normalizeCountryInput } from "@hu/geography";

import { findAuthUsersByIds, findAuthUsersByMemberIds } from "../auth/auth-user.repository.js";
import { getCountryStatisticsPayload } from "../country-statistics/country-statistics.service.js";
import {
  findMemberProfilesByUserIds,
  listActivePublicMemberProfiles,
  listActivePublicMemberProfilesByCountryCandidates,
  listActivePublicMemberProfilesByParticipationAreaIds,
} from "../member-profile/member-profile.repository.js";
import { findMembershipsByUserIds } from "../membership/membership.repository.js";
import {
  getActiveParticipationAreaForParticipant,
  getParticipationAreaById,
  listActiveParticipationAreas,
} from "../participation-area/participation-area.store.js";
import { assertActiveCountryEditorCapability } from "./editor-grant.authorization.js";
import {
  editorDirectoryEntryMatchesFilters,
  isEditorDirectoryProfileEligible,
  resolveEditorDirectoryAffiliation,
  toEditorDirectoryEntry,
} from "./editor-directory.projection.js";
import { rejectUntrustedEditorCountryParameter } from "./editor-territorial-read.contracts.js";

export interface EditorDirectorySourceRow {
  readonly profile: MemberProfile;
  readonly membership: MembershipRecord | null;
  readonly participationArea: ParticipationArea | null;
  readonly authUserActive: boolean;
}

let directorySourceForTests: (() => Promise<EditorDirectorySourceRow[]>) | null = null;

export function setEditorDirectorySourceForTests(
  loader: (() => Promise<EditorDirectorySourceRow[]>) | null,
): void {
  directorySourceForTests = loader;
}

function clampLimit(value: number | undefined): number {
  return Math.min(Math.max(Math.trunc(value ?? 25), 1), 100);
}

function clampOffset(value: number | undefined): number {
  return Math.max(Math.trunc(value ?? 0), 0);
}

async function loadDirectorySourceRows(countryCode?: string): Promise<EditorDirectorySourceRow[]> {
  if (directorySourceForTests) {
    return directorySourceForTests();
  }

  let profiles;
  if (countryCode) {
    const country = normalizeCountryInput(countryCode) ?? countryCode;
    const countryOption = getCountryByCode(country);
    const areas = listActiveParticipationAreas().filter(
      (area) => normalizeCountryInput(area.countrySlug) === country,
    );
    const usersByMember = await findAuthUsersByMemberIds(areas.map((area) => area.participantId));
    const paUserIds = [...usersByMember.values()].map((user) => user.userId);
    const [locationProfiles, paProfiles, paUserProfiles] = await Promise.all([
      listActivePublicMemberProfilesByCountryCandidates([
        country,
        country.toLowerCase(),
        countryOption?.name ?? "",
      ]),
      listActivePublicMemberProfilesByParticipationAreaIds(
        areas.map((area) => area.participationAreaId),
      ),
      findMemberProfilesByUserIds(paUserIds),
    ]);
    const unique = new Map<string, (typeof locationProfiles)[number]>();
    for (const profile of [...locationProfiles, ...paProfiles, ...paUserProfiles.values()]) {
      unique.set(profile.userId, profile);
    }
    profiles = [...unique.values()];
  } else {
    profiles = await listActivePublicMemberProfiles();
  }
  const userIds = profiles.map((profile) => profile.userId);
  const [users, memberships] = await Promise.all([
    findAuthUsersByIds(userIds),
    findMembershipsByUserIds(userIds),
  ]);

  return profiles.map((profile) => {
    const user = users.get(profile.userId);
    const participationArea =
      (profile.participationAreaId
        ? getParticipationAreaById(profile.participationAreaId)
        : null) ??
      (user?.memberId ? getActiveParticipationAreaForParticipant(user.memberId) : null);

    return {
      profile,
      membership: memberships.get(profile.userId) ?? null,
      participationArea,
      authUserActive: user?.status === "active",
    };
  });
}

export async function listEditorDirectory(input: {
  actorUserId: string;
  clientCountryCode?: string | null;
  search?: string;
  regionCode?: string;
  communityCode?: string;
  membership?: string;
  limit?: number;
  offset?: number;
}): Promise<EditorDirectoryResponse> {
  const { countryCode } = await assertActiveCountryEditorCapability({
    actorUserId: input.actorUserId,
    capability: "DIRECTORY_READ",
  });

  try {
    rejectUntrustedEditorCountryParameter({
      grantCountryCode: countryCode,
      clientCountryCode: input.clientCountryCode,
    });
  } catch {
    throw new AdministrationScopeMismatchError(
      "Territory is derived from the authenticated Editor grant.",
    );
  }

  let membership: EditorDirectoryMembershipDesignation | undefined;
  if (input.membership) {
    if (input.membership !== "participant" && input.membership !== "member") {
      throw new AdministrationValidationError("Invalid directory membership filter.");
    }
    membership = input.membership;
  }

  const rows = await loadDirectorySourceRows(countryCode);
  const visible = rows.flatMap((row) => {
    if (!row.authUserActive || !isEditorDirectoryProfileEligible(row.profile)) {
      return [];
    }
    const affiliation = resolveEditorDirectoryAffiliation({
      profile: row.profile,
      participationArea: row.participationArea,
      grantCountryCode: countryCode,
    });
    if (!affiliation) {
      return [];
    }
    return [
      toEditorDirectoryEntry({
        profile: row.profile,
        membership: row.membership,
        affiliation,
      }),
    ];
  });

  visible.sort((left, right) => left.displayName.localeCompare(right.displayName));

  const visibleParticipants = visible.filter(
    (entry) => entry.membershipDesignation === "participant",
  ).length;
  const visibleMembers = visible.filter(
    (entry) => entry.membershipDesignation === "member",
  ).length;

  const filtered = visible.filter((entry) =>
    editorDirectoryEntryMatchesFilters(entry, {
      search: input.search,
      regionCode: input.regionCode,
      communityCode: input.communityCode,
      membership,
    }),
  );

  const limit = clampLimit(input.limit);
  const offset = clampOffset(input.offset);
  const items = filtered.slice(offset, offset + limit);
  const population = await getCountryStatisticsPayload(countryCode);

  return {
    countryCode,
    items,
    total: filtered.length,
    limit,
    offset,
    hasMore: offset + items.length < filtered.length,
    counts: {
      visibleDirectoryTotal: visible.length,
      visibleParticipants,
      visibleMembers,
      countryPopulationParticipants: population?.data.participants ?? 0,
      countryPopulationMembers: population?.data.members ?? 0,
    },
  };
}
