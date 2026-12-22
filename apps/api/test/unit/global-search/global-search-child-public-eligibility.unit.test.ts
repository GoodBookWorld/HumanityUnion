import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";

import type { CivicSearchQuery, DecisionSession, InitiativeImprovementProposal } from "@hu/types";

process.env.NODE_TEST_ENV = "true";
process.env.INITIATIVE_PERSISTENCE = "memory";
process.env.DECISION_SESSION_PERSISTENCE = "memory";
process.env.INITIATIVE_IMPROVEMENT_PROPOSAL_PERSISTENCE = "memory";
process.env.INITIATIVE_COLLABORATIVE_ANALYSIS_PERSISTENCE = "memory";
process.env.INITIATIVE_IMPLEMENTATION_TRACKING_PERSISTENCE = "memory";
process.env.PUBLIC_CIVIC_ARCHIVE_PERSISTENCE = "memory";
process.env.CONTENT_TRANSLATION_PERSISTENCE = "memory";
delete process.env.MONGODB_URI;

const {
  buildGlobalSearchIndex,
  getGlobalSearchIndex,
  resetGlobalSearchIndexForTests,
  setGlobalSearchIndexBuilderForTests,
} = await import("../../../src/modules/global-search/global-search.index.js");
const { searchPublicCivicRecords } = await import(
  "../../../src/modules/global-search/global-search.service.js"
);
const { buildIntegrationView } = await import(
  "../../../src/modules/capability02-integration/capability02-integration.service.js"
);
const { createInitiative, deleteInitiative } = await import(
  "../../../src/modules/initiatives/initiative.store.js"
);
const { createSession, deleteSessionsByStewardIdForTests, updateSession } = await import(
  "../../../src/modules/decision-session/decision-session.store.js"
);
const { getPublicDecisionSession } = await import(
  "../../../src/modules/decision-session/public-decision-session.projection.js"
);
const { createProposal, deleteProposalsByAuthorIdForTests, updateProposal } = await import(
  "../../../src/modules/initiative-improvement-proposal/initiative-improvement-proposal.store.js"
);
const { getPublicInitiativeImprovementProposal } = await import(
  "../../../src/modules/initiative-improvement-proposal/public-initiative-improvement-proposal.projection.js"
);
const { createAnalysis, deleteAnalysesByAuthorIdForTests, updateAnalysis } = await import(
  "../../../src/modules/initiative-collaborative-analysis/initiative-collaborative-analysis.store.js"
);
const { getPublicInitiativeCollaborativeAnalysis } = await import(
  "../../../src/modules/initiative-collaborative-analysis/public-initiative-collaborative-analysis.projection.js"
);
const { createTracking, deleteTrackingsByParticipantIdForTests } = await import(
  "../../../src/modules/initiative-implementation-tracking/initiative-implementation-tracking.store.js"
);
const { createArchiveRecord, deleteArchiveRecordsByAuthorIdForTests, updateArchiveRecord } = await import(
  "../../../src/modules/public-civic-archive/public-civic-archive.store.js"
);
const { setMediaResourceForceMemoryForTests } = await import(
  "../../../src/modules/media-resources/persistence/media-resource.repository.js"
);

const INITIATIVE = "hu02a-search-initiative";
const PARTICIPANT = "hu02a-search-participant";
const ANALYSIS = "hu02a-search-analysis";
const TITLE = "Hygiene02a marina logistics proposal";
const NOW = "2026-11-01T00:00:00.000Z";
const QUERY = { q: TITLE, limit: 20, offset: 0 };
const SESSION_STATUSES = ["draft", "published", "closed", "archived"] as const;
const PROPOSAL_STATUSES = [
  "draft", "submitted", "accepted", "partially_accepted", "declined", "archived",
] as const;

function seedSession(status: DecisionSession["status"], initiativeId = INITIATIVE): string {
  const sessionId = `${initiativeId}-session-${status}`;
  createSession({
    sessionId,
    initiativeId,
    initiativeVersion: 1,
    stewardId: PARTICIPANT,
    title: `Session ${status}`,
    purpose: "Prepare a civic decision",
    decisionQuestion: "How should the marina change?",
    status,
    opensAt: NOW,
    closesAt: NOW,
    createdAt: NOW,
    updatedAt: NOW,
  });
  return sessionId;
}

function seedProposal(status: InitiativeImprovementProposal["status"]): string {
  const proposalId = `hu02a-search-proposal-${status}`;
  createProposal({
    proposalId,
    initiativeId: INITIATIVE,
    analysisId: ANALYSIS,
    authorId: PARTICIPANT,
    targetSection: `${TITLE} ${status}`,
    currentIssue: "Walking access",
    proposedChange: "Provide public access",
    rationale: "",
    expectedImprovement: "",
    references: "",
    status,
    createdAt: NOW,
    updatedAt: NOW,
  });
  return proposalId;
}

