import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import express from "express";
import { MongoMemoryServer } from "mongodb-memory-server-core";
import type { CivicArchiveLifecycleRecord, Initiative, PublicCivicArchiveRecord } from "@hu/types";

process.env.NODE_TEST_ENV = "true";
process.env.INITIATIVE_PERSISTENCE = "memory";
process.env.INITIATIVE_PUBLIC_IMPACT_PERSISTENCE = "memory";
process.env.PUBLIC_CIVIC_ARCHIVE_PERSISTENCE = "memory";
process.env.INITIATIVE_BOOTSTRAP_SEED = "false";

const { lockExplicitIsolatedMongoTestConfig } = await import(
  "../../../src/infrastructure/mongodb/explicit-isolated-mongo-test.js"
);
const { disconnectMongoClient } = await import(
  "../../../src/infrastructure/mongodb/mongo-connection.js"
);
const { setFindAuthUserByIdForTests } = await import("../../../src/modules/auth/auth-user.repository.js");
const { createAccessToken } = await import("../../../src/modules/auth/auth-tokens.js");
const { buildIntegrationView } = await import(
  "../../../src/modules/capability02-integration/capability02-integration.service.js"
);
const { createInitiative } = await import("../../../src/modules/initiatives/initiative.store.js");
const { createImpact } = await import(
  "../../../src/modules/initiative-public-impact/initiative-public-impact.store.js"
);
const {
  adminCivicArchiveRouter,
  publicCivicArchivePublicRouter,
  publicCivicArchiveByInitiativeRouter,
  publicCivicArchiveByImpactRouter,
} = await import("../../../src/modules/public-civic-archive/index.js");
const { createArchiveRecord, listPublishedArchiveRecords } = await import(
  "../../../src/modules/public-civic-archive/public-civic-archive.store.js"
);
const { getMyPublicCivicArchiveRecord, listMyPublicCivicArchiveRecords } = await import(
  "../../../src/modules/public-civic-archive/public-civic-archive.service.js"
);
const { listCivicArchiveLifecycleRecords, listVerificationCivicArchiveLifecycleRecords } = await import(
  "../../../src/modules/public-civic-archive/public-civic-archive-lifecycle.projection.js"
);

const timestamp = "2026-01-01T00:00:00.000Z";
const rootId = (name: string) => `initiative-archive-visibility-${name}`;
const runId = "archive-visibility-run";

function seedRoot(name: string, overrides: Partial<Initiative> = {}) {
  createInitiative({
    initiativeId: rootId(name), title: `Initiative ${name}`, description: "Initiative description",
    stewardId: "test-steward", status: "completed", lifecyclePhase: "projected",
    visibility: { policy: "public" }, createdAt: timestamp, updatedAt: timestamp,
    metadata: {
      category: "Environment", tags: [], region: "BC", language: "en",
      activityArea: "Environment", communitySlug: "test-community",
    },
    revisions: [], contributions: [], timeline: [],
    ...overrides,
  });
}

function seedArchive(
  name: string,
  initiativeName = name,
  overrides: Partial<PublicCivicArchiveRecord> = {},
) {
  const initiativeId = rootId(initiativeName);
  const impactId = overrides.impactId ?? `impact-archive-visibility-${name}`;
  createImpact({
    impactId, initiativeId, participantId: "test-author", trackingId: "test-tracking",
    title: `Impact ${name}`, summary: "Impact summary", observedImpact: "Observed impact",
    affectedCommunity: "Test community", evidenceSummary: "Public evidence", status: "verified",
    createdAt: timestamp, updatedAt: timestamp,
  });
  return createArchiveRecord({
    archiveRecordId: `archive-visibility-${name}`, initiativeId, impactId,
    authorId: "test-author", stewardId: "test-steward",
    references: {
      initiativeId, initiativeVersion: 1, impactId, decisionId: "test-decision",
      commitmentId: "test-commitment", trackingId: "test-tracking",
    },
    title: name, summary: "Archive summary", country: "CA", region: "BC",
    community: "Test community", activityArea: "Environment", participationScope: "community",
    implementationPeriod: "2025",
    lessonsLearned: {
      whatWorked: "", whatDidNotWork: "", recommendationsForFuture: "", transferableExperience: "",
    },
    knowledgeContribution: {
      socialBenefits: "", environmentalBenefits: "", economicBenefits: "",
      governanceBenefits: "", educationalBenefits: "", additionalObservations: "",
    },
    status: "published", archivedVersion: 1, archivedAt: timestamp,
    createdAt: timestamp, updatedAt: timestamp,
    ...overrides,
  });
}

