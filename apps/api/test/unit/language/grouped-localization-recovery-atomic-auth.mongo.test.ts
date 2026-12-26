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
  haltInterruptedGroupedRecoveryPlans,
  readGroupedLocalizationRecoveryPlan,
  setGroupedRecoveryDispatchPumpForTests,
  setGroupedRecoveryTimingForTests,
  stopGroupedLocalizationRecoveryPlan,
} from "../../../src/modules/language/grouped-localization-recovery.service.js";
import {
  GroupedRecoveryAuthorizationStoppedError,
  GroupedRecoveryOwnershipLostError,
  groupedRecoveryFences,
  groupedRecoveryPlans,
  readGroupedRecoveryFence,
  readGroupedRecoveryPlan,
} from "../../../src/modules/language/grouped-localization-recovery-store.js";
import { toLanguageRegistryMongoDocument } from "../../../src/modules/language/language-registry/language-registry.mongo-document.js";
import { setLanguageRegistryAdminAssertOverrideForTests } from "../../../src/modules/language/language-registry/language-registry.service.js";
import { claimNextPlpAutoBuildWork, finishScopedPlpAutoBuildWork } from "../../../src/modules/language/published-localized-presentation/universal/plp-auto-build-work.repository.js";
import { setPublishedLocalizationPersistenceModeForTests } from "../../../src/modules/language/published-localized-presentation/persistence/repository.js";
import { processScopedPlpAutoBuildWork } from "../../../src/modules/language/scoped-localization-recovery-plp.js";
import {
  approveScopedLocalizationRecovery,
  previewScopedLocalizationRecovery,
  setBeforeScopedApprovalTxHookForTests,
  setInsideScopedApprovalTxHookForTests,
} from "../../../src/modules/language/scoped-localization-recovery.service.js";
import { recoveryRuns } from "../../../src/modules/language/scoped-localization-recovery-store.js";
import { ensureTerminologyGlossarySeeded } from "../../../src/modules/language/terminology-glossary/terminology-glossary.repository.js";
import {
  WEB_UI_GEMINI_PRICING_BASELINE,
  WEB_UI_PREPARATION_GEMINI_MODEL as MODEL,
} from "../../../src/modules/web-ui-message-packs/web-ui-gemini-pricing.js";
import { statusFixture } from "./activation-status-test-fixtures.js";

