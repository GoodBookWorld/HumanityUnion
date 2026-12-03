import assert from "node:assert/strict";
import { after, describe, it } from "node:test";

process.env.NODE_ENV = "test";
process.env.NODE_TEST_ENV = "true";
process.env.INITIATIVE_PERSISTENCE = "memory";
process.env.INITIATIVE_SUPPORT_PERSISTENCE = "memory";

const { createInitiative, deleteInitiative, getInitiativeById, updateInitiative } = await import(
  "../../../src/modules/initiatives/initiative.store.js"
);
const {
  archiveInitiative,
  createInitiativeDraft,
  publishInitiative,
  republishInitiative,
  saveInitiativeDraft,
  updatePublishedInitiative,
} = await import("../../../src/modules/initiatives/initiative.service.js");
const { validateSaveInitiativeDraftInput } = await import(
  "../../../src/modules/initiatives/initiative.validators.js"
);
const { resolveFirstPublishedAt } = await import(
  "../../../src/modules/initiatives/resolve-first-published-at.js"
);
const { loadPublicWorldInitiatives } = await import(
  "../../../src/modules/initiatives/public-world-initiatives.routes.js"
);
const { isInitiativeEligibleForPublicProjection } = await import(
  "../../../src/modules/initiatives/initiative-public-projection.access.js"
);
const { enrichInitiativeSearchPage } = await import(
  "../../../src/modules/global-search/global-search.service.js"
);
const {
  resetInitiativeSupportMemoryStore,
  upsertRegisteredSupportRecord,
  upsertVisitorSupportRecord,
} = await import("../../../src/modules/initiative-support/initiative-support.memory.store.js");
const { getInitiativeSupportStatistics } = await import(
  "../../../src/modules/initiative-support/initiative-support.service.js"
);

const steward = { participantId: "hu-init-card-01-steward" };
const createdIds: string[] = [];

function draftInput(overrides: Record<string, unknown> = {}) {
  return {
    title: "Publication date fixture",
    description: "Fixture used to verify the first publication timestamp.",
    activityArea: "Environment and Climate",
    participationScope: "world",
    ...overrides,
  } as never;
}

after(() => {
  for (const initiativeId of createdIds) {
    deleteInitiative(initiativeId);
  }
  resetInitiativeSupportMemoryStore();
});

