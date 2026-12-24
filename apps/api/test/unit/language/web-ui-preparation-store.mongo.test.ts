import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";

import { MongoMemoryServer } from "mongodb-memory-server-core";

import { lockExplicitIsolatedMongoTestConfig } from "../../../src/infrastructure/mongodb/explicit-isolated-mongo-test.js";
import { MONGO_COLLECTIONS } from "../../../src/infrastructure/mongodb/mongo-collections.js";
import { getLockedMongoConfigForTests } from "../../../src/infrastructure/mongodb/mongo-config.js";
import { connectMongoClient, disconnectMongoClient } from "../../../src/infrastructure/mongodb/mongo-connection.js";
import { getMongoCollection } from "../../../src/infrastructure/mongodb/mongo-database.js";
import type { WebUiPreparationLedger } from "../../../src/modules/web-ui-message-packs/web-ui-preparation-contract.js";
import {
  compareAndSetWebUiPreparationLedger,
  readWebUiPreparationLedger,
} from "../../../src/modules/web-ui-message-packs/web-ui-preparation-store.js";

const EMPTY: Omit<WebUiPreparationLedger, "revision"> = {
  active: null,
  history: [],
  outputs: [],
};

test("the Mongo ledger admits one count reservation and preserves count evidence on generation reservation", {
  skip: getLockedMongoConfigForTests() !== null,
}, async () => {
  await assert.rejects(readWebUiPreparationLedger(), /not connected/);
  await assert.rejects(compareAndSetWebUiPreparationLedger(null, EMPTY), /not connected/);
  const server = await MongoMemoryServer.create({ instance: { ip: "127.0.0.1" } });
  try {
    process.env.NODE_TEST_ENV = "true";
    lockExplicitIsolatedMongoTestConfig({
      uri: server.getUri(),
      database: `hu_test_web_ui_prep_${randomBytes(4).toString("hex")}`,
    });
    await connectMongoClient();
    const collection = getMongoCollection(MONGO_COLLECTIONS.webUiPreparationLedger);
    assert.equal(await readWebUiPreparationLedger(), null);
    assert.equal(await collection.countDocuments(), 0);
    assert.deepEqual((await Promise.all([
      compareAndSetWebUiPreparationLedger(null, EMPTY),
      compareAndSetWebUiPreparationLedger(null, EMPTY),
    ])).sort(), [false, true]);
    assert.deepEqual(await readWebUiPreparationLedger(), { revision: 1, ...EMPTY });

    const candidates = ["Salva", "Salvare"].map((target, i): Omit<WebUiPreparationLedger, "revision"> => ({
      ...EMPTY,
      active: {
        id: `test-run-${i}`, approvedBy: "test-admin", approvedAt: 1, expiresAt: 100, leaseUntil: 20,
        catalogIdentity: "test-catalog", model: "test-model", priceBasis: "test-price",
        inputTokenLimit: 100, outputTokenLimit: 100, thinkingTokenLimit: 0, validationVersion: 1,
        costMode: "estimated-allowance",
        maxAttempts: 1, maxCountRequests: 1, maxCostMicros: 10, estimatedCostMicros: null, batches: [],
        attempts: [{
          items: ["key"], reservedAt: 2, reservedMicros: 10,
          requestDigest: `request-${i}`, status: "counting", count: null, usage: null,
        }],
        status: "running",
      },
      outputs: [{
        key: "key", locale: "it", path: "common.save", source: "Save", target,
        model: "test-model", glossaryVersion: "1", validationVersion: 1, runId: `test-run-${i}`,
      }],
    }));
    const winners = await Promise.all(
      candidates.map((next) => compareAndSetWebUiPreparationLedger(1, next)),
    );
    assert.deepEqual([...winners].sort(), [false, true]);
    assert.equal(await compareAndSetWebUiPreparationLedger(1, EMPTY), false);
    assert.equal(await collection.countDocuments(), 1);
    const winner = candidates[winners.indexOf(true)]!;
    const reserved: Omit<WebUiPreparationLedger, "revision"> = {
      ...winner,
      active: {
        ...winner.active!,
        attempts: [{
          ...winner.active!.attempts[0]!,
          status: "reserved",
          count: { countedTokens: 85, uncountedTokenUpperBound: null },
        }],
      },
    };
    assert.equal(await compareAndSetWebUiPreparationLedger(2, reserved), true);
    assert.equal(await compareAndSetWebUiPreparationLedger(2, winner), false);
    await disconnectMongoClient();
    await assert.rejects(readWebUiPreparationLedger(), /not connected/);
    await connectMongoClient();
    assert.deepEqual(await readWebUiPreparationLedger(), {
      revision: 3,
      ...reserved,
    });

    await assert.rejects(compareAndSetWebUiPreparationLedger(Number.MAX_SAFE_INTEGER, EMPTY), RangeError);
    await getMongoCollection(MONGO_COLLECTIONS.webUiPreparationLedger).updateOne({}, {
      $set: { revision: 0 },
    });
    await assert.rejects(readWebUiPreparationLedger(), /Malformed WEB_UI preparation ledger/);
  } finally {
    try {
      await disconnectMongoClient();
    } finally {
      await server.stop();
    }
  }
});