describe("Civic Archive public and administrative visibility", () => {
  const app = express();
  let mongo: MongoMemoryServer | undefined;
  let server: ReturnType<typeof app.listen>;
  let origin: string;

  const publicIndex = "/api/v1/public/civic-archive";
  const admin = "/api/v1/admin/civic-archive/verification-fixtures";
  const formerOverride = `?includeVerificationFixtures=true&verificationRunId=${runId}`;
  const initiativePath = (row: PublicCivicArchiveRecord) =>
    `/api/v1/public/initiatives/${row.initiativeId}/civic-archive`;
  const impactPath = (row: PublicCivicArchiveRecord) =>
    `/api/v1/public/public-impact/${row.impactId}/civic-archive`;

  let genuine: PublicCivicArchiveRecord;
  let marked: PublicCivicArchiveRecord;
  let legacyTitle: PublicCivicArchiveRecord;
  let legacyTask: PublicCivicArchiveRecord;
  let fixtures: PublicCivicArchiveRecord[];
  let ineligible: PublicCivicArchiveRecord[];
  let archived: PublicCivicArchiveRecord;
  let published: PublicCivicArchiveRecord;

  function get(path: string, user?: "admin" | "member", claimedRole = user) {
    const token = user && createAccessToken({
      sub: `user-${user}`, memberId: `participant-${user}`, role: claimedRole!,
      displayName: "Test reader", email: `${user}@example.test`,
    });
    return fetch(`${origin}${path}`, token ? { headers: { Authorization: `Bearer ${token}` } } : {});
  }

  before(async () => {
    mongo = await MongoMemoryServer.create({ instance: { ip: "127.0.0.1" } });
    lockExplicitIsolatedMongoTestConfig({
      uri: mongo.getUri(),
      database: `hu_test_archive_${randomUUID().replaceAll("-", "").slice(0, 12)}`,
    });
    setFindAuthUserByIdForTests(async (userId) => ({
      userId, memberId: userId.replace("user-", "participant-"),
      role: userId === "user-admin" ? "admin" : "member", status: "active",
      email: `${userId}@example.test`, displayName: "Test reader", passwordHash: "",
      emailVerificationStatus: "verified", createdAt: timestamp, updatedAt: timestamp,
    }));

    seedRoot("mixed");
    genuine = seedArchive("genuine", "mixed", {
      title: "Community water-testing fixture workshop and archive results fixture record discussion",
    });
    marked = seedArchive("marked", "mixed", {
      title: "Community history", archivedVersion: 4, verification: {
        isVerificationFixture: true, verificationRunId: runId,
      },
    });
    const markedSameImpact = seedArchive("marked-same-impact", "mixed", {
      impactId: genuine.impactId, archivedVersion: 5, verification: { isVerificationFixture: true },
    });
    seedRoot("legacy-title");
    legacyTitle = seedArchive("legacy-title", "legacy-title", {
      title: "TASK-107B Archive Runtime Search Fixture Record 01",
    });
    seedRoot("legacy-task");
    legacyTask = seedArchive("legacy-task", "legacy-task", {
      verification: { verificationTask: "TASK-107C" },
    });
    fixtures = [marked, markedSameImpact, legacyTitle, legacyTask];

    seedRoot("hidden", { visibility: { policy: "steward_only" } });
    seedRoot("blocked", { administrativelyBlocked: true });
    seedRoot("draft", { lifecyclePhase: "draft" });
    ineligible = ["hidden", "blocked", "draft", "missing"].map((name) => seedArchive(name));

    seedRoot("archived", { lifecyclePhase: "archived", status: "archived" });
    archived = seedArchive("archived");
    seedRoot("published", { lifecyclePhase: "published" });
    published = seedArchive("published");

    app.use(publicIndex, publicCivicArchivePublicRouter);
    app.use("/api/v1/public/initiatives", publicCivicArchiveByInitiativeRouter);
    app.use("/api/v1/public/public-impact", publicCivicArchiveByImpactRouter);
    app.use("/api/v1/admin/civic-archive", adminCivicArchiveRouter);
    server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    setFindAuthUserByIdForTests(null);
    if (server) await new Promise<void>((resolve, reject) =>
      server.close((error) => error ? reject(error) : resolve()));
    await disconnectMongoClient();
    await mongo?.stop();
  });

  it("ignores former fixture request parameters for all callers and excludes fixtures from metrics", async () => {
    for (const user of [undefined, "member", "admin"] as const) {
      const response = await get(`${publicIndex}${formerOverride}`, user);
      assert.equal(response.status, 200);
      const { data, meta } = await response.json() as {
        data: CivicArchiveLifecycleRecord[];
        meta: { total: number; metrics: { archiveRecordCount: number } };
      };
      assert.deepEqual(new Set(data.map((row) => row.archiveRecordId)), new Set([
        genuine.archiveRecordId, archived.archiveRecordId, published.archiveRecordId,
      ]));
      assert.equal(meta.total, 3);
      assert.equal(meta.metrics.archiveRecordCount, 3);
    }

    const scoped = await listCivicArchiveLifecycleRecords({ search: "water-testing fixture" });
    assert.deepEqual(scoped.map((row) => row.archiveRecordId), [genuine.archiveRecordId]);
    assert.deepEqual(
      (await listVerificationCivicArchiveLifecycleRecords(runId)).map((row) => row.archiveRecordId),
      [marked.archiveRecordId],
    );
  });

  it("hides direct fixture IDs and roots that are not public across public projections", async () => {
    for (const record of [...fixtures, ...ineligible]) {
      assert.equal((await get(`${publicIndex}/${record.archiveRecordId}${formerOverride}`)).status, 404);
      assert.equal(await buildIntegrationView("civic_archive", record.archiveRecordId), null);
    }
    for (const record of [legacyTitle, legacyTask, ...ineligible]) {
      assert.equal((await get(`${publicIndex}/${record.initiativeId}`)).status, 404);
      assert.equal((await get(impactPath(record))).status, 404);
    }
    for (const record of ineligible) {
      assert.equal((await get(initiativePath(record))).status, 404);
    }
    const mixedRootImpact = await get(`${impactPath(marked)}${formerOverride}`, "member");
    assert.equal(mixedRootImpact.status, 200);
    const { data, meta } = await mixedRootImpact.json() as {
      data: CivicArchiveLifecycleRecord;
      meta: { projection: null };
    };
    assert.equal(data.archiveRecordId, genuine.archiveRecordId);
    assert.equal(meta.projection, null);
    const related = await buildIntegrationView("initiative", genuine.initiativeId);
    assert.deepEqual(
      related?.relatedRecords.filter((row) => row.entityType === "civic_archive").map((row) => row.entityId),
      [genuine.archiveRecordId],
    );
  });

  it("keeps the legitimate public versions available by initiative and impact", async () => {
    for (const record of [genuine, published, archived]) {
      const initiativeResponse = await get(`${initiativePath(record)}${formerOverride}`);
      assert.equal(initiativeResponse.status, 200);
      const initiative = await initiativeResponse.json() as {
        data: PublicCivicArchiveRecord[];
        meta: { latestArchiveRecordId: string; lifecycle: CivicArchiveLifecycleRecord };
      };
      assert.deepEqual(initiative.data.map((row) => row.archiveRecordId), [record.archiveRecordId]);
      assert.equal(initiative.meta.latestArchiveRecordId, record.archiveRecordId);
      assert.equal(initiative.meta.lifecycle.archiveRecordId, record.archiveRecordId);

      const impactResponse = await get(`${impactPath(record)}${formerOverride}`);
      assert.equal(impactResponse.status, 200);
      const impact = await impactResponse.json() as {
        meta: { projection: { archiveRecordId: string } };
      };
      assert.equal(impact.meta.projection.archiveRecordId, record.archiveRecordId);
    }
    assert.equal(listPublishedArchiveRecords().length, 3);
  });

  it("excludes fixtures from the participant author and steward views", () => {
    const author = { participantId: genuine.authorId };
    const steward = { participantId: genuine.stewardId };
    assert.ok(listMyPublicCivicArchiveRecords(author).some((row) =>
      row.archiveRecordId === genuine.archiveRecordId));
    for (const fixture of fixtures) {
      assert.ok(!listMyPublicCivicArchiveRecords(author).some((row) =>
        row.archiveRecordId === fixture.archiveRecordId));
      for (const identity of [author, steward]) {
        assert.throws(() => getMyPublicCivicArchiveRecord(identity, fixture.archiveRecordId), /not found/);
      }
    }
    assert.deepEqual(getMyPublicCivicArchiveRecord(steward, genuine.archiveRecordId), genuine);
  });

  it("permits fixture inspection only through a currently authorized admin", async () => {
    const target = `${admin}/${marked.archiveRecordId}`;
    assert.equal((await get(target)).status, 401);
    assert.equal((await get(target, "member", "admin")).status, 403);
    const response = await get(target, "admin");
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.deepEqual((await response.json() as { data: PublicCivicArchiveRecord }).data, marked);
    assert.equal((await get(`${admin}/${genuine.archiveRecordId}`, "admin")).status, 404);
  });
});
