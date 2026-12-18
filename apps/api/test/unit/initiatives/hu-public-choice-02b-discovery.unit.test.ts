import assert from "node:assert/strict";
import { after, before, it } from "node:test";

import type { CivicSearchMetadata, Initiative } from "@hu/types";

process.env.NODE_TEST_ENV = "true";
process.env.INITIATIVE_PERSISTENCE = "memory";
process.env.INITIATIVE_COLLECTIVE_DECISION_PERSISTENCE = "memory";
delete process.env.MONGODB_URI;

const { buildSearchMetadata } =
  await import("../../../src/modules/capability02-integration/capability02-integration.service.js");
const { civicNominationToSearchMetadata } =
  await import("../../../src/modules/civic-nomination/civic-nomination.projection.js");
const { listCountryCodesWithPublicInitiatives, listCountryInitiativeCardProjections, toCountryInitiativeCardProjection } =
  await import("../../../src/modules/country-statistics/country-public.service.js");
const { getCountryStatisticsPayload } =
  await import("../../../src/modules/country-statistics/country-statistics.service.js");
const { buildRegionPublicProjection, listPublicRegionsWithContent } =
  await import("../../../src/modules/country-statistics/region-public.service.js");
const { resetGlobalSearchIndexForTests, setGlobalSearchIndexForTests } =
  await import("../../../src/modules/global-search/global-search.index.js");
const { searchPublicCivicRecords } =
  await import("../../../src/modules/global-search/global-search.service.js");
const { createDecision, deleteDecisionsByStewardIdForTests } =
  await import("../../../src/modules/initiative-collective-decision/initiative-collective-decision.store.js");
const { createInitiative, deleteInitiative, getInitiativeById } =
  await import("../../../src/modules/initiatives/initiative.store.js");
const { listWorldInitiativeCardProjections } =
  await import("../../../src/modules/initiatives/initiative-world-initiatives.projection.js");
const { listPublicSitemapInitiatives } =
  await import("../../../src/modules/sitemap/public-sitemap.service.js");

const marker = "scope-elections-02b";
const stewardId = `${marker}-steward`;
const time = "2026-10-11T00:00:00.000Z";
const page = { limit: 20, offset: 0 };

function initiative(
  name: string,
  scope: "world" | "region",
  overrides: Partial<Initiative> = {},
): Initiative {
  const world = scope === "world";
  return {
    initiativeId: `${marker}-${name.toLowerCase()}`,
    stewardId,
    title: `${marker} ${name}`,
    description: "Choose a representative.",
    createdAt: time,
    updatedAt: time,
    lifecycleProfile: "PUBLIC_CHOICE",
    lifecyclePhase: "projected",
    visibility: { policy: "public" },
    status: "discussion",
    metadata: {
      category: "Governance",
      tags: [],
      activityArea: "Governance",
      language: "en",
      participationScope: scope,
      countrySlug: world ? "US" : "CA",
      regionSlug: world ? "US-CA" : "CA-BC",
      region: world ? "California" : "British Columbia",
      communitySlug: world ? "affiliated-city" : "",
    },
    revisions: [],
    contributions: [],
    timeline: [],
    ...overrides,
  };
}

const worldChoice = initiative("World", "world", { updatedAt: "2026-10-12T00:00:00.000Z" });
const regionalChoice = initiative("Regional", "region");
const standardWorld = initiative("Standard", "world", { lifecycleProfile: "STANDARD" });
const blockedChoice = initiative("Blocked", "world", { administrativelyBlocked: true });
const privateChoice = initiative("Private", "world", { visibility: { policy: "steward_only" } });
const initiatives = [worldChoice, regionalChoice, standardWorld, blockedChoice, privateChoice];
const worldDecisionId = `${worldChoice.initiativeId}-decision`;
const regionDecisionId = `${regionalChoice.initiativeId}-decision`;
const nominationId = `${marker}-nomination`;

function toTestIndexEntry(metadata: CivicSearchMetadata) {
  const normalize = (value?: string) => value?.trim().toLowerCase() ?? "";
  return {
    ...metadata,
    normalizedTitle: normalize(metadata.title),
    normalizedSummary: normalize(metadata.summary),
    normalizedCountry: normalize(metadata.country),
    normalizedRegion: normalize(metadata.region),
    normalizedCommunity: normalize(metadata.community),
    normalizedActivityArea: normalize(metadata.activityArea),
    normalizedStatus: normalize(metadata.status),
    normalizedEntityType: normalize(metadata.entityType),
    normalizedCountryLabel: normalize(metadata.countryLabel),
    normalizedRegionLabel: normalize(metadata.regionLabel),
    normalizedCountryCode: normalize(metadata.countryCode),
    normalizedRegionCode: normalize(metadata.regionCode),
    normalizedTranslatedTitles: {},
    normalizedTranslatedSummaries: {},
    normalizedTerminologyAliasesByLanguage: {},
  };
}