test("grouped CT/PLP atomic authorization enforces fence, stop, rollback, conflict retry, and dispatched accounting", async (t) => {
  const server = await MongoMemoryReplSet.create({
    replSet: { count: 1, storageEngine: "wiredTiger" },
    instanceOpts: [{ ip: "127.0.0.1" }],
  });

  let pumping = true;

  t.after(async () => {
    setLanguageRegistryAdminAssertOverrideForTests(null);
    setGroupedRecoveryDispatchPumpForTests(null);
    setGroupedRecoveryTimingForTests(null);
    setBeforeScopedApprovalTxHookForTests(null);
    setInsideScopedApprovalTxHookForTests(null);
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
    database: `hu_test_grouped_atomic_auth_${randomUUID().slice(0, 8)}`,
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
  const plpWork = db.collection(C.plpAutoBuildWork);
  const blogs = db.collection(C.blogPosts);
  const pricing = db.collection<{ _id: string; revision: string; policy: typeof WEB_UI_GEMINI_PRICING_BASELINE }>(
    C.webUiGeminiPricingPolicy,
  );
  const de = statusFixture("de").record;
  await db.collection(C.languageRegistry).insertOne(toLanguageRegistryMongoDocument(de));
  await ensureTerminologyGlossarySeeded();
  await outbox.createIndex({ eventId: 1 }, { unique: true });
  await plpWork.createIndex({ workKey: 1 }, { unique: true });

  const today = new Date().toISOString().slice(0, 10);
  const future = new Date(Date.now() + 7 * 86400_000).toISOString().slice(0, 10);
  const verified = { ...WEB_UI_GEMINI_PRICING_BASELINE, verifiedOn: today, verifyBy: future };
  await pricing.insertOne({ _id: MODEL, revision: randomUUID(), policy: verified });

  async function blog(sourceId: string) {
    const row = {
      postId: sourceId,
      title: `Atomic garden ${sourceId}`,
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
  t.mock.method(globalThis, "fetch", async (url: string, init?: RequestInit) => {
    fetches += 1;
    assert.equal(url, `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`);
    const body = JSON.parse(String(init?.body ?? "{}"));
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
  const pumpOnce = async () => {
    if (!pumping) return;
    const rows = await outbox.find({ eventId: { $regex: "^scoped-ct-warm:" } }).toArray();
    for (const row of rows) {
      if (handled.has(row.eventId)) continue;
      handled.add(row.eventId);
      await handleContentTranslationWarmRequestedEvent(JSON.parse(row.envelope) as DomainEvent<Record<string, unknown>>);
    }
    for (let i = 0; i < 4; i += 1) {
      const work = await claimNextPlpAutoBuildWork({ workerId: "atomic-plp-test", leaseMs: 30_000 });
      if (!work) break;
      const result = await processScopedPlpAutoBuildWork(work);
      await finishScopedPlpAutoBuildWork(work.workKey, result.status, result.errorMessage);
    }
  };
  setGroupedRecoveryDispatchPumpForTests(pumpOnce);

  async function waitForPlan(planId: string, states: readonly string[], timeoutMs = 45_000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const current = await readGroupedLocalizationRecoveryPlan({ actorUserId: "admin", planId });
      if (states.includes(current.state)) return current;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    return readGroupedLocalizationRecoveryPlan({ actorUserId: "admin", planId });
  }

  const countLedger = async () => ({
    runs: await recoveryRuns().countDocuments({ documentType: "run" }),
    ctOutbox: await outbox.countDocuments({ eventId: { $regex: "^scoped-ct-warm:" } }),
    plpQueue: await plpWork.countDocuments({}),
    fetches,
  });

  const apiA = createGroupedRecoveryExecutionRuntime("atomic-api-a");
  const apiB = createGroupedRecoveryExecutionRuntime("atomic-api-b");
  setGroupedRecoveryTimingForTests({ waitMs: 15_000, pollMs: 20, leaseMs: 3_000, heartbeatMs: 200 });

  // ---------------------------------------------------------------------------
  // 1. Successful atomic CT + PLP authorization & execution (warms all PLP + 1 CT)
  // ---------------------------------------------------------------------------
  await blog("atomic-ct-plp-1");
  const mixedPlan = await buildGroupedLocalizationRecoveryPlan({ actorUserId: "admin", languageIds: [de.languageId] });
  assert.ok(mixedPlan.ctCount >= 1);
  assert.ok(mixedPlan.plpCount >= 1);
  await approveGroupedLocalizationRecoveryPlan({ actorUserId: "admin", planId: mixedPlan.id, runtime: apiA });
  const mixedDone = await waitForPlan(mixedPlan.id, ["completed", "stopped"]);
  assert.equal(mixedDone.state, "completed");
  assert.ok(mixedDone.items.filter((item) => item.identity.owner === "ct").every((item) => item.state === "succeeded" && item.runId));
  assert.ok(mixedDone.items.filter((item) => item.identity.owner === "plp").every((item) => item.state === "succeeded" && item.runId));

  // ---------------------------------------------------------------------------
  // 2. Ownership loss AFTER preliminary lease check and BEFORE atomic authorization
  // ---------------------------------------------------------------------------
  await blog("atomic-loss-1");
  const lossPlan = await buildGroupedLocalizationRecoveryPlan({ actorUserId: "admin", languageIds: [de.languageId] });
  assert.equal(lossPlan.items.length, 1);

  const beforeLoss = await countLedger();
  let lossHookFired = false;
  setBeforeScopedApprovalTxHookForTests(async () => {
    lossHookFired = true;
    // Simulate lease expiring after grouped pre-dispatch check passed, right before atomic tx starts!
    const past = new Date(Date.now() - 10_000).toISOString();
    await groupedRecoveryFences().updateOne(
      { _id: "grouped-recovery-execution" },
      { $set: { leaseExpiresAt: past } },
    );
    await groupedRecoveryPlans().updateOne(
      { _id: lossPlan.id },
      { $set: { leaseExpiresAt: past } },
    );
  });

  await approveGroupedLocalizationRecoveryPlan({ actorUserId: "admin", planId: lossPlan.id, runtime: apiA });
  await new Promise((resolve) => setTimeout(resolve, 150));
  setBeforeScopedApprovalTxHookForTests(null);
  assert.equal(lossHookFired, true);

  const afterLoss = await countLedger();
  assert.deepEqual(afterLoss, beforeLoss);
  const lossDoc = await readGroupedRecoveryPlan(lossPlan.id);
  assert.ok(lossDoc);
  assert.equal(lossDoc.consumedRequests, 0);
  assert.equal(lossDoc.items[0]!.state, "pending");
  assert.equal(lossDoc.items[0]!.runId, undefined);

  const haltedLoss = await haltInterruptedGroupedRecoveryPlans();
  assert.equal(haltedLoss.halted, 1);

  // ---------------------------------------------------------------------------
  // 3. Administrator stop AFTER preliminary lease check and BEFORE atomic authorization
  // ---------------------------------------------------------------------------
  const stopPlan = await buildGroupedLocalizationRecoveryPlan({ actorUserId: "admin", languageIds: [de.languageId] });
  assert.equal(stopPlan.items.length, 1);

  const beforeStop = await countLedger();
  let stopHookFired = false;
  setBeforeScopedApprovalTxHookForTests(async () => {
    stopHookFired = true;
    await stopGroupedLocalizationRecoveryPlan({ actorUserId: "admin", planId: stopPlan.id });
  });

  await approveGroupedLocalizationRecoveryPlan({ actorUserId: "admin", planId: stopPlan.id, runtime: apiA });
  const stoppedPlan = await waitForPlan(stopPlan.id, ["stopped", "completed"]);
  setBeforeScopedApprovalTxHookForTests(null);
  assert.equal(stopHookFired, true);
  assert.equal(stoppedPlan.state, "stopped");
  assert.equal(stoppedPlan.consumedRequests, 0);
  assert.equal(stoppedPlan.items[0]!.state, "stopped");
  assert.equal(stoppedPlan.items[0]!.runId, undefined);
  assert.deepEqual(await countLedger(), beforeStop);

  // ---------------------------------------------------------------------------
  // 4. Concurrent ownership replacement right before atomic authorization
  // ---------------------------------------------------------------------------
  await blog("atomic-replace-2");
  const replacedPlanA = await buildGroupedLocalizationRecoveryPlan({ actorUserId: "admin", languageIds: [de.languageId] });
  const replacedPlanB = await buildGroupedLocalizationRecoveryPlan({ actorUserId: "admin", languageIds: [de.languageId] });

  const beforeReplace = await countLedger();
  let replaceHookFired = false;
  setBeforeScopedApprovalTxHookForTests(async ({ groupedAuthorization }) => {
    if (groupedAuthorization?.ownership.planId !== replacedPlanA.id || replaceHookFired) return;
    replaceHookFired = true;
    // Expire apiA's lease, halt replacedPlanA, and let apiB claim ownership for replacedPlanB!
    const past = new Date(Date.now() - 10_000).toISOString();
    await groupedRecoveryFences().updateOne(
      { _id: "grouped-recovery-execution" },
      { $set: { leaseExpiresAt: past } },
    );
    await groupedRecoveryPlans().updateOne(
      { _id: replacedPlanA.id },
      { $set: { leaseExpiresAt: past } },
    );
    pumping = false;
    await approveGroupedLocalizationRecoveryPlan({ actorUserId: "admin", planId: replacedPlanB.id, runtime: apiB });
  });

  await approveGroupedLocalizationRecoveryPlan({ actorUserId: "admin", planId: replacedPlanA.id, runtime: apiA });
  await new Promise((resolve) => setTimeout(resolve, 180));
  setBeforeScopedApprovalTxHookForTests(null);
  assert.equal(replaceHookFired, true);

  // replacedPlanA must be stopped with 0 dispatched items, while apiB owns the fence for replacedPlanB!
  const replacedADoc = await readGroupedRecoveryPlan(replacedPlanA.id);
  assert.equal(replacedADoc?.state, "stopped");
  assert.equal(replacedADoc?.consumedRequests, 0);
  assert.ok(replacedADoc?.items.every((item) => item.state === "stopped" && !item.runId));
  const activeFenceB = await readGroupedRecoveryFence();
  assert.equal(activeFenceB?.planId, replacedPlanB.id);
  assert.equal(activeFenceB?.ownerInstanceId, "atomic-api-b");

  // Let apiB finish replacedPlanB cleanly.
  pumping = true;
  const replacedBDone = await waitForPlan(replacedPlanB.id, ["completed", "stopped"]);
  assert.equal(replacedBDone.state, "completed");
  assert.equal(replacedBDone.consumedRequests, 2);
  assert.equal(fetches - beforeReplace.fetches, 2);

  // ---------------------------------------------------------------------------
  // 5. Transaction rollback AFTER item linkage, run creation, and outbox enqueue
  // ---------------------------------------------------------------------------
  await blog("atomic-rollback-1");
  const rollbackPlan = await buildGroupedLocalizationRecoveryPlan({ actorUserId: "admin", languageIds: [de.languageId] });
  assert.equal(rollbackPlan.items.length, 1);
  const rollbackItem = rollbackPlan.items[0]!;

  // Set up an active running ownership for direct atomic transaction verification.
  const rollbackOwnership = {
    planId: rollbackPlan.id,
    ownerInstanceId: "atomic-api-a",
    ownerToken: randomUUID(),
    fencingGeneration: 99,
  };
  const futureLease = new Date(Date.now() + 30_000).toISOString();
  await groupedRecoveryFences().updateOne(
    { _id: "grouped-recovery-execution" },
    {
      $set: {
        documentType: "grouped_fence",
        planId: rollbackPlan.id,
        ownerInstanceId: rollbackOwnership.ownerInstanceId,
        ownerToken: rollbackOwnership.ownerToken,
        fencingGeneration: rollbackOwnership.fencingGeneration,
        leaseExpiresAt: futureLease,
        heartbeatAt: new Date().toISOString(),
        claimedAt: new Date().toISOString(),
      },
    },
    { upsert: true },
  );
  await groupedRecoveryPlans().updateOne(
    { _id: rollbackPlan.id },
    {
      $set: {
        state: "running",
        stopRequested: false,
        ownerInstanceId: rollbackOwnership.ownerInstanceId,
        ownerToken: rollbackOwnership.ownerToken,
        fencingGeneration: rollbackOwnership.fencingGeneration,
        leaseExpiresAt: futureLease,
        heartbeatAt: new Date().toISOString(),
      },
    },
  );

  const rollbackPreview = await previewScopedLocalizationRecovery({
    actorUserId: "admin", languageId: de.languageId, identity: rollbackItem.identity,
  });
  assert.equal(rollbackPreview.state, "ready");
  assert.ok(rollbackPreview.token);

  const beforeRollback = await countLedger();
  setInsideScopedApprovalTxHookForTests(async ({ session, runId, phase }) => {
    if (phase !== "before_commit") return;
    // Verify item linkage and run document ARE present inside the uncommitted transaction, then abort!
    const inTxPlan = await groupedRecoveryPlans().findOne({ _id: rollbackPlan.id }, { session });
    const inTxRun = await recoveryRuns().findOne({ _id: runId }, { session });
    assert.equal(inTxPlan?.items[0]!.state, "running");
    assert.equal(inTxPlan?.items[0]!.runId, runId);
    assert.ok(inTxRun);
    throw new Error("Simulated failure after item linkage, run creation, and enqueue");
  });

  await assert.rejects(
    approveScopedLocalizationRecovery({
      actorUserId: "admin",
      languageId: de.languageId,
      token: rollbackPreview.token,
      groupedAuthorization: { ownership: rollbackOwnership, itemKey: rollbackItem.key, leaseMs: 3_000 },
    }),
    /Simulated failure/,
  );
  setInsideScopedApprovalTxHookForTests(null);

  // Everything must have rolled back cleanly: 0 new runs, 0 outbox/PLP rows, 0 fetches, item still pending!
  assert.deepEqual(await countLedger(), beforeRollback);
  const afterRollbackPlan = await readGroupedRecoveryPlan(rollbackPlan.id);
  assert.equal(afterRollbackPlan?.items[0]!.state, "pending");
  assert.equal(afterRollbackPlan?.items[0]!.runId, undefined);
  assert.equal(afterRollbackPlan?.consumedRequests, 0);

  // ---------------------------------------------------------------------------
  // 6. Real MongoDB WriteConflict & retry re-evaluating stop and lease conditions
  // ---------------------------------------------------------------------------
  const retryPreview = await previewScopedLocalizationRecovery({
    actorUserId: "admin", languageId: de.languageId, identity: rollbackItem.identity,
  });
  assert.equal(retryPreview.state, "ready");
  assert.ok(retryPreview.token);

  // 6a. Concurrent fence touch + admin stop after tx snapshot starts triggers real WiredTiger WriteConflict;
  // session.withTransaction retries attempt 2, observes stopRequested: true, and rejects cleanly.
  let stopConflictAttempts = 0;
  let stopConflictBeforeCommit = 0;
  setInsideScopedApprovalTxHookForTests(async ({ attempt, phase }) => {
    if (phase === "before_commit") {
      stopConflictBeforeCommit += 1;
      return;
    }
    stopConflictAttempts = attempt;
    if (attempt === 1) {
      await groupedRecoveryFences().updateOne(
        { _id: "grouped-recovery-execution" },
        { $set: { heartbeatAt: new Date(Date.now() + 1).toISOString() } },
      );
      await groupedRecoveryPlans().updateOne(
        { _id: rollbackPlan.id },
        { $set: { stopRequested: true, stopReason: "Admin stopped during retry window" } },
      );
    }
  });

  await assert.rejects(
    approveScopedLocalizationRecovery({
      actorUserId: "admin",
      languageId: de.languageId,
      token: retryPreview.token,
      groupedAuthorization: { ownership: rollbackOwnership, itemKey: rollbackItem.key, leaseMs: 3_000 },
    }),
    GroupedRecoveryAuthorizationStoppedError,
  );
  setInsideScopedApprovalTxHookForTests(null);
  assert.equal(stopConflictAttempts, 2);
  assert.equal(stopConflictBeforeCommit, 0);
  assert.deepEqual(await countLedger(), beforeRollback);
  const afterRetryPlan = await readGroupedRecoveryPlan(rollbackPlan.id);
  assert.equal(afterRetryPlan?.items[0]!.state, "pending");
  assert.equal(afterRetryPlan?.items[0]!.runId, undefined);

  // 6b. Concurrent lease expiration triggers real WiredTiger WriteConflict; retry re-evaluates `now` and rejects!
  await groupedRecoveryPlans().updateOne(
    { _id: rollbackPlan.id },
    { $set: { stopRequested: false }, $unset: { stopReason: "" } },
  );
  let expiryConflictAttempts = 0;
  let expiryConflictBeforeCommit = 0;
  setInsideScopedApprovalTxHookForTests(async ({ attempt, phase }) => {
    if (phase === "before_commit") {
      expiryConflictBeforeCommit += 1;
      return;
    }
    expiryConflictAttempts = attempt;
    if (attempt === 1) {
      const expiredIso = new Date(Date.now() - 5_000).toISOString();
      await groupedRecoveryFences().updateOne(
        { _id: "grouped-recovery-execution" },
        { $set: { leaseExpiresAt: expiredIso } },
      );
      await groupedRecoveryPlans().updateOne(
        { _id: rollbackPlan.id },
        { $set: { leaseExpiresAt: expiredIso } },
      );
    }
  });

  await assert.rejects(
    approveScopedLocalizationRecovery({
      actorUserId: "admin",
      languageId: de.languageId,
      token: retryPreview.token,
      groupedAuthorization: { ownership: rollbackOwnership, itemKey: rollbackItem.key, leaseMs: 3_000 },
    }),
    GroupedRecoveryOwnershipLostError,
  );
  setInsideScopedApprovalTxHookForTests(null);
  assert.equal(expiryConflictAttempts, 2);
  assert.equal(expiryConflictBeforeCommit, 0);
  assert.deepEqual(await countLedger(), beforeRollback);

  // 6c. Benign concurrent heartbeat WriteConflict (ownership valid, lease unexpired, !stopRequested) retries & commits!
  const restoredLease = new Date(Date.now() + 30_000).toISOString();
  await groupedRecoveryFences().updateOne(
    { _id: "grouped-recovery-execution" },
    { $set: { leaseExpiresAt: restoredLease } },
  );
  await groupedRecoveryPlans().updateOne(
    { _id: rollbackPlan.id },
    { $set: { leaseExpiresAt: restoredLease } },
  );
  let benignAttempts = 0;
  let benignBeforeCommit = 0;
  setInsideScopedApprovalTxHookForTests(async ({ attempt, phase }) => {
    if (phase === "before_commit") {
      benignBeforeCommit += 1;
      return;
    }
    benignAttempts = attempt;
    if (attempt === 1) {
      await groupedRecoveryFences().updateOne(
        { _id: "grouped-recovery-execution" },
        { $set: { heartbeatAt: new Date(Date.now() + 2).toISOString() } },
      );
    }
  });

  const committedRun = await approveScopedLocalizationRecovery({
    actorUserId: "admin",
    languageId: de.languageId,
    token: retryPreview.token,
    groupedAuthorization: { ownership: rollbackOwnership, itemKey: rollbackItem.key, leaseMs: 3_000 },
  });
  setInsideScopedApprovalTxHookForTests(null);
  assert.equal(benignAttempts, 2);
  assert.equal(benignBeforeCommit, 1);
  assert.equal(committedRun.id, retryPreview.token);
  const linkedPlan = await readGroupedRecoveryPlan(rollbackPlan.id);
  assert.equal(linkedPlan?.items[0]!.state, "running");
  assert.equal(linkedPlan?.items[0]!.runId, committedRun.id);

  // ---------------------------------------------------------------------------
  // 7. Already-committed authorization preserves accounting even after lease expiry & halt
  // ---------------------------------------------------------------------------
  // Pump the already-committed CT run to completion, then expire lease and halt!
  await pumpOnce();
  const past = new Date(Date.now() - 10_000).toISOString();
  await groupedRecoveryFences().updateOne(
    { _id: "grouped-recovery-execution" },
    { $set: { leaseExpiresAt: past } },
  );
  await groupedRecoveryPlans().updateOne(
    { _id: rollbackPlan.id },
    { $set: { leaseExpiresAt: past } },
  );
  const haltAfterCommit = await haltInterruptedGroupedRecoveryPlans();
  assert.equal(haltAfterCommit.halted, 1);
  const accountedPlan = await readGroupedRecoveryPlan(rollbackPlan.id);
  assert.equal(accountedPlan?.state, "stopped");
  assert.equal(accountedPlan?.consumedRequests, 1);
  assert.equal(accountedPlan?.items[0]!.state, "succeeded");
  assert.equal(accountedPlan?.items[0]!.runId, committedRun.id);
  assert.equal(accountedPlan?.items[0]!.requests, 1);
  assert.ok((accountedPlan?.items[0]!.observedUsdMicros ?? 0) > 0);

  // Direct ownership-lost rejection check
  await assert.rejects(
    approveScopedLocalizationRecovery({
      actorUserId: "admin",
      languageId: de.languageId,
      token: (await previewScopedLocalizationRecovery({
        actorUserId: "admin",
        languageId: de.languageId,
        identity: {
          owner: "ct",
          kind: "blog_post",
          locale: "de",
          sourceId: "atomic-direct-lost",
          version: await blog("atomic-direct-lost"),
        },
      })).token!,
      groupedAuthorization: { ownership: rollbackOwnership, itemKey: rollbackItem.key, leaseMs: 3_000 },
    }),
    GroupedRecoveryOwnershipLostError,
  );
});
