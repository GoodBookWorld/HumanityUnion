import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { MongoMemoryReplSet } from "mongodb-memory-server-core";

import type { DomainEvent } from "../../../src/infrastructure/events/event-envelope.js";
import { lockExplicitIsolatedMongoTestConfig } from "../../../src/infrastructure/mongodb/explicit-isolated-mongo-test.js";
import { MONGO_COLLECTIONS as C } from "../../../src/infrastructure/mongodb/mongo-collections.js";
import { connectMongoClient, disconnectMongoClient } from "../../../src/infrastructure/mongodb/mongo-connection.js";
import { getMongoDatabase } from "../../../src/infrastructure/mongodb/mongo-database.js";
import { buildBlogPostTranslatableSource } from "../../../src/modules/language/content-translation-blog-source.js";
import { handleContentTranslationWarmRequestedEvent } from "../../../src/modules/language/content-translation-warm-consumer.js";
import {
  approveGroupedLocalizationRecoveryPlan,
  buildGroupedLocalizationRecoveryPlan,
  createGroupedRecoveryExecutionRuntime,
  executeGroupedRecoveryPlan,
  haltInterruptedGroupedRecoveryPlans,
  readGroupedLocalizationRecoveryPlan,
  setGroupedRecoveryBeforeDispatchHookForTests,
  setGroupedRecoveryDispatchPumpForTests,
  setGroupedRecoveryTimingForTests,
  stopGroupedLocalizationRecoveryPlan,
} from "../../../src/modules/language/grouped-localization-recovery.service.js";
import {
  groupedRecoveryFences,
  groupedRecoveryPlans,
  readGroupedRecoveryFence,
  readGroupedRecoveryPlan,
  releaseGroupedRecoveryExecution,
  updateOwnedGroupedRecoveryPlan,
} from "../../../src/modules/language/grouped-localization-recovery-store.js";
import { toLanguageRegistryMongoDocument } from "../../../src/modules/language/language-registry/language-registry.mongo-document.js";
import { setLanguageRegistryAdminAssertOverrideForTests } from "../../../src/modules/language/language-registry/language-registry.service.js";
import { claimNextPlpAutoBuildWork, finishScopedPlpAutoBuildWork } from "../../../src/modules/language/published-localized-presentation/universal/plp-auto-build-work.repository.js";
import { setPublishedLocalizationPersistenceModeForTests } from "../../../src/modules/language/published-localized-presentation/persistence/repository.js";
import { processScopedPlpAutoBuildWork } from "../../../src/modules/language/scoped-localization-recovery-plp.js";
import { ensureTerminologyGlossarySeeded } from "../../../src/modules/language/terminology-glossary/terminology-glossary.repository.js";
import {
  WEB_UI_GEMINI_PRICING_BASELINE,
  WEB_UI_PREPARATION_GEMINI_MODEL as MODEL,
} from "../../../src/modules/web-ui-message-packs/web-ui-gemini-pricing.js";
import { statusFixture } from "./activation-status-test-fixtures.js";

