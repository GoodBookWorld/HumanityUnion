import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, describe, it } from "node:test";

import { MongoMemoryReplSet } from "mongodb-memory-server-core";

process.env.NODE_ENV = "test";
process.env.NODE_TEST_ENV = "true";
process.env.INITIATIVE_PERSISTENCE = "memory";
process.env.INITIATIVE_SUPPORT_PERSISTENCE = "mongodb";

import {
  assertExplicitIsolatedMongoTestTarget,
  lockExplicitIsolatedMongoTestConfig,
} from "../../../src/infrastructure/mongodb/explicit-isolated-mongo-test.js";
import { MONGO_COLLECTIONS } from "../../../src/infrastructure/mongodb/mongo-collections.js";
import {
  connectMongoClient,
  disconnectMongoClient,
} from "../../../src/infrastructure/mongodb/mongo-connection.js";
import { getMongoCollection, getMongoDatabase } from "../../../src/infrastructure/mongodb/mongo-database.js";
import { ensureMongoIndexes } from "../../../src/infrastructure/mongodb/mongo-indexes.js";
import { replaceInitiativesPreservingFirstPublishedAt } from "../../../src/modules/initiatives/persistence/replace-initiatives-preserving-first-published-at.js";
import {
  aggregateSupportSignalCountsMongo,
  deleteRegisteredSupportRecordMongo,
  upsertRegisteredSupportRecordMongo,
  upsertVisitorSupportRecordMongo,
} from "../../../src/modules/initiative-support/initiative-support.mongo.repository.js";
import {
  getInitiativeSupportStatistics,
  getInitiativeSupportTotalsBatch,
} from "../../../src/modules/initiative-support/initiative-support.service.js";

const RUN = randomBytes(4).toString("hex");
const DATABASE = `hu_test_init_card_${RUN}`;
const ORIGINAL = "2024-01-01T00:00:00.000Z";
const OTHER = "2025-06-01T00:00:00.000Z";
const THIRD = "2026-01-01T00:00:00.000Z";

let replSet: MongoMemoryReplSet | null = null;
let connected = false;

