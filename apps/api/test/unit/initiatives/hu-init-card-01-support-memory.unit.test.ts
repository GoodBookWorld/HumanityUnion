import assert from "node:assert/strict";
import { describe, it } from "node:test";

process.env.NODE_ENV = "test";
process.env.NODE_TEST_ENV = "true";
process.env.INITIATIVE_SUPPORT_PERSISTENCE = "memory";

const {
  countSupportSignalsForInitiatives,
  deleteRegisteredSupportRecord,
  deleteVisitorSupportRecord,
  resetInitiativeSupportMemoryStore,
  upsertRegisteredSupportRecord,
  upsertVisitorSupportRecord,
} = await import("../../../src/modules/initiative-support/initiative-support.memory.store.js");
const { getInitiativeSupportStatistics, getInitiativeSupportTotalsBatch } = await import(
  "../../../src/modules/initiative-support/initiative-support.service.js"
);

describe("HU-INIT-CARD-01 in-memory support totals", () => {
  it("matches statistics, distinguishes zero, and ignores duplicate ids", async () => {
    resetInitiativeSupportMemoryStore();
    const initiativeId = "support-memory-1";
    upsertRegisteredSupportRecord({
      initiativeId,
      userId: "user-a",
      signal: "like",
      audienceKind: "participants",
    });
    upsertVisitorSupportRecord({
      initiativeId,
      visitorKey: "visitor-a",
      signal: "dislike",
    });

    const stats = await getInitiativeSupportStatistics({ initiativeId });
    const batch = await getInitiativeSupportTotalsBatch([initiativeId, initiativeId, ""]);
    assert.equal(batch.available, true);
    assert.equal(batch.totals.get(initiativeId)?.likes, stats.likes.total);
    assert.equal(batch.totals.get(initiativeId)?.dislikes, stats.dislikes.total);

    upsertRegisteredSupportRecord({
      initiativeId,
      userId: "user-a",
      signal: "dislike",
      audienceKind: "participants",
    });
    deleteVisitorSupportRecord(initiativeId, "visitor-a");
    const changed = countSupportSignalsForInitiatives([initiativeId]);
    assert.deepEqual(changed.get(initiativeId), { likes: 0, dislikes: 1 });

    deleteRegisteredSupportRecord(initiativeId, "user-a");
    const empty = await getInitiativeSupportTotalsBatch([initiativeId, "support-memory-2"]);
    assert.deepEqual(empty.totals.get(initiativeId), { likes: 0, dislikes: 0 });
    assert.deepEqual(empty.totals.get("support-memory-2"), { likes: 0, dislikes: 0 });
    assert.equal(empty.totals.size, 2);

    const none = await getInitiativeSupportTotalsBatch([]);
    assert.equal(none.available, true);
    assert.equal(none.totals.size, 0);
    resetInitiativeSupportMemoryStore();
  });
});