before(async () => {
  initiatives.forEach(createInitiative);
  for (const [decisionId, owner] of [
    [worldDecisionId, worldChoice],
    [regionDecisionId, regionalChoice],
  ] as const) {
    createDecision({
      decisionId,
      initiativeId: owner.initiativeId,
      decisionSessionId: null,
      stewardId,
      sequenceNumber: 1,
      participationScope: owner.metadata.participationScope!,
      status: "opened",
      question: `${marker} Pick the ${owner === worldChoice ? "World" : "regional"} representative`,
      openedAt: time,
      createdAt: time,
      updatedAt: time,
    });
  }
  const nomination = civicNominationToSearchMetadata({
    nominationId,
    nominationType: "self",
    institutionRole: "humanity_council",
    nomineeName: `${marker} local nominee`,
    nominatedByProfileId: "nomination-profile",
    nominatedByUserId: "nomination-user",
    status: "published",
    countrySlug: "US",
    regionSlug: "California",
    expertiseAreas: [],
    experienceSummary: "",
    confirmedAchievements: "",
    evidenceLinks: [],
    visionStatement: "",
    conflictOfInterest: { status: "none_known" },
    declarations: {
      supportsUdhr: true,
      supportsHumanityUnionPrinciples: true,
      understandsNoAutomaticAppointment: true,
      confirmsAccuracy: true,
    },
    nominationVersion: 1,
    createdAt: time,
    updatedAt: time,
  });
  assert.ok(nomination);
  const metadata = await Promise.all([
    ...initiatives.map((record) => buildSearchMetadata("initiative", record.initiativeId)),
    buildSearchMetadata("collective_decision", worldDecisionId),
    buildSearchMetadata("collective_decision", regionDecisionId),
  ]);
  const entries = metadata.filter((entry) => entry != null);
  assert.ok(entries.some((entry) => entry.entityId === worldDecisionId));
  assert.ok(entries.some((entry) => entry.entityId === regionDecisionId));
  // Use real metadata and search/grouping; avoid the full index build's Mongo petition read.
  setGlobalSearchIndexForTests([...entries, nomination].map(toTestIndexEntry));
});

after(() => {
  initiatives.forEach((record) => deleteInitiative(record.initiativeId));
  deleteDecisionsByStewardIdForTests(stewardId);
  resetGlobalSearchIndexForTests();
});

it("keeps World elections and their decisions in generic Search without geographic facets", async () => {
  const query = { ...page, q: `${marker} World`, lifecycleProfile: "PUBLIC_CHOICE" } as const;
  const flat = await searchPublicCivicRecords(query);
  assert.ok(flat.results.some((item) => item.entityId === worldChoice.initiativeId));
  assert.deepEqual(flat.facets.countries, []);
  assert.deepEqual(flat.facets.regions, []);
  assert.deepEqual(flat.facets.communities, []);

  const grouped = await searchPublicCivicRecords({
    ...query,
    q: `${marker} Pick the World representative`,
    view: "grouped",
    limit: 1,
  });
  assert.equal(grouped.total, 1);
  assert.equal(grouped.hasMore, false);
  const group = grouped.displayResults?.[0];
  assert.ok(group?.kind === "initiative_group");
  assert.equal(group.initiativeId, worldChoice.initiativeId);
  assert.equal(group.countryCode, undefined);
  assert.equal(group.regionCode, undefined);
  const decision = group.stages
    .flatMap((stage) => stage.records)
    .find((record) => record.entityId === worldDecisionId);
  assert.ok(decision);
  assert.equal(decision.countryCode, undefined);
  assert.equal(decision.regionCode, undefined);
});