describe("HU-INIT-CARD-01 Mongo publication and support", () => {
  before(async () => {
    replSet = await MongoMemoryReplSet.create({
      replSet: { count: 1, storageEngine: "wiredTiger" },
    });
    const uri = replSet.getUri(DATABASE);
    assert.match(new URL(uri.replace(/^mongodb:/, "http:")).hostname, /^(127\.0\.0\.1|localhost)$/);
    assertExplicitIsolatedMongoTestTarget({ uri, database: DATABASE });
    lockExplicitIsolatedMongoTestConfig({ uri, database: DATABASE });
    await connectMongoClient();
    connected = true;
    assert.equal(getMongoDatabase().databaseName, DATABASE);
    await ensureMongoIndexes();
  });

  after(async () => {
    try {
      if (connected && getMongoDatabase().databaseName === DATABASE) {
        await getMongoDatabase().dropDatabase();
      }
    } finally {
      if (connected) {
        await disconnectMongoClient();
      }
      await replSet?.stop({ doCleanup: true });
    }
  });

  it("keeps the first committed publication timestamp across stale and concurrent replacements", async () => {
    const initiativeId = `init-${RUN}-preserve`;
    await replaceInitiativesPreservingFirstPublishedAt({
      [initiativeId]: initiative(initiativeId, { lifecyclePhase: "published" }),
    });
    let stored = await readInitiative(initiativeId);
    assert.equal(stored?.firstPublishedAt, undefined);
    assert.equal(stored?.lifecyclePhase, "published");

    await replaceInitiativesPreservingFirstPublishedAt({
      [initiativeId]: initiative(initiativeId, {
        lifecyclePhase: "projected",
        firstPublishedAt: ORIGINAL,
        title: "Projected",
      }),
    });
    stored = await readInitiative(initiativeId);
    assert.equal(stored?.firstPublishedAt, ORIGINAL);

    await Promise.all([
      replaceInitiativesPreservingFirstPublishedAt({
        [initiativeId]: initiative(initiativeId, { firstPublishedAt: OTHER, title: "Race A" }),
      }),
      replaceInitiativesPreservingFirstPublishedAt({
        [initiativeId]: initiative(initiativeId, { firstPublishedAt: THIRD, title: "Race B" }),
      }),
    ]);
    stored = await readInitiative(initiativeId);
    assert.equal(stored?.firstPublishedAt, ORIGINAL);

    await replaceInitiativesPreservingFirstPublishedAt({
      [initiativeId]: initiative(initiativeId, { title: "Stale snapshot", lifecyclePhase: "projected" }),
    });
    stored = await readInitiative(initiativeId);
    assert.equal(stored?.title, "Stale snapshot");
    assert.equal(stored?.firstPublishedAt, ORIGINAL);

    await replaceInitiativesPreservingFirstPublishedAt({
      [initiativeId]: initiative(initiativeId, {
        title: "Earlier lifecycle",
        lifecyclePhase: "published",
      }),
    });
    stored = await readInitiative(initiativeId);
    assert.equal(stored?.title, "Earlier lifecycle");
    assert.equal(stored?.lifecyclePhase, "projected");
    assert.equal(stored?.firstPublishedAt, ORIGINAL);

    await replaceInitiativesPreservingFirstPublishedAt({
      [initiativeId]: initiative(initiativeId, {
        title: "Archived later",
        lifecyclePhase: "archived",
      }),
    });
    stored = await readInitiative(initiativeId);
    assert.equal(stored?.lifecyclePhase, "archived");
    assert.equal(stored?.firstPublishedAt, ORIGINAL);

    await replaceInitiativesPreservingFirstPublishedAt({
      [initiativeId]: initiative(initiativeId, {
        title: "Cannot unarchive",
        lifecyclePhase: "projected",
      }),
    });
    stored = await readInitiative(initiativeId);
    assert.equal(stored?.lifecyclePhase, "archived");
    assert.equal(stored?.firstPublishedAt, ORIGINAL);

    const raceId = `init-${RUN}-first-race`;
    await Promise.all([
      replaceInitiativesPreservingFirstPublishedAt({
        [raceId]: initiative(raceId, { firstPublishedAt: OTHER, title: "First A" }),
      }),
      replaceInitiativesPreservingFirstPublishedAt({
        [raceId]: initiative(raceId, { firstPublishedAt: THIRD, title: "First B" }),
      }),
    ]);
    const raced = await readInitiative(raceId);
    assert.ok(raced?.firstPublishedAt === OTHER || raced?.firstPublishedAt === THIRD);
    await replaceInitiativesPreservingFirstPublishedAt({
      [raceId]: initiative(raceId, { firstPublishedAt: ORIGINAL, title: "Later writer" }),
    });
    const afterRace = await readInitiative(raceId);
    assert.equal(afterRace?.title, "Later writer");
    assert.equal(afterRace?.firstPublishedAt, raced?.firstPublishedAt);
  });

  it("leaves the previous document unchanged when projected persistence fails", async () => {
    const initiativeId = `init-${RUN}-failed`;
    await replaceInitiativesPreservingFirstPublishedAt({
      [initiativeId]: initiative(initiativeId, { lifecyclePhase: "published" }),
    });

    const projected = initiative(initiativeId, {
      lifecyclePhase: "projected",
      firstPublishedAt: ORIGINAL,
    });
    const metadata: Record<string, unknown> = { ...(projected.metadata as Record<string, unknown>) };
    metadata.self = metadata;
    await assert.rejects(() =>
      replaceInitiativesPreservingFirstPublishedAt({
        [initiativeId]: { ...projected, metadata },
      }),
    );

    const stored = await readInitiative(initiativeId);
    assert.equal(stored?.lifecyclePhase, "published");
    assert.equal(stored?.firstPublishedAt, undefined);
  });

  it("counts likes and dislikes in two aggregations and matches statistics", async () => {
    const first = `init-${RUN}-support-a`;
    const second = `init-${RUN}-support-b`;
    const third = `init-${RUN}-support-c`;
    await upsertRegisteredSupportRecordMongo({
      initiativeId: first,
      actorUserId: "actor-1",
      signal: "like",
      actorCohortSnapshot: "members",
    });
    await upsertVisitorSupportRecordMongo({
      initiativeId: first,
      visitorKey: "visitor-1",
      signal: "like",
    });
    await upsertRegisteredSupportRecordMongo({
      initiativeId: first,
      actorUserId: "actor-2",
      signal: "dislike",
      actorCohortSnapshot: "participants",
    });
    await upsertVisitorSupportRecordMongo({
      initiativeId: second,
      visitorKey: "visitor-2",
      signal: "dislike",
    });

    const stats = await getInitiativeSupportStatistics({ initiativeId: first });
    const batch = await getInitiativeSupportTotalsBatch([first, first, second, third]);
    assert.equal(batch.available, true);
    assert.equal(batch.totals.get(first)?.likes, stats.likes.total);
    assert.equal(batch.totals.get(first)?.dislikes, stats.dislikes.total);
    assert.deepEqual(batch.totals.get(first), { likes: 2, dislikes: 1 });
    assert.deepEqual(batch.totals.get(second), { likes: 0, dislikes: 1 });
    assert.deepEqual(batch.totals.get(third), { likes: 0, dislikes: 0 });
    assert.equal(JSON.stringify([...batch.totals.entries()]).includes("actor-1"), false);
    assert.equal(JSON.stringify([...batch.totals.entries()]).includes("visitor-1"), false);

    await upsertRegisteredSupportRecordMongo({
      initiativeId: first,
      actorUserId: "actor-1",
      signal: "dislike",
      actorCohortSnapshot: "members",
    });
    await deleteRegisteredSupportRecordMongo(second, "missing");
    const changed = await aggregateSupportSignalCountsMongo([first]);
    assert.deepEqual(changed.get(first), { likes: 1, dislikes: 2 });

    const calls: string[] = [];
    const collection = getMongoCollection(MONGO_COLLECTIONS.initiativeSupportRegisteredSignals);
    const prototype = Object.getPrototypeOf(collection) as {
      aggregate: (pipeline: unknown, options?: unknown) => unknown;
    };
    const original = prototype.aggregate;
    prototype.aggregate = function aggregate(this: { collectionName: string }, pipeline, options) {
      calls.push(this.collectionName);
      return original.call(this, pipeline, options);
    };
    try {
      calls.length = 0;
      await aggregateSupportSignalCountsMongo([]);
      assert.deepEqual(calls, []);

      await aggregateSupportSignalCountsMongo([first, second, third, `${RUN}-d`, `${RUN}-e`]);
      assert.deepEqual(calls, [
        MONGO_COLLECTIONS.initiativeSupportRegisteredSignals,
        MONGO_COLLECTIONS.initiativeSupportVisitorSignals,
      ]);
    } finally {
      prototype.aggregate = original;
    }

    const explained = await getMongoCollection(MONGO_COLLECTIONS.initiativeSupportRegisteredSignals)
      .aggregate([{ $match: { initiativeId: { $in: [first] }, signal: { $in: ["like", "dislike"] } } }])
      .explain("queryPlanner");
    assert.match(JSON.stringify(explained), /initiativeId/);
  });
});

async function readInitiative(initiativeId: string): Promise<Record<string, unknown> | null> {
  return getMongoCollection(MONGO_COLLECTIONS.initiatives).findOne({
    _id: initiativeId,
  }) as Promise<Record<string, unknown> | null>;
}

function initiative(
  initiativeId: string,
  overrides: Record<string, unknown>,
): Record<string, unknown> {
  return {
    initiativeId,
    stewardId: "steward",
    createdAt: "2020-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    title: "Initiative",
    description: "Description",
    status: "proposal",
    lifecyclePhase: "projected",
    visibility: { policy: "public" },
    metadata: {
      category: "",
      tags: [],
      region: "",
      language: "en",
      communitySlug: "",
      activityArea: "Environment and Climate",
    },
    revisions: [],
    contributions: [],
    timeline: [],
    ...overrides,
  };
}
