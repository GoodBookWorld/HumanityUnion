import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { MongoMemoryServer } from "mongodb-memory-server-core";

import { lockExplicitIsolatedMongoTestConfig } from "../../../src/infrastructure/mongodb/explicit-isolated-mongo-test.js";
import { MONGO_COLLECTIONS } from "../../../src/infrastructure/mongodb/mongo-collections.js";
import { getLockedMongoConfigForTests } from "../../../src/infrastructure/mongodb/mongo-config.js";
import {
  connectMongoClient,
  disconnectMongoClient,
} from "../../../src/infrastructure/mongodb/mongo-connection.js";
import { getMongoCollection } from "../../../src/infrastructure/mongodb/mongo-database.js";
import { WebUiMessagePackRevisionConflictError } from "../../../src/modules/web-ui-message-packs/web-ui-message-pack.errors.js";
import {
  compareAndSetWebUiMessagePack,
  getWebUiMessagePackByLocale,
  resetWebUiMessagePackStoreForTests,
  setWebUiMessagePackForceMemoryForTests,
  writePublishedWebUiSourceFingerprints,
} from "../../../src/modules/web-ui-message-packs/web-ui-message-pack.repository.js";

const MESSAGES = { common: { save: "Konservi" } };
const UPDATED_AT = "2026-12-22T00:00:00.000Z";

for (const adapter of ["memory", "MongoDB"] as const) {
  describe(`WEB_UI competing writers (${adapter})`, {
    skip: adapter === "MongoDB" && getLockedMongoConfigForTests() !== null,
  }, () => {
    let server: MongoMemoryServer | undefined;

    before(async () => {
      resetWebUiMessagePackStoreForTests();
      setWebUiMessagePackForceMemoryForTests(adapter === "memory");
      if (adapter === "MongoDB") {
        process.env.NODE_TEST_ENV = "true";
        const database = `hu_test_web_ui_writer_${randomBytes(4).toString("hex")}`;
        server = await MongoMemoryServer.create({ instance: { ip: "127.0.0.1" } });
        lockExplicitIsolatedMongoTestConfig({ uri: server.getUri(), database });
        await connectMongoClient();
        await getMongoCollection(MONGO_COLLECTIONS.webUiMessagePacks).createIndex(
          { localeKey: 1 },
          { unique: true },
        );
      }
    });

    after(async () => {
      setWebUiMessagePackForceMemoryForTests(false);
      resetWebUiMessagePackStoreForTests();
      if (server) {
        try {
          await disconnectMongoClient();
        } finally {
          await server.stop();
        }
      }
    });

    it("keeps a winning stamp at the same revision and matches maps independent of key order", async () => {
      const locale = "zz-WriterStamp";
      const created = await compareAndSetWebUiMessagePack({
        locale,
        messages: MESSAGES,
        expectedRevision: null,
      });
      if (adapter === "MongoDB") {
        // Legacy records may omit the field rather than explicitly storing null.
        await getMongoCollection(MONGO_COLLECTIONS.webUiMessagePacks).updateOne(
          { locale },
          { $unset: { sourceFingerprintsByPath: "" } },
        );
      }
      const stamped = await writePublishedWebUiSourceFingerprints({
        locale,
        expected: created,
        sourceFingerprintsByPath: { "common.save": "current", "common.cancel": "also-current" },
        updatedAt: UPDATED_AT,
      });
      assert.equal(stamped?.revision, created.revision);
      for (const stale of [
        null,
        { "common.save": "current" },
        { "common.save": "outdated", "common.cancel": "also-current" },
      ] as const) {
        await assert.rejects(
          compareAndSetWebUiMessagePack({
            locale,
            messages: MESSAGES,
            expectedRevision: created.revision,
            expectedSourceFingerprintsByPath: stale,
            sourceFingerprintsByPath: {},
          }),
          WebUiMessagePackRevisionConflictError,
        );
      }
      assert.equal(
        await writePublishedWebUiSourceFingerprints({
          locale,
          expected: created,
          sourceFingerprintsByPath: {},
          updatedAt: UPDATED_AT,
        }),
        null,
      );
      assert.deepEqual(await getWebUiMessagePackByLocale(locale), stamped);

      const updated = await compareAndSetWebUiMessagePack({
        locale,
        messages: MESSAGES,
        expectedRevision: created.revision,
        expectedSourceFingerprintsByPath: {
          "common.cancel": "also-current",
          "common.save": "current",
        },
        sourceFingerprintsByPath: {},
      });
      assert.equal(updated.revision, created.revision + 1);
      assert.deepEqual(updated.sourceFingerprintsByPath, {});
    });

    it("does not retarget a stale stamp even when the newer pack has the same fingerprint state", async () => {
      const locale = "zz-WriterReplace";
      const created = await compareAndSetWebUiMessagePack({
        locale,
        messages: MESSAGES,
        expectedRevision: null,
      });
      const winner = await compareAndSetWebUiMessagePack({
        locale,
        messages: { common: { save: "Conservar" } },
        expectedRevision: created.revision,
        expectedSourceFingerprintsByPath: null,
      });
      assert.equal(
        await writePublishedWebUiSourceFingerprints({
          locale,
          expected: created,
          sourceFingerprintsByPath: { "common.save": "stale" },
          updatedAt: UPDATED_AT,
        }),
        null,
      );
      assert.deepEqual(await getWebUiMessagePackByLocale(locale), winner);
    });

    it("allows only one insert when two writers observed no pack", async () => {
      const locale = "zz-WriterInsert";
      const input = {
        locale,
        messages: MESSAGES,
        expectedRevision: null,
        expectedSourceFingerprintsByPath: null,
      };
      const results = await Promise.allSettled([
        compareAndSetWebUiMessagePack({ ...input, sourceNote: "writer 1" }),
        compareAndSetWebUiMessagePack({ ...input, sourceNote: "writer 2" }),
      ]);
      const winner = results.find((result) => result.status === "fulfilled");
      const loser = results.find((result) => result.status === "rejected");
      assert.ok(winner);
      assert.ok(loser?.reason instanceof WebUiMessagePackRevisionConflictError);
      assert.equal(winner.value.revision, 1);
      assert.deepEqual(await getWebUiMessagePackByLocale(locale), winner.value);
    });

    it("records review execution atomically and preserves the marker through a later edit", async () => {
      const locale = "zz-ReviewMarker";
      const created = await compareAndSetWebUiMessagePack({
        locale, messages: MESSAGES, expectedRevision: null,
      });
      const reviewKey = "a".repeat(64);
      const reviewed = {
        locale,
        messages: { common: { save: "Conservar" } },
        expectedRevision: created.revision,
        allowedChangedPaths: ["common.save"],
        recordTranslationReviewKeys: [reviewKey],
      };
      const applied = await compareAndSetWebUiMessagePack(reviewed);
      assert.deepEqual(applied.appliedTranslationReviewKeys, [reviewKey]);
      const manual = await compareAndSetWebUiMessagePack({
        locale, messages: MESSAGES, expectedRevision: applied.revision,
      });
      await assert.rejects(
        compareAndSetWebUiMessagePack({ ...reviewed, expectedRevision: manual.revision }),
        WebUiMessagePackRevisionConflictError,
      );
      assert.deepEqual(await getWebUiMessagePackByLocale(locale), manual);
      assert.deepEqual(manual.appliedTranslationReviewKeys, [reviewKey]);
    });
  });
}