function seedAnalysis(): void {
  createAnalysis({
    analysisId: ANALYSIS,
    initiativeId: INITIATIVE,
    authorId: PARTICIPANT,
    title: `${TITLE} analysis`,
    summary: "Review of routes",
    supportingEvidence: "",
    risks: "",
    suggestedImprovements: "",
    references: "",
    status: "published",
    initiativeVersion: 1,
    createdAt: NOW,
    updatedAt: NOW,
  });
}

function seedArchive(archiveRecordId: string, fixture = false): void {
  const impactId = `${archiveRecordId}-impact`;
  createArchiveRecord({
    archiveRecordId,
    initiativeId: INITIATIVE,
    impactId,
    authorId: PARTICIPANT,
    stewardId: PARTICIPANT,
    title: `${TITLE} archive`,
    summary: "Published history",
    country: "",
    region: "",
    community: "",
    activityArea: "",
    participationScope: "community",
    implementationPeriod: "2026",
    archivedVersion: 1,
    status: "published",
    createdAt: NOW,
    updatedAt: NOW,
    references: {
      initiativeId: INITIATIVE,
      initiativeVersion: 1,
      decisionId: "",
      commitmentId: "",
      trackingId: "",
      impactId,
    },
    lessonsLearned: {
      whatWorked: "", whatDidNotWork: "", recommendationsForFuture: "", transferableExperience: "",
    },
    knowledgeContribution: {
      socialBenefits: "", environmentalBenefits: "", economicBenefits: "",
      governanceBenefits: "", educationalBenefits: "", additionalObservations: "",
    },
    ...(fixture ? { verification: { isVerificationFixture: true } } : {}),
  });
}