describe("HU-INIT-CARD-01 publication timestamp", () => {
  it("leaves firstPublishedAt absent on draft creation and ignores a client timestamp", () => {
    const draft = createInitiativeDraft(steward, draftInput());
    createdIds.push(draft.initiativeId);

    assert.equal(draft.firstPublishedAt, undefined);
    assert.equal(draft.lifecyclePhase, "draft");

    const parsed = validateSaveInitiativeDraftInput({
      title: "Renamed before publication",
      firstPublishedAt: "2000-01-01T00:00:00.000Z",
    });
    assert.equal("firstPublishedAt" in parsed, false);

    const saved = saveInitiativeDraft(steward, draft.initiativeId, parsed);
    assert.equal(saved.firstPublishedAt, undefined);
    assert.equal(saved.title, "Renamed before publication");
  });

  it("sets one timestamp for Standard and Public Choice and does not replace it", () => {
    const standard = publishInitiative(
      steward,
      createInitiativeDraft(steward, draftInput({ title: "Standard publication" })).initiativeId,
    );
    createdIds.push(standard.initiativeId);
    const choiceDraft = createInitiativeDraft(
      steward,
      draftInput({
        title: "Public Choice publication",
        lifecycleProfile: "PUBLIC_CHOICE",
        countrySlug: "us",
        activityArea: undefined,
        participationScope: "country",
      }),
    );
    createdIds.push(choiceDraft.initiativeId);
    const choice = publishInitiative(steward, choiceDraft.initiativeId);

    assert.equal(standard.lifecyclePhase, "projected");
    assert.equal(choice.lifecyclePhase, "projected");
    assert.equal(isValid(standard.firstPublishedAt), true);
    assert.equal(choice.firstPublishedAt, resolveFirstPublishedAt(choice));
    assert.equal(
      standard.timeline.find((event) => event.eventType === "initiative_projected")?.timestamp,
      standard.firstPublishedAt,
    );

    assert.throws(() => publishInitiative(steward, standard.initiativeId));
    assert.equal(getInitiativeById(standard.initiativeId)?.firstPublishedAt, standard.firstPublishedAt);

    const replaced = updateInitiative(standard.initiativeId, {
      title: "Edited after publication",
      firstPublishedAt: "1999-01-01T00:00:00.000Z",
    });
    assert.equal(replaced?.title, "Edited after publication");
    assert.equal(replaced?.firstPublishedAt, standard.firstPublishedAt);

    const edited = updatePublishedInitiative(steward, standard.initiativeId, {
      description: "A later description that must not move the publication date.",
    });
    assert.equal(edited.firstPublishedAt, standard.firstPublishedAt);

    const republished = republishInitiative(steward, standard.initiativeId, {
      title: "Republished title",
    });
    assert.equal(republished.firstPublishedAt, standard.firstPublishedAt);

    const archived = archiveInitiative(steward, choice.initiativeId);
    assert.equal(archived.lifecyclePhase, "archived");
    assert.equal(archived.firstPublishedAt, choice.firstPublishedAt);

    const hidden = updateInitiative(standard.initiativeId, { visibility: { policy: "steward_only" } });
    const restored = updateInitiative(standard.initiativeId, { visibility: { policy: "public" } });
    const blocked = updateInitiative(standard.initiativeId, {
      administrativelyBlocked: true,
      administrativeBlockAuthority: "ADMIN",
      administrativelyBlockedAt: "2026-02-01T00:00:00.000Z",
    });
    const unblocked = updateInitiative(standard.initiativeId, { administrativelyBlocked: false });
    for (const current of [hidden, restored, blocked, unblocked]) {
      assert.equal(current?.firstPublishedAt, standard.firstPublishedAt);
    }
  });

  it("does not treat an unfinished publication or unrelated timestamps as a public date", () => {
    const unfinished = createInitiative(historical("published", "initiative_published"));
    createdIds.push(unfinished.initiativeId);
    assert.equal(unfinished.firstPublishedAt, undefined);
    assert.equal(resolveFirstPublishedAt(unfinished), null);

    const archivedWithoutProjection = createInitiative(
      historical("archived", "initiative_published"),
    );
    createdIds.push(archivedWithoutProjection.initiativeId);
    assert.equal(resolveFirstPublishedAt(archivedWithoutProjection), null);

    const projectedEvent = "2024-05-01T12:00:00.000Z";
    const projected = createInitiative({
      ...historical("projected", "initiative_published", "2020-01-01T00:00:00.000Z"),
      updatedAt: "2026-01-01T00:00:00.000Z",
      timeline: [
        event("initiative_published", "2024-04-01T00:00:00.000Z"),
        event("initiative_projected", projectedEvent, { projectedAt: "2024-04-30T00:00:00.000Z" }),
        event("initiative_revision_published", "2025-01-01T00:00:00.000Z"),
      ],
    });
    createdIds.push(projected.initiativeId);
    assert.equal(resolveFirstPublishedAt(projected), projectedEvent);

    const metadataFallback = createInitiative({
      ...historical("projected", "initiative_projected", "not-a-date"),
      timeline: [
        event("initiative_projected", "not-a-date", { projectedAt: "2024-06-01T00:00:00.000Z" }),
      ],
    });
    createdIds.push(metadataFallback.initiativeId);
    assert.equal(resolveFirstPublishedAt(metadataFallback), "2024-06-01T00:00:00.000Z");

    const publishedOnlyEvidence = createInitiative({
      ...historical("projected", "initiative_published", "2023-03-03T03:03:03.000Z"),
      timeline: [event("initiative_published", "2023-03-03T03:03:03.000Z")],
    });
    createdIds.push(publishedOnlyEvidence.initiativeId);
    assert.equal(resolveFirstPublishedAt(publishedOnlyEvidence), "2023-03-03T03:03:03.000Z");
    assert.notEqual(resolveFirstPublishedAt(publishedOnlyEvidence), publishedOnlyEvidence.createdAt);
    assert.notEqual(resolveFirstPublishedAt(publishedOnlyEvidence), publishedOnlyEvidence.updatedAt);
  });

  it("serves Home from the world response and keeps publishedAt as updatedAt", async () => {
    resetInitiativeSupportMemoryStore();
    const published = publishInitiative(
      steward,
      createInitiativeDraft(steward, draftInput({ title: "Home world card" })).initiativeId,
    );
    createdIds.push(published.initiativeId);
    upsertRegisteredSupportRecord({
      initiativeId: published.initiativeId,
      userId: "member-1",
      signal: "like",
      audienceKind: "members",
    });
    upsertVisitorSupportRecord({
      initiativeId: published.initiativeId,
      visitorKey: "visitor-1",
      signal: "like",
    });
    upsertRegisteredSupportRecord({
      initiativeId: published.initiativeId,
      userId: "member-2",
      signal: "dislike",
      audienceKind: "participants",
    });

    const stats = await getInitiativeSupportStatistics({ initiativeId: published.initiativeId });
    const payload = await loadPublicWorldInitiatives(18);
    const card = payload.initiatives.find((item) => item.initiativeId === published.initiativeId);

    assert.ok(card);
    assert.equal(card?.publishedAt, published.updatedAt);
    assert.equal(card?.firstPublishedAt, published.firstPublishedAt);
    assert.deepEqual(card?.supportSummary, {
      likes: stats.likes.total,
      dislikes: stats.dislikes.total,
    });
    assert.equal(card?.supportSummary?.likes, 2);
    assert.equal(card?.supportSummary?.dislikes, 1);
    assert.equal(JSON.stringify(card).includes("member-1"), false);
    assert.equal(JSON.stringify(card).includes("visitor-1"), false);

    const blocked = updateInitiative(published.initiativeId, { administrativelyBlocked: true });
    assert.equal(isInitiativeEligibleForPublicProjection(blocked!), false);
    const afterBlock = await loadPublicWorldInitiatives(18);
    assert.equal(
      afterBlock.initiatives.some((item) => item.initiativeId === published.initiativeId),
      false,
    );
    updateInitiative(published.initiativeId, { administrativelyBlocked: false });
  });

  it("enriches only initiative rows on a search page", async () => {
    const published = publishInitiative(
      steward,
      createInitiativeDraft(steward, draftInput({ title: "Search page initiative" })).initiativeId,
    );
    createdIds.push(published.initiativeId);
    const page = await enrichInitiativeSearchPage([
      searchResult("initiative", published.initiativeId, published.updatedAt),
      searchResult("petition", "petition-1", "2026-02-02T00:00:00.000Z"),
    ]);

    assert.equal(page[0]?.firstPublishedAt, published.firstPublishedAt);
    assert.deepEqual(page[0]?.supportSummary, { likes: 0, dislikes: 0 });
    assert.equal(page[0]?.updatedAt, published.updatedAt);
    assert.equal(page[1]?.firstPublishedAt, undefined);
    assert.equal(page[1]?.supportSummary, undefined);
    assert.equal(page.length, 2);
  });
});

