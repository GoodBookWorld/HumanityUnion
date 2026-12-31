/**
 * HU-EDITOR-PANEL-03 — territorial analytics, civic metrics, geo development, and RRP privacy.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import {
  EDITOR_ACTIVATED_PANEL_CAPABILITY_IDS,
  resolvePublicChoiceBallotMode,
} from "@hu/types";

import { resolveTerritorialPageAttribution, stripLocalePrefixFromTrafficPath } from "../../../src/modules/editor-grants/editor-page-attribution.js";
import { readCandidateSelections } from "../../../src/modules/initiative-decision-vote/initiative-decision-vote-selection.js";
import {
  isWorldScopedInitiativeExcludedFromTerritorialCivicAnalytics,
  rejectUntrustedEditorCountryParameter,
} from "../../../src/modules/editor-grants/editor-territorial-read.contracts.js";
import { parseBoundedLimit, parseBoundedOffset } from "../../../src/modules/editor-grants/editor-country-scope.js";

const dir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(dir, "../../../../../");

function readRepo(relativePath: string): string {
  return readFileSync(path.join(repoRoot, relativePath), "utf8");
}

describe("HU-EDITOR-PANEL-03 — capability activation and authorization", () => {
  it("activates 03 read capabilities and 04 panel capabilities", () => {
    assert.equal(EDITOR_ACTIVATED_PANEL_CAPABILITY_IDS.includes("ANALYTICS_TRAFFIC_READ"), true);
    assert.equal(EDITOR_ACTIVATED_PANEL_CAPABILITY_IDS.includes("ANALYTICS_PAGES_READ"), true);
    assert.equal(EDITOR_ACTIVATED_PANEL_CAPABILITY_IDS.includes("CIVIC_ACTIVITY_READ"), true);
    assert.equal(EDITOR_ACTIVATED_PANEL_CAPABILITY_IDS.includes("GEO_DEVELOPMENT_READ"), true);
    assert.equal(EDITOR_ACTIVATED_PANEL_CAPABILITY_IDS.includes("RRP_OVERVIEW_READ"), true);
    assert.equal(EDITOR_ACTIVATED_PANEL_CAPABILITY_IDS.includes("EDITOR_NOTIFICATIONS_READ"), true);
    assert.equal(EDITOR_ACTIVATED_PANEL_CAPABILITY_IDS.includes("MODERATION_HISTORY_READ"), true);
  });

  it("enforces country grant capability, forged country rejection, and private cache headers", () => {
    const routes = readRepo("apps/api/src/modules/editor-grants/editor-panel.routes.ts");
    const traffic = readRepo("apps/api/src/modules/traffic-analytics/editor-country-traffic.service.ts");
    const pages = readRepo("apps/api/src/modules/traffic-analytics/editor-country-pages.service.ts");
    const civic = readRepo("apps/api/src/modules/civic-activity/civic-activity.service.ts");
    const geo = readRepo("apps/api/src/modules/editor-grants/editor-geo-development.service.ts");
    const rrp = readRepo("apps/api/src/modules/rrp-application/rrp-overview.service.ts");
    assert.match(routes, /\/analytics\/traffic/);
    assert.match(routes, /\/analytics\/pages/);
    assert.match(routes, /\/analytics\/civic-activity/);
    assert.match(routes, /\/geo-development/);
    assert.match(routes, /\/rrp-overview/);
    assert.match(routes, /private, no-store/);
    assert.match(traffic, /ANALYTICS_TRAFFIC_READ/);
    assert.match(pages, /ANALYTICS_PAGES_READ/);
    assert.match(civic, /CIVIC_ACTIVITY_READ/);
    assert.match(geo, /GEO_DEVELOPMENT_READ/);
    assert.match(rrp, /RRP_OVERVIEW_READ/);
    assert.throws(() =>
      rejectUntrustedEditorCountryParameter({
        grantCountryCode: "CA",
        clientCountryCode: "US",
      }),
    );
  });

  it("keeps Admin analytics and RRP overview on Admin routes", () => {
    const trafficRoutes = readRepo("apps/api/src/modules/traffic-analytics/traffic-analytics.routes.ts");
    const rrpRoutes = readRepo("apps/api/src/modules/rrp-application/rrp-application-admin.routes.ts");
    assert.match(trafficRoutes, /\/civic-activity/);
    assert.match(trafficRoutes, /getAdminCivicActivityAnalytics/);
    assert.match(rrpRoutes, /\/overview/);
    assert.ok(rrpRoutes.indexOf('"/overview"') < rrpRoutes.indexOf('"/:applicationId"'));
  });
});

describe("HU-EDITOR-PANEL-03 — visitor origin versus content territory", () => {
  it("attributes localized country, region, and community pages from authoritative identifiers", () => {
    assert.equal(stripLocalePrefixFromTrafficPath("/uk/countries/CA"), "/countries/CA");
    const country = resolveTerritorialPageAttribution("/uk/countries/CA");
    assert.equal(country.attributed, true);
    if (country.attributed) {
      assert.equal(country.level, "country");
      assert.equal(country.countryCode, "CA");
    }

    const region = resolveTerritorialPageAttribution("/region/CA-BC");
    assert.equal(region.attributed, true);
    if (region.attributed) {
      assert.equal(region.level, "region");
      assert.equal(region.countryCode, "CA");
    }

    const community = resolveTerritorialPageAttribution("/community/nelson-community-garden");
    assert.equal(community.attributed, true);
    if (community.attributed) {
      assert.equal(community.level, "community");
      assert.equal(community.countryCode, "CA");
    }
  });

  it("excludes collapsed initiative paths, unrelated paths, and ambiguous geography", () => {
    assert.equal(
      resolveTerritorialPageAttribution("/initiatives/public/:initiativeId").attributed,
      false,
    );
    assert.equal(resolveTerritorialPageAttribution("/blog/hello").attributed, false);
    assert.equal(resolveTerritorialPageAttribution("/countries/not-a-country").attributed, false);
  });

  it("keeps visitor-origin traffic separate from content-territory page analytics", () => {
    const traffic = readRepo("apps/api/src/modules/traffic-analytics/editor-country-traffic.service.ts");
    const pages = readRepo("apps/api/src/modules/traffic-analytics/editor-country-pages.service.ts");
    assert.match(traffic, /countryCode,/);
    assert.match(traffic, /unknownOriginExcluded: true/);
    assert.match(pages, /visitorOriginIndependent: true/);
    assert.match(pages, /collapsedInitiativePathsExcluded: true/);
    assert.doesNotMatch(pages, /countryCode: countryCode/);
  });
});

describe("HU-EDITOR-PANEL-03 — civic metrics and World-scope exclusion", () => {
  it("excludes World-scoped initiatives from country civic analytics", () => {
    assert.equal(
      isWorldScopedInitiativeExcludedFromTerritorialCivicAnalytics({
        participationScope: "world",
      }),
      true,
    );
    const civic = readRepo("apps/api/src/modules/civic-activity/civic-activity.service.ts");
    assert.match(civic, /worldScopedInitiativesIncluded: input.countryCode === null/);
    assert.match(civic, /historicalSnapshotsReconstructed: false/);
    assert.match(civic, /initiative-bootstrap-/);
  });

  it("counts Multiple Choice candidate selections separately from votes", () => {
    const selections = readCandidateSelections(
      {
        choice: "candidate",
        candidateIds: ["a", "b", "a"],
      },
      resolvePublicChoiceBallotMode("SELECT_MULTIPLE_CANDIDATES"),
    );
    assert.deepEqual(selections, ["a", "b"]);
    const single = readCandidateSelections(
      {
        choice: "candidate",
        candidateIds: ["a", "b"],
      },
      resolvePublicChoiceBallotMode("SELECT_ONE_CANDIDATE"),
    );
    assert.deepEqual(single, ["a"]);
    const supportOppose = readCandidateSelections(
      { choice: "support" },
      resolvePublicChoiceBallotMode("SUPPORT_OPPOSE"),
    );
    assert.deepEqual(supportOppose, []);
  });

  it("distinguishes unavailable metrics from measured zeros", () => {
    const civic = readRepo("apps/api/src/modules/civic-activity/civic-activity.service.ts");
    assert.match(civic, /available: false/);
    assert.match(civic, /Participant counts require persistence/);
    const geo = readRepo("apps/api/src/modules/editor-grants/editor-geo-development.service.ts");
    assert.match(geo, /unavailable\(/);
    assert.match(geo, /EDITOR_SMALL_GROUP_THRESHOLD/);
  });
});

describe("HU-EDITOR-PANEL-03 — RRP privacy and query bounds", () => {
  it("projects Editor RRP as aggregates plus public representatives", () => {
    const rrp = readRepo("apps/api/src/modules/rrp-application/rrp-overview.service.ts");
    assert.match(rrp, /EDITOR_RRP_ACCESS_KIND/);
    assert.match(rrp, /excludeHidden: true/);
    assert.match(rrp, /listPublicByCountry/);
    assert.doesNotMatch(rrp, /applicantEmail|contactEmail|reviewerNotes|conversation/);
    const repo = readRepo("apps/api/src/modules/rrp-application/rrp-application.repository.ts");
    assert.match(repo, /listRrpApplicationOverviewRows/);
    assert.doesNotMatch(repo, /listRrpApplicationOverviewRows[\s\S]{0,400}applicantName/);
  });

  it("bounds pagination and directory country retrieval", () => {
    assert.equal(parseBoundedLimit("500"), 100);
    assert.equal(parseBoundedOffset("-4"), 0);
    const directory = readRepo("apps/api/src/modules/editor-grants/editor-directory.service.ts");
    assert.match(directory, /listActivePublicMemberProfilesByCountryCandidates/);
    assert.match(directory, /listActiveParticipationAreas/);
    const pages = readRepo("apps/api/src/modules/traffic-analytics/editor-country-pages.service.ts");
    assert.match(pages, /EDITOR_PAGE_PATH_AGGREGATION_LIMIT/);
    assert.match(pages, /aggregateTrafficPathViews/);
  });
});