describe("HU-UI-HYGIENE-02A public search child eligibility", () => {
  beforeEach(() => {
    setMediaResourceForceMemoryForTests(true);
    createInitiative({
      initiativeId: INITIATIVE,
      stewardId: PARTICIPANT,
      title: TITLE,
      description: "Improvement of ordinary civic infrastructure",
      status: "proposal",
      lifecyclePhase: "projected",
      visibility: { policy: "public" },
      metadata: {
        category: "Community",
        tags: [],
        region: "",
        language: "en",
        communitySlug: "",
        activityArea: "Community",
      },
      createdAt: NOW,
      updatedAt: NOW,
      revisions: [],
      contributions: [],
      timeline: [],
    });

    setGlobalSearchIndexBuilderForTests(() => buildGlobalSearchIndex({
      listLanguageRegistry: async () => [],
      listTerminologyConcepts: async () => [],
      listPetitions: async () => [],
    }));
  });

  afterEach(() => {
    resetGlobalSearchIndexForTests();
    deleteSessionsByStewardIdForTests(PARTICIPANT);
    deleteProposalsByAuthorIdForTests(PARTICIPANT);
    deleteAnalysesByAuthorIdForTests(PARTICIPANT);
    deleteTrackingsByParticipantIdForTests(PARTICIPANT);
    deleteArchiveRecordsByAuthorIdForTests(PARTICIPANT);
    deleteInitiative(INITIATIVE);
    setMediaResourceForceMemoryForTests(false);
  });

  it("uses search eligibility for integration detail and related records", async () => {
    const closedSession = seedSession("closed");
    const session = seedSession("published");
    const proposal = seedProposal("submitted");
    seedAnalysis();

    for (const [type, id] of [
      ["analysis", ANALYSIS],
      ["decision_session", session],
      ["improvement_proposal", proposal],
    ] as const) {
      assert.equal((await buildIntegrationView(type, id))?.searchMetadata?.entityId, id);
    }

    updateSession(session, { status: "archived" });
    updateProposal(proposal, { status: "archived" });
    updateAnalysis(ANALYSIS, { status: "archived" });

    assert.equal(await buildIntegrationView("analysis", ANALYSIS), null);
    assert.equal(await buildIntegrationView("decision_session", session), null);
    assert.equal(await buildIntegrationView("improvement_proposal", proposal), null);
    assert.equal(
      (await buildIntegrationView("decision_session", closedSession))?.searchMetadata?.entityId,
      closedSession,
    );

    const view = await buildIntegrationView("initiative", INITIATIVE);
    assert.ok(view);
    assert.deepEqual(view.relatedRecords.map((record) => record.entityId), [closedSession]);
    assert.deepEqual(
      view.context.relatedSections.flatMap((section) => section.records.map((record) => record.entityId)),
      [closedSession],
    );
  });

  it("cold indexing matches detail eligibility for all session and legacy proposal statuses", async () => {
    const sessions = SESSION_STATUSES.map((status) => [seedSession(status), status] as const);
    const proposals = PROPOSAL_STATUSES.map((status) => [seedProposal(status), status] as const);
    const orphan = seedSession("published", "hu02a-missing-initiative");
    const publishedSession = `${INITIATIVE}-session-published`;
    updateSession(publishedSession, {
      packageReferences: { revisionIds: [], analysisIds: [], proposalIds: proposals.map(([id]) => id) },
    });
    const index = await getGlobalSearchIndex();

    for (const [id, status] of sessions) {
      const expected = status === "published" || status === "closed";
      assert.equal(index.some((entry) => entry.entityId === id), expected, status);
      assert.equal((await getPublicDecisionSession(id))?.status, expected ? status : undefined);
    }
    assert.equal(index.some((entry) => entry.entityId === orphan), false);
    assert.equal(await getPublicDecisionSession(orphan), null);

    for (const [id, status] of proposals) {
      const expected = status !== "draft" && status !== "archived";
      assert.equal(index.some((entry) => entry.entityId === id), expected, status);
      assert.equal(
        (await getPublicInitiativeImprovementProposal(id))?.status,
        expected ? status : undefined,
      );
    }

    assert.deepEqual(
      (await getPublicDecisionSession(publishedSession))?.decisionPackage.proposals.map(
        (proposal) => proposal.status,
      ),
      ["submitted", "accepted", "partially_accepted", "declined"],
    );

    const flat = await searchPublicCivicRecords({ ...QUERY, entityTypes: ["decision_session"] });
    assert.deepEqual(flat.results.map((result) => result.entityId).sort(), [
      `${INITIATIVE}-session-closed`, publishedSession,
    ]);
  });

  it("drops archived children from flat results, grouped context and facets without rebuilding", async () => {
    const session = seedSession("published");
    const closedSession = seedSession("closed");
    const proposal = seedProposal("submitted");
    seedAnalysis();
    const childIds = [ANALYSIS, proposal, session, closedSession].sort();
    const snapshot = await getGlobalSearchIndex();
    const childQuery: CivicSearchQuery = {
      ...QUERY,
      entityTypes: ["decision_session", "improvement_proposal", "analysis"],
    };
    const before = await searchPublicCivicRecords(childQuery);
    assert.deepEqual(before.results.map((entry) => entry.entityId).sort(), childIds);

    updateSession(session, { status: "archived" });
    updateProposal(proposal, { status: "archived" });
    updateAnalysis(ANALYSIS, { status: "archived" });

    assert.equal(await getPublicDecisionSession(session), null);
    assert.equal(await getPublicInitiativeImprovementProposal(proposal), null);
    assert.equal(await getPublicInitiativeCollaborativeAnalysis(ANALYSIS), null);
    assert.equal(await getGlobalSearchIndex(), snapshot);
    assert.ok(childIds.every((id) => snapshot.some((entry) => entry.entityId === id)));

    const flat = await searchPublicCivicRecords(childQuery);
    assert.deepEqual(flat.results.map((entry) => entry.entityId), [closedSession]);
    assert.equal(flat.total, 1);
    assert.deepEqual(flat.facets.entityTypes, [{ value: "decision_session", count: 1 }]);

    const grouped = await searchPublicCivicRecords({
      ...QUERY, view: "grouped", entityTypes: ["initiative"],
    });
    const group = grouped.displayResults?.find((result) => result.kind === "initiative_group");
    assert.ok(group);
    assert.deepEqual(
      group.stages.flatMap((stage) => stage.records.map((record) => record.entityId)).sort(),
      [INITIATIVE, closedSession].sort(),
    );
    assert.equal(group.totalChildRecordCount, 2);
    assert.deepEqual(grouped.facets.entityTypes, [
      { value: "decision_session", count: 1 }, { value: "initiative", count: 1 },
    ]);
  });

  it("uses the Archive fixture gate without hiding legitimate archived tracking", async () => {
    const archiveId = "hu02a-search-published-archive";
    const fixtureId = "hu02a-search-archive-fixture";
    const trackingId = "hu02a-search-archived-tracking";
    seedArchive(archiveId);
    seedArchive(fixtureId, true);
    createTracking({
      trackingId,
      initiativeId: INITIATIVE,
      commitmentId: "",
      participantId: PARTICIPANT,
      status: "archived",
      currentStage: "Completed",
      summary: `${TITLE} tracking`,
      createdAt: NOW,
      updatedAt: NOW,
    });

    const index = await getGlobalSearchIndex();
    assert.ok(index.some((entry) => entry.entityId === archiveId));
    assert.ok(!index.some((entry) => entry.entityId === fixtureId));

    updateArchiveRecord(archiveId, { verification: { isVerificationFixture: true } });
    assert.equal(await getGlobalSearchIndex(), index);
    const result = await searchPublicCivicRecords({
      ...QUERY, entityTypes: ["civic_archive", "implementation_tracking"],
    });
    assert.deepEqual(result.results.map((entry) => [entry.entityId, entry.status]), [
      [trackingId, "archived"],
    ]);
  });
});