it("excludes World elections and their decisions from geographic Search without affecting local records", async () => {
  const query = { ...page, q: marker, lifecycleProfile: "PUBLIC_CHOICE" } as const;
  const unfiltered = await searchPublicCivicRecords(query);
  assert.deepEqual(
    new Set(unfiltered.results.map((item) => item.entityId)),
    new Set([
      worldChoice.initiativeId,
      worldDecisionId,
      regionalChoice.initiativeId,
      regionDecisionId,
    ]),
  );
  for (const filters of [
    { country: "US" },
    { region: "US-CA" },
    { community: "affiliated-city" },
  ]) {
    for (const view of ["flat", "grouped"] as const) {
      assert.equal((await searchPublicCivicRecords({ ...query, ...filters, view })).total, 0);
    }
  }

  const local = await searchPublicCivicRecords({ ...page, q: marker, region: "CA-BC" });
  assert.deepEqual(
    new Set(local.results.map((item) => item.entityId)),
    new Set([regionalChoice.initiativeId, regionDecisionId]),
  );
  const independent = await searchPublicCivicRecords({ ...page, q: marker, country: "US" });
  assert.deepEqual(
    new Set(independent.results.map((item) => item.entityId)),
    new Set([nominationId]),
  );
  const generic = await searchPublicCivicRecords({ ...page, q: marker });
  assert.ok(generic.results.some((item) => item.entityId === standardWorld.initiativeId));
  const locationText = await searchPublicCivicRecords({
    ...page,
    q: "California",
    lifecycleProfile: "PUBLIC_CHOICE",
  });
  assert.equal(locationText.total, 0, "affiliation alone must not match as search text");
});

it("keeps World elections out of local widgets, statistics and sitemap inputs", async () => {
  const countryCards = await listCountryInitiativeCardProjections("US", {
    lifecycleProfile: "PUBLIC_CHOICE",
  });
  assert.deepEqual(countryCards, []);
  assert.deepEqual([...listCountryCodesWithPublicInitiatives(initiatives)], ["CA"]);
  assert.deepEqual(
    listPublicRegionsWithContent(initiatives).map((region) => region.regionCode),
    ["CA-BC"],
  );
  assert.ok(
    listPublicSitemapInitiatives(initiatives).some(
      (entry) => entry.initiativeId === worldChoice.initiativeId,
    ),
  );

  const country = await getCountryStatisticsPayload("US");
  assert.equal(country?.data.initiatives, 0, "neither World profile counts as local");
  assert.equal(country?.data.collectiveDecisions, 0);
  const localCountry = await getCountryStatisticsPayload("CA");
  assert.equal(localCountry?.data.initiatives, 1);
  assert.equal(localCountry?.data.collectiveDecisions, 1);

  const worldRegion = await buildRegionPublicProjection("US", "US-CA");
  assert.deepEqual(worldRegion?.projections.latestInitiatives.initiatives, []);
  assert.equal(
    worldRegion?.projections.pipeline.stages.find(
      (stage) => stage.stageId === "collective-decision",
    )?.count,
    0,
  );
  const localRegion = await buildRegionPublicProjection("CA", "CA-BC");
  assert.equal(
    localRegion?.projections.latestInitiatives.initiatives[0]?.initiativeId,
    regionalChoice.initiativeId,
  );
  assert.equal(
    localRegion?.projections.pipeline.stages.find(
      (stage) => stage.stageId === "collective-decision",
    )?.count,
    1,
  );
});

it("keeps eligible Public Choice in the mixed World feed without classifying retained affiliation", () => {
  const cards = listWorldInitiativeCardProjections(initiatives);
  assert.deepEqual(
    cards.map((card) => card.initiativeId),
    [worldChoice.initiativeId, standardWorld.initiativeId],
  );
  for (const card of cards) {
    assert.equal(card.participationScope, "world");
    assert.equal(card.geographyLabel, "World");
    assert.equal(card.countryCode, undefined);
    assert.equal(card.regionCode, undefined);
    assert.equal(card.communitySlug, undefined);
  }
  assert.deepEqual(
    listWorldInitiativeCardProjections(initiatives, 1).map((card) => card.initiativeId),
    [worldChoice.initiativeId],
  );
  assert.equal(getInitiativeById(worldChoice.initiativeId)?.metadata.countrySlug, "US");
  assert.equal(getInitiativeById(worldChoice.initiativeId)?.metadata.regionSlug, "US-CA");
});

it("formats Country, Region and Community cards without changing retained affiliations", () => {
  for (const lifecycleProfile of ["STANDARD", "PUBLIC_CHOICE"] as const) {
    for (const [participationScope, expected] of [
      ["country", "Canada"],
      ["region", "British Columbia · Canada"],
      ["community", "Nelson Community Garden · British Columbia · Canada"],
    ] as const) {
      const local = {
        ...regionalChoice,
        lifecycleProfile,
        metadata: {
          ...regionalChoice.metadata,
          participationScope,
          communitySlug: "nelson-community-garden",
          communityAssociation: "An election name, not a city",
        },
      };
      const card = toCountryInitiativeCardProjection(local);
      assert.equal(card.geographyLabel, expected);
      assert.equal(card.participationScope, participationScope);
      assert.equal(card.communitySlug, "nelson-community-garden");
      assert.equal(local.metadata.regionSlug, "CA-BC");
    }
  }
});