function isValid(value: string | undefined): boolean {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

function historical(
  lifecyclePhase: "published" | "projected" | "archived",
  eventType: string,
  timestamp = "2022-02-02T00:00:00.000Z",
) {
  const initiativeId = `hu-init-card-01-${lifecyclePhase}-${eventType}-${createdIds.length}-${Date.now()}`;
  return {
    initiativeId,
    stewardId: steward.participantId,
    createdAt: "2019-01-01T00:00:00.000Z",
    updatedAt: "2026-08-01T00:00:00.000Z",
    title: "Historical",
    description: "Historical fixture",
    status: "proposal" as const,
    lifecyclePhase,
    visibility: { policy: "public" as const },
    metadata: {
      category: "",
      tags: [],
      region: "",
      language: "en",
      communitySlug: "",
      activityArea: "Environment and Climate",
      participationScope: "world" as const,
    },
    revisions: [],
    contributions: [],
    timeline: [event(eventType, timestamp)],
  };
}

function event(
  eventType: string,
  timestamp: string,
  metadata: Record<string, unknown> = {},
) {
  return {
    eventId: `event-${eventType}-${timestamp}`,
    eventType,
    timestamp,
    metadata,
  };
}

function searchResult(entityType: "initiative" | "petition", entityId: string, updatedAt: string) {
  return {
    entityType,
    entityId,
    title: entityId,
    summary: "summary",
    publicUrl: `/initiatives/public/${entityId}`,
    status: "projected",
    updatedAt,
    matchedFields: ["title"],
    explanation: "match",
  } as const;
}
