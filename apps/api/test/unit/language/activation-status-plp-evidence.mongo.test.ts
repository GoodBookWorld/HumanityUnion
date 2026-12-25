import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";

import { MEDIA_PLP_ENTITY_TYPE } from "@hu/types";
import { MongoMemoryReplSet } from "mongodb-memory-server-core";

import { lockExplicitIsolatedMongoTestConfig } from "../../../src/infrastructure/mongodb/explicit-isolated-mongo-test.js";
import { MONGO_COLLECTIONS } from "../../../src/infrastructure/mongodb/mongo-collections.js";
import {
  connectMongoClient,
  disconnectMongoClient,
} from "../../../src/infrastructure/mongodb/mongo-connection.js";
import { getMongoDatabase } from "../../../src/infrastructure/mongodb/mongo-database.js";
import { runMongoTransaction } from "../../../src/infrastructure/mongodb/mongo-transaction.js";
import { readActivationPlpEvidence } from "../../../src/modules/language/language-localization-activation/activation-status-plp-evidence.js";
import { setPublishedLocalizationPersistenceModeForTests } from "../../../src/modules/language/published-localized-presentation/persistence/repository.js";

test("reads exact-locale required work directly from Mongo without changing persisted state", async () => {
  const server = await MongoMemoryReplSet.create({
    replSet: { count: 1, storageEngine: "wiredTiger" },
    instanceOpts: [{ ip: "127.0.0.1" }],
  });
  const originalFetch = globalThis.fetch;
  try {
    process.env.NODE_TEST_ENV = "true";
    lockExplicitIsolatedMongoTestConfig({
      uri: server.getUri(),
      database: `hu_test_activation_plp_${randomBytes(4).toString("hex")}`,
    });
    await connectMongoClient();
    setPublishedLocalizationPersistenceModeForTests("mongo");
    const db = getMongoDatabase();
    const work = db.collection(MONGO_COLLECTIONS.plpAutoBuildWork);
    const locale = "uk-ua";
    const required = {
      entityType: MEDIA_PLP_ENTITY_TYPE.CIVIC_MEDIA_TRUSTED,
      entityId: "suspilne",
    };
    await work.insertMany([
      ...Array.from({ length: 60 }, (_, i) => ({
        workKey: `a-failed-${i}`,
        locale,
        ...required,
        status: "failed",
      })),
      { workKey: "wrong-locale", locale: "uk", ...required, status: "running" },
      {
        workKey: "source-original",
        locale,
        entityType: "public_news",
        entityId: "suspilne",
        status: "running",
      },
      {
        workKey: "wrong-identity",
        locale,
        ...required,
        entityId: "not-in-inventory",
        status: "running",
      },
    ]);

    let outbound = 0;
    globalThis.fetch = async () => {
      outbound++;
      throw new Error("Activation evidence must not make HTTP requests.");
    };
    assert.equal((await readActivationPlpEvidence("uk-UA")).state, "gap");

    const insertedId = await runMongoTransaction(async (session) => {
      await work.findOne({ workKey: "wrong-locale" }, { session });
      const { insertedId } = await work.insertOne({
        workKey: "zz-required-running", locale, ...required, status: "running",
      });
      assert.equal((await readActivationPlpEvidence("uk-UA", session)).state, "gap",
        "all PLP reads, including queue activity, use the same snapshot");
      return insertedId;
    }, { readConcern: { level: "snapshot" }, writeConcern: { w: "majority" } });
    const snapshot = () => work.find().sort({ _id: 1 }).toArray();
    const before = await snapshot();
    assert.equal((await readActivationPlpEvidence("uk-UA")).state, "active");
    assert.deepEqual(await snapshot(), before);
    await work.updateOne({ _id: insertedId }, { $set: { status: "completed" } });
    assert.equal((await readActivationPlpEvidence("uk-UA")).state, "gap");
    assert.deepEqual(
      (await db.listCollections({}, { nameOnly: true }).toArray()).map(({ name }) => name),
      [MONGO_COLLECTIONS.plpAutoBuildWork],
    );

    await db
      .collection(MONGO_COLLECTIONS.mediaResources)
      .insertOne({ resourceType: "TRUSTED_MEDIA", active: true });
    assert.equal((await readActivationPlpEvidence("uk-UA")).state, "insufficient");
    assert.equal(outbound, 0);
  } finally {
    globalThis.fetch = originalFetch;
    await disconnectMongoClient();
    await server.stop();
  }
});
