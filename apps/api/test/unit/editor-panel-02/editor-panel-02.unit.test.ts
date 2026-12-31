/**
 * HU-EDITOR-PANEL-02 — capability contracts, COUNTRY-only assignment, directory privacy.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import {
  EDITOR_ACTIVATED_PANEL_CAPABILITY_IDS,
  EDITOR_COUNTRY_ONLY_CAPABILITY_IDS,
  type MemberProfile,
  type MembershipRecord,
  type ParticipationArea,
} from "@hu/types";

import {
  assertEditorCapabilitiesCompatibleWithScope,
  normalizeEditorCapabilities,
} from "../../../src/modules/editor-grants/editor-grant.authorization.js";
import { AdministrationValidationError } from "../../../src/modules/administration/administration.errors.js";
import {
  editorDirectoryEntryMatchesFilters,
  isEditorDirectoryProfileEligible,
  resolveEditorDirectoryAffiliation,
  toEditorDirectoryEntry,
} from "../../../src/modules/editor-grants/editor-directory.projection.js";
import {
  isWorldScopedInitiativeExcludedFromTerritorialCivicAnalytics,
  rejectUntrustedEditorCountryParameter,
} from "../../../src/modules/editor-grants/editor-territorial-read.contracts.js";

const dir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(dir, "../../../../../");

function readRepo(relativePath: string): string {
  return readFileSync(path.join(repoRoot, relativePath), "utf8");
}

function profile(overrides: Partial<MemberProfile> = {}): MemberProfile {
  return {
    profileId: "profile-1",
    userId: "user-1",
    memberNumber: "HU-TEST",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    displayName: "Ada Lovelace",
    publicName: "ada-lovelace",
    skills: [],
    participationVisibility: "public",
    language: "en",
    profileVisibility: "public",
    showOrganization: false,
    showLocation: true,
    showParticipationArea: true,
    membershipPubliclyVisible: false,
    skillsVisibility: "members_only",
    professionalLinksVisibility: "public",
    showInitiativesStatistics: true,
    showCollectiveDecisionsStatistics: true,
    showAlliesStatistics: true,
    showProposalsStatistics: true,
    showPetitionsStatistics: true,
    showCommitmentsStatistics: true,
    messagingPolicy: "active_allies",
    status: "active",
    country: "Canada",
    ...overrides,
  };
}

function area(overrides: Partial<ParticipationArea> = {}): ParticipationArea {
  return {
    participationAreaId: "area-1",
    participantId: "member-1",
    countrySlug: "CA",
    regionSlug: "BC",
    communitySlug: "vancouver",
    verificationStatus: "verified",
    status: "active",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("HU-EDITOR-PANEL-02 — capability contracts", () => {
  it("keeps later-task capabilities assignable but not activated as panel tools", () => {
    assert.ok(EDITOR_COUNTRY_ONLY_CAPABILITY_IDS.includes("DIRECTORY_READ"));
    assert.ok(EDITOR_COUNTRY_ONLY_CAPABILITY_IDS.includes("ANALYTICS_TRAFFIC_READ"));
    assert.ok(EDITOR_ACTIVATED_PANEL_CAPABILITY_IDS.includes("DIRECTORY_READ"));
    assert.equal(EDITOR_ACTIVATED_PANEL_CAPABILITY_IDS.includes("ANALYTICS_TRAFFIC_READ"), false);
    assert.equal(EDITOR_ACTIVATED_PANEL_CAPABILITY_IDS.includes("MODERATION_HISTORY_READ"), false);

    const panel = readRepo("apps/api/src/modules/editor-grants/editor-panel.service.ts");
    assert.match(panel, /DIRECTORY_READ/);
    assert.doesNotMatch(panel, /toolId: "analytics"/);
    assert.doesNotMatch(panel, /toolId: "geo-development"/);
    assert.doesNotMatch(panel, /toolId: "moderation-history"/);
  });

  it("rejects country-only capabilities on non-COUNTRY grants", () => {
    const capabilities = normalizeEditorCapabilities(["INITIATIVE_EDIT", "DIRECTORY_READ"]);
    assert.throws(
      () =>
        assertEditorCapabilitiesCompatibleWithScope(capabilities, { level: "WORLD" }),
      AdministrationValidationError,
    );
    assert.doesNotThrow(() =>
      assertEditorCapabilitiesCompatibleWithScope(capabilities, {
        level: "COUNTRY",
        countryCode: "CA",
      }),
    );
  });

  it("requires live ACTIVE country grant capability on the new directory endpoint", () => {
    const routes = readRepo("apps/api/src/modules/editor-grants/editor-panel.routes.ts");
    const service = readRepo("apps/api/src/modules/editor-grants/editor-directory.service.ts");
    const auth = readRepo("apps/api/src/modules/editor-grants/editor-grant.authorization.ts");
    assert.match(routes, /\/directory/);
    assert.match(service, /assertActiveCountryEditorCapability/);
    assert.match(auth, /grant.status !== "ACTIVE"|assertActiveEditorGrant/);
    assert.match(service, /rejectUntrustedEditorCountryParameter/);
  });
});

describe("HU-EDITOR-PANEL-02 — directory privacy", () => {
  it("excludes private and members-only profiles", () => {
    assert.equal(isEditorDirectoryProfileEligible(profile()), true);
    assert.equal(
      isEditorDirectoryProfileEligible(profile({ profileVisibility: "private" })),
      false,
    );
    assert.equal(
      isEditorDirectoryProfileEligible(profile({ profileVisibility: "members_only" })),
      false,
    );
  });

  it("does not leak hidden geography through membership or filters", () => {
    const hidden = resolveEditorDirectoryAffiliation({
      profile: profile({
        showLocation: false,
        showParticipationArea: false,
        participationVisibility: "private",
      }),
      participationArea: area(),
      grantCountryCode: "CA",
    });
    assert.equal(hidden, null);

    const visible = resolveEditorDirectoryAffiliation({
      profile: profile(),
      participationArea: area(),
      grantCountryCode: "CA",
    });
    assert.equal(visible?.countryCode, "CA");
    assert.equal(visible?.regionCode, "CA-BC");

    const otherCountry = resolveEditorDirectoryAffiliation({
      profile: profile(),
      participationArea: area({ countrySlug: "US", regionSlug: "WA" }),
      grantCountryCode: "CA",
    });
    assert.equal(otherCountry, null);
  });

  it("projects only Editor-safe fields and public membership designation", () => {
    const membership = {
      membershipId: "m1",
      userId: "user-1",
      status: "active_member",
      memberNumber: "HU-SECRET",
    } as MembershipRecord;
    const entry = toEditorDirectoryEntry({
      profile: profile(),
      membership,
      affiliation: {
        countryCode: "CA",
        regionCode: "BC",
        communityCode: "vancouver",
        regionCommunityPublic: true,
      },
    });
    assert.equal(entry.displayName, "Ada Lovelace");
    assert.equal(entry.publicProfileHref, "/member/ada-lovelace");
    assert.equal(entry.membershipDesignation, "member");
    assert.equal("email" in entry, false);
    assert.equal("memberNumber" in entry, false);
    assert.equal(
      editorDirectoryEntryMatchesFilters(entry, { regionCode: "ON" }),
      false,
    );
    assert.equal(
      editorDirectoryEntryMatchesFilters(entry, { regionCode: "BC" }),
      true,
    );
  });

  it("does not guess ambiguous country labels", () => {
    const affiliation = resolveEditorDirectoryAffiliation({
      profile: profile({
        showParticipationArea: false,
        country: "Not a real country",
      }),
      participationArea: null,
      grantCountryCode: "CA",
    });
    assert.equal(affiliation, null);
  });
});

describe("HU-EDITOR-PANEL-02 — later-task contracts", () => {
  it("keeps visitor-origin and content-territory metrics distinct and excludes World initiatives from later civic analytics", () => {
    const contracts = readRepo(
      "apps/api/src/modules/editor-grants/editor-territorial-read.contracts.ts",
    );
    assert.match(contracts, /visitor-origin/);
    assert.match(contracts, /content-territory/);
    assert.equal(
      isWorldScopedInitiativeExcludedFromTerritorialCivicAnalytics({
        participationScope: "world",
      }),
      true,
    );
    assert.throws(() =>
      rejectUntrustedEditorCountryParameter({
        grantCountryCode: "CA",
        clientCountryCode: "US",
      }),
    );
  });
});