test("grouped CT/PLP recovery enforces multi-instance durable ownership, safe startup fencing, and stale-executor rejection", async (t) => {
  const server = await MongoMemoryReplSet.create({
    replSet: { count: 1, storageEngine: "wiredTiger" },
    instanceOpts: [{ ip: "127.0.0.1" }],
  });

  let pumping = true;
  let settleDelayMs = 0;

  t.after(async () => {
    setLanguageRegistryAdminAssertOverrideForTests(null);
    setGroupedRecoveryDispatchPumpForTests(null);
    setGroupedRecoveryBeforeDispatchHookForTests(null);
    setGroupedRecoveryTimingForTests(null);
    delete process.env.HU_PLP_THIN_GEMINI_MIN_SPACING_MS;
    pumping = false;
    try { await disconnectMongoClient(); } finally { await server.stop(); }
  });

  process.env.NODE_TEST_ENV = "true";
  process.env.HU_WEB_UI_CATALOG_WRITE_MODE = "guarded";
  process.env.HU_SCOPED_LOCALIZATION_RECOVERY = "enabled";
  process.env.CONTENT_TRANSLATION_FROZEN = "false";
  process.env.TRANSLATION_PROVIDER = "gemini";
  process.env.TRANSLATION_GEMINI_MODEL = MODEL;
  process.env.GEMINI_API_KEY = "local-mock";
  process.env.HU_PLP_AUTO_BUILD_PROCESSOR = "1";
  process.env.HU_PLP_THIN_GEMINI_MIN_SPACING_MS = "0";
  delete process.env.HU_PLP_AUTO_BUILD_LOCALES;

  lockExplicitIsolatedMongoTestConfig({
    database: `hu_test_grouped_ownership_${randomUUID().slice(0, 8)}`,
    uri: server.getUri(),
  });
  await connectMongoClient();
  setPublishedLocalizationPersistenceModeForTests("mongo");
  setLanguageRegistryAdminAssertOverrideForTests(async (userId) => ({
    userId,
    participantId: `${userId}-participant`,
  }));

  const db = getMongoDatabase();
  const outbox = db.collection<{ envelope: string; eventId: string }>(C.outbox);
  const blogs = db.collection(C.blogPosts);
  const pricing = db.collection<{ _id: string; revision: string; policy: typeof WEB_UI_GEMINI_PRICING_BASELINE }>(
    C.webUiGeminiPricingPolicy,
  );
  const de = statusFixture("de").record;
  await db.collection(C.languageRegistry).insertOne(toLanguageRegistryMongoDocument(de));
  await ensureTerminologyGlossarySeeded();
  await outbox.createIndex({ eventId: 1 }, { unique: true });
  await db.collection(C.plpAutoBuildWork).createIndex({ workKey: 1 }, { unique: true });

  const today = new Date().toISOString().slice(0, 10);
  const future = new Date(Date.now() + 7 * 86400_000).toISOString().slice(0, 10);
  const verified = { ...WEB_UI_GEMINI_PRICING_BASELINE, verifiedOn: today, verifyBy: future };
  await pricing.insertOne({ _id: MODEL, revision: randomUUID(), policy: verified });

  // Pre-seed all PLP snapshots for `de` by running one quick warm-up, OR keep only CT gaps cleanly
  // after finishing the initial plan. Let's seed 2 blog posts first.
  async function blog(sourceId: string) {
    const row = {
      postId: sourceId,
      title: `Town garden ${sourceId}`,
      status: "published",
      excerpt: "Residents met to discuss plans for a shared public garden.",
      content: "<p>Community members planned a public garden using local volunteering and a shared budget.</p>",
      updatedAt: "2026-01-01T00:00:00.000Z",
      publishedAt: "2026-01-01T00:00:00.000Z",
      originalLanguage: "en",
      authorParticipantId: "local-fixture",
      publishedVersion: 1,
    };
    await blogs.insertOne(row);
    return buildBlogPostTranslatableSource(row).sourceVersion;
  }

  let fetches = 0;
  const dispatchedBodies = new Set<string>();
  let duplicateDispatches = 0;
  t.mock.method(globalThis, "fetch", async (url: string, init?: RequestInit) => {
    fetches += 1;
    assert.equal(url, `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`);
    if (settleDelayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, settleDelayMs));
    }
    const rawBody = String(init?.body ?? "");
    const body = JSON.parse(rawBody);
    const payload = JSON.parse(body.contents[0].parts[0].text);
    const text = "Die Gemeinschaft plant einen öffentlichen Garten mit Freiwilligen und einem gemeinsamen Budget.";
    const translateValue = (value: unknown, field?: string): unknown => {
      if (typeof value === "string") {
        const trimmed = value.trim();
        if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
          try {
            return JSON.stringify(translateValue(JSON.parse(trimmed)));
          } catch { /* fall through */ }
        }
        return field === "content" ? `<p>${text}</p>` : text;
      }
      if (Array.isArray(value)) return value.map((item) => translateValue(item));
      if (value && typeof value === "object") {
        return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([k, v]) =>
          [k, k === "id" ? v : translateValue(v, k)]));
      }
      return value;
    };
    const translated = Array.isArray(payload.translations)
      ? { translations: payload.translations.map(({ key }: { key: string }) => ({ key, value: text })) }
      : Object.fromEntries(Object.entries(payload).map(([field, value]) => [field, translateValue(value, field)]));
    return Response.json({
      candidates: [{ finishReason: "STOP", content: { parts: [{ text: JSON.stringify(translated) }] } }],
      usageMetadata: { promptTokenCount: 120, candidatesTokenCount: 30, thoughtsTokenCount: 2 },
    });
  });

  const handled = new Set<string>();
  setGroupedRecoveryDispatchPumpForTests(async () => {
    if (!pumping) return;
    const rows = await outbox.find({ eventId: { $regex: "^scoped-ct-warm:" } }).toArray();
    for (const row of rows) {
      if (handled.has(row.eventId)) continue;
      handled.add(row.eventId);
      if (dispatchedBodies.has(row.eventId)) duplicateDispatches += 1;
      dispatchedBodies.add(row.eventId);
      await handleContentTranslationWarmRequestedEvent(JSON.parse(row.envelope) as DomainEvent<Record<string, unknown>>);
    }
    for (let i = 0; i < 4; i += 1) {
      const work = await claimNextPlpAutoBuildWork({ workerId: "ownership-plp-test", leaseMs: 30_000 });
      if (!work) break;
      const result = await processScopedPlpAutoBuildWork(work);
      await finishScopedPlpAutoBuildWork(work.workKey, result.status, result.errorMessage);
    }
  });

  async function waitForPlan(planId: string, states: readonly string[], timeoutMs = 45_000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const current = await readGroupedLocalizationRecoveryPlan({ actorUserId: "admin", planId });
      if (states.includes(current.state)) return current;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    return readGroupedLocalizationRecoveryPlan({ actorUserId: "admin", planId });
  }

  const apiA = createGroupedRecoveryExecutionRuntime("api-instance-a");
  const apiB = createGroupedRecoveryExecutionRuntime("api-instance-b");

  // Warm up PLP + initial CT so subsequent multi-instance scenarios run fast over crisp CT items.
  setGroupedRecoveryTimingForTests({ waitMs: 15_000, pollMs: 20, leaseMs: 2_000, heartbeatMs: 100 });
  await blog("owner-warmup-1");
  const warmupPlan = await buildGroupedLocalizationRecoveryPlan({ actorUserId: "admin", languageIds: [de.languageId] });
  await approveGroupedLocalizationRecoveryPlan({ actorUserId: "admin", planId: warmupPlan.id, runtime: apiA });
  const warmupDone = await waitForPlan(warmupPlan.id, ["completed", "stopped"]);
  assert.equal(warmupDone.state, "completed");

  // ---------------------------------------------------------------------------
  // 1 & 2. Rolling deployment + startup with another instance's valid lease +
  //        heartbeat renewal during long-running recovery
  // ---------------------------------------------------------------------------
  setGroupedRecoveryTimingForTests({ waitMs: 15_000, pollMs: 20, leaseMs: 450, heartbeatMs: 90 });
  await blog("owner-rolling-1");
  await blog("owner-rolling-2");
  const rollingPlan = await buildGroupedLocalizationRecoveryPlan({ actorUserId: "admin", languageIds: [de.languageId] });
  assert.equal(rollingPlan.items.length, 2);

  pumping = false;
  await approveGroupedLocalizationRecoveryPlan({ actorUserId: "admin", planId: rollingPlan.id, runtime: apiA });
  await new Promise((resolve) => setTimeout(resolve, 80));

  const fenceBeforeHeartbeat = await readGroupedRecoveryFence();
  assert.ok(fenceBeforeHeartbeat);
  assert.equal(fenceBeforeHeartbeat.planId, rollingPlan.id);
  assert.equal(fenceBeforeHeartbeat.ownerInstanceId, "api-instance-a");
  assert.ok(fenceBeforeHeartbeat.ownerToken);
  assert.ok((fenceBeforeHeartbeat.fencingGeneration ?? 0) >= 2);
  const initialLeaseExpiry = fenceBeforeHeartbeat.leaseExpiresAt!;

  // Wait longer than initial leaseMs (450ms) to prove periodic heartbeat keeps renewing the lease.
  await new Promise((resolve) => setTimeout(resolve, 600));
  const fenceAfterHeartbeat = await readGroupedRecoveryFence();
  assert.ok(fenceAfterHeartbeat);
  assert.equal(fenceAfterHeartbeat.planId, rollingPlan.id);
  assert.equal(fenceAfterHeartbeat.ownerInstanceId, "api-instance-a");
  assert.ok(Date.parse(fenceAfterHeartbeat.leaseExpiresAt!) > Date.parse(initialLeaseExpiry));

  // Simulate API instance B starting up during rolling deployment while apiA holds a valid lease.
  const rollingBootHalt = await haltInterruptedGroupedRecoveryPlans();
  assert.equal(rollingBootHalt.halted, 0);
  assert.equal(rollingBootHalt.skippedActive, 1);

  // Fence and plan must remain untouched and owned by apiA.
  const fenceAfterBootB = await readGroupedRecoveryFence();
  assert.equal(fenceAfterBootB?.planId, rollingPlan.id);
  assert.equal(fenceAfterBootB?.ownerToken, fenceBeforeHeartbeat.ownerToken);

  // Overlapping plan approval on apiB must be refused while apiA holds a valid lease.
  const overlappingOffer = await buildGroupedLocalizationRecoveryPlan({ actorUserId: "admin", languageIds: [de.languageId] });
  await assert.rejects(
    approveGroupedLocalizationRecoveryPlan({ actorUserId: "admin", planId: overlappingOffer.id, runtime: apiB }),
    /already executing/,
  );

  // Let apiA finish cleanly.
  pumping = true;
  const rollingDone = await waitForPlan(rollingPlan.id, ["completed", "stopped"]);
  assert.equal(rollingDone.state, "completed");
  assert.equal(rollingDone.consumedRequests, 2);
  assert.equal(rollingDone.items.every((item) => item.state === "succeeded"), true);
  assert.equal(duplicateDispatches, 0);

  // ---------------------------------------------------------------------------
  // 3. Concurrent approval replay across two API instances
  // ---------------------------------------------------------------------------
  setGroupedRecoveryTimingForTests({ waitMs: 15_000, pollMs: 20, leaseMs: 2_000, heartbeatMs: 150 });
  await blog("owner-replay-1");
  await blog("owner-replay-2");
  const replayPlan = await buildGroupedLocalizationRecoveryPlan({ actorUserId: "admin", languageIds: [de.languageId] });
  assert.equal(replayPlan.items.length, 2);

  const fetchesBeforeReplay = fetches;
  pumping = false;
  const [resA, resB] = await Promise.all([
    approveGroupedLocalizationRecoveryPlan({ actorUserId: "admin", planId: replayPlan.id, runtime: apiA }),
    approveGroupedLocalizationRecoveryPlan({ actorUserId: "admin", planId: replayPlan.id, runtime: apiB }),
  ]);
  assert.equal(resA.id, replayPlan.id);
  assert.equal(resB.id, replayPlan.id);

  // Replay approval again on both instances while running: must return persisted state without kicking another loop.
  const secondReplayB = await approveGroupedLocalizationRecoveryPlan({
    actorUserId: "admin", planId: replayPlan.id, runtime: apiB,
  });
  assert.equal(secondReplayB.id, replayPlan.id);
  assert.equal(apiA.running.has(replayPlan.id) && apiB.running.has(replayPlan.id), false);

  pumping = true;
  const replayDone = await waitForPlan(replayPlan.id, ["completed", "stopped"]);
  assert.equal(replayDone.state, "completed");
  assert.equal(replayDone.consumedRequests, 2);
  assert.equal(fetches - fetchesBeforeReplay, 2);
  assert.equal(duplicateDispatches, 0);

  // ---------------------------------------------------------------------------
  // 4. Expired/abandoned ownership: no automatic resumption, dispatched run
  //    accounting preserved, stale executor persistence rejected, safe fence release
  // ---------------------------------------------------------------------------
  await blog("owner-abandoned-1");
  await blog("owner-abandoned-2");
  await blog("owner-abandoned-3");
  const abandonedPlan = await buildGroupedLocalizationRecoveryPlan({ actorUserId: "admin", languageIds: [de.languageId] });
  assert.equal(abandonedPlan.items.length, 3);

  // Approve on apiA, allow item 1 to succeed, pause before item 2 finishes, then simulate apiA crash + lease expiry.
  let pauseAfterFirst = true;
  const beforeDispatchHooked = new Promise<void>((resolve) => {
    let seen = 0;
    setGroupedRecoveryBeforeDispatchHookForTests(async () => {
      seen += 1;
      if (seen === 2 && pauseAfterFirst) {
        pauseAfterFirst = false;
        // Simulate lease expiration while apiA is stalled between qualification and dispatch!
        const past = new Date(Date.now() - 10_000).toISOString();
        await groupedRecoveryFences().updateOne(
          { _id: "grouped-recovery-execution" },
          { $set: { leaseExpiresAt: past } },
        );
        await groupedRecoveryPlans().updateOne(
          { _id: abandonedPlan.id },
          { $set: { leaseExpiresAt: past } },
        );
        resolve();
      }
    });
  });

  await approveGroupedLocalizationRecoveryPlan({ actorUserId: "admin", planId: abandonedPlan.id, runtime: apiA });
  await beforeDispatchHooked;
  // Wait briefly for apiA's pre-dispatch check to observe ownership loss and exit without dispatching item 2.
  await new Promise((resolve) => setTimeout(resolve, 120));
  setGroupedRecoveryBeforeDispatchHookForTests(null);

  const stalePlanDoc = await readGroupedRecoveryPlan(abandonedPlan.id);
  assert.ok(stalePlanDoc);
  const staleOwnership = {
    planId: stalePlanDoc.id,
    ownerInstanceId: stalePlanDoc.ownerInstanceId!,
    ownerToken: stalePlanDoc.ownerToken!,
    fencingGeneration: stalePlanDoc.fencingGeneration!,
    leaseExpiresAt: stalePlanDoc.leaseExpiresAt!,
    heartbeatAt: stalePlanDoc.heartbeatAt!,
  };

  // Exactly 1 item was dispatched and succeeded before lease loss; item 2 and 3 must NOT have been dispatched!
  assert.equal(stalePlanDoc.items.filter((item) => item.state === "succeeded").length, 1);
  assert.equal(stalePlanDoc.items.filter((item) => item.state === "pending").length, 2);
  const dispatchedItem = stalePlanDoc.items.find((item) => item.state === "succeeded")!;
  assert.ok(dispatchedItem.runId);
  assert.equal(dispatchedItem.requests, 1);

  // Replaying approval on the expired plan must NOT resume paid work.
  const fetchesBeforeExpiredReplay = fetches;
  const expiredReplay = await approveGroupedLocalizationRecoveryPlan({
    actorUserId: "admin", planId: abandonedPlan.id, runtime: apiB,
  });
  assert.equal(expiredReplay.id, abandonedPlan.id);
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(fetches, fetchesBeforeExpiredReplay);

  // Startup halt on apiB safely halts the expired plan, preserves item 1 accounting, stops items 2 & 3, and clears fence.
  const haltExpired = await haltInterruptedGroupedRecoveryPlans();
  assert.equal(haltExpired.halted, 1);
  assert.equal(haltExpired.skippedActive, 0);

  const haltedPlan = await readGroupedLocalizationRecoveryPlan({ actorUserId: "admin", planId: abandonedPlan.id });
  assert.equal(haltedPlan.state, "stopped");
  assert.equal(haltedPlan.consumedRequests, 1);
  assert.equal(haltedPlan.items.filter((item) => item.state === "succeeded").length, 1);
  assert.equal(haltedPlan.items.filter((item) => item.state === "stopped").length, 2);
  assert.equal(haltedPlan.items.find((item) => item.key === dispatchedItem.key)?.runId, dispatchedItem.runId);
  assert.equal(fetches, fetchesBeforeExpiredReplay);

  // New administrator-approved plan on apiB acquires fence with strictly higher fencingGeneration.
  const recoveryPlanB = await buildGroupedLocalizationRecoveryPlan({ actorUserId: "admin", languageIds: [de.languageId] });
  assert.equal(recoveryPlanB.items.length, 2);
  pumping = false;
  await approveGroupedLocalizationRecoveryPlan({ actorUserId: "admin", planId: recoveryPlanB.id, runtime: apiB });
  const fenceB = await readGroupedRecoveryFence();
  assert.ok(fenceB);
  assert.equal(fenceB.planId, recoveryPlanB.id);
  assert.equal(fenceB.ownerInstanceId, "api-instance-b");
  assert.ok((fenceB.fencingGeneration ?? 0) > staleOwnership.fencingGeneration);

  // Stale executor apiA tries to:
  // (a) restore haltedPlan from stopped -> running and stopped items -> pending
  const staleWrite = await updateOwnedGroupedRecoveryPlan({
    ownership: staleOwnership,
    expectedStates: ["approved", "running"],
    leaseMs: 2_000,
    now: Date.now(),
    set: {
      state: "running",
      items: haltedPlan.items.map((item) => item.state === "stopped" ? { ...item, state: "pending" as const } : item),
      consumedRequests: 1,
      observedUsdMicros: haltedPlan.observedUsdMicros,
    },
  });
  assert.equal(staleWrite, null);

  // (b) re-enter executeGroupedRecoveryPlan with stale ownership
  const fetchesBeforeStaleExec = fetches;
  await executeGroupedRecoveryPlan(abandonedPlan.id, staleOwnership, apiA);
  assert.equal(fetches, fetchesBeforeStaleExec);

  // (c) release apiB's active fence using apiA's stale ownership
  const staleRelease = await releaseGroupedRecoveryExecution(staleOwnership);
  assert.equal(staleRelease, false);
  const fenceBAfterStaleRelease = await readGroupedRecoveryFence();
  assert.equal(fenceBAfterStaleRelease?.planId, recoveryPlanB.id);
  assert.equal(fenceBAfterStaleRelease?.ownerToken, fenceB.ownerToken);

  // haltedPlan remains stopped with stopped items intact.
  const haltedStillIntact = await readGroupedLocalizationRecoveryPlan({ actorUserId: "admin", planId: abandonedPlan.id });
  assert.equal(haltedStillIntact.state, "stopped");
  assert.equal(haltedStillIntact.items.filter((item) => item.state === "stopped").length, 2);

  // ---------------------------------------------------------------------------
  // 5. Concurrent stop-remaining-work across instances (stop while item 1 is dispatched)
  // ---------------------------------------------------------------------------
  const waitDispatched = Date.now() + 5_000;
  while (Date.now() < waitDispatched) {
    const cur = await readGroupedLocalizationRecoveryPlan({ actorUserId: "admin", planId: recoveryPlanB.id });
    if (cur.items.some((item) => item.state === "running" && item.runId)) break;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  await stopGroupedLocalizationRecoveryPlan({ actorUserId: "admin", planId: recoveryPlanB.id });
  pumping = true;
  const stoppedB = await waitForPlan(recoveryPlanB.id, ["stopped", "completed"]);
  assert.equal(stoppedB.state, "stopped");
  assert.equal(stoppedB.items.filter((item) => item.state === "succeeded").length, 1);
  assert.equal(stoppedB.items.filter((item) => item.state === "stopped").length, 1);
  assert.equal(stoppedB.consumedRequests, 1);
  assert.ok(stoppedB.consumedRequests <= stoppedB.maxRequests);

  // Fence was safely released by apiB upon stopping.
  const fenceAfterStopB = await readGroupedRecoveryFence();
  assert.equal(fenceAfterStopB?.planId, null);
  assert.equal(duplicateDispatches, 0);
});
