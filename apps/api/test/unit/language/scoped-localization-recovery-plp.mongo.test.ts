import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { test } from "node:test";

import { MEDIA_PLP_ENTITY_TYPE, plpBuildWorkKey, type LocalizationRecoveryIdentity } from "@hu/types";
import { MongoMemoryReplSet } from "mongodb-memory-server-core";

import { lockExplicitIsolatedMongoTestConfig } from "../../../src/infrastructure/mongodb/explicit-isolated-mongo-test.js";
import { MONGO_COLLECTIONS } from "../../../src/infrastructure/mongodb/mongo-collections.js";
import { connectMongoClient, disconnectMongoClient } from "../../../src/infrastructure/mongodb/mongo-connection.js";
import { getMongoDatabase } from "../../../src/infrastructure/mongodb/mongo-database.js";
import { runMongoTransaction } from "../../../src/infrastructure/mongodb/mongo-transaction.js";
import { CIVIC_MEDIA_SELECTION_PRINCIPLES } from "../../../src/modules/civic-media-center/content/sections.js";
import { inspectScopedPlpSource } from "../../../src/modules/language/localization-content-status-plp.js";
import { setPublishedLocalizationPersistenceModeForTests } from "../../../src/modules/language/published-localized-presentation/persistence/repository.js";
import { runUniversalPlpBuild } from "../../../src/modules/language/published-localized-presentation/universal/build-pipeline.js";
import { RECOVERY_MAX_REQUEST_BYTES, recoveryBasis } from "../../../src/modules/language/scoped-localization-recovery-contract.js";
import { processScopedPlpAutoBuildWork, enqueueScopedPlpRecovery, inspectScopedPlpRecovery } from "../../../src/modules/language/scoped-localization-recovery-plp.js";
import { recoveryRuns } from "../../../src/modules/language/scoped-localization-recovery-store.js";
import {
  claimNextPlpAutoBuildWork,
  finishScopedPlpAutoBuildWork,
  probePlpAutoBuildImmediatelyDue,
} from "../../../src/modules/language/published-localized-presentation/universal/plp-auto-build-work.repository.js";
import { ensureTerminologyGlossarySeeded } from "../../../src/modules/language/terminology-glossary/terminology-glossary.repository.js";
import { WEB_UI_GEMINI_PRICING_BASELINE } from "../../../src/modules/web-ui-message-packs/web-ui-gemini-pricing.js";

test("PLP preflight and enqueue fence the exact scope; scoped queue rows are single-use", async () => {
  const server = await MongoMemoryReplSet.create({
    replSet: { count: 1, storageEngine: "wiredTiger" },
    instanceOpts: [{ ip: "127.0.0.1" }],
  });
  const originalFetch = globalThis.fetch;
  try {
    process.env.NODE_TEST_ENV = "true";
    process.env.HU_SCOPED_LOCALIZATION_RECOVERY = "enabled";
    process.env.CONTENT_TRANSLATION_FROZEN = "false";
    process.env.HU_PLP_AUTO_BUILD_PROCESSOR = "1";
    delete process.env.HU_PLP_AUTO_BUILD_LOCALES;
    process.env.TRANSLATION_PROVIDER = "gemini";
    process.env.GEMINI_API_KEY = "local-test-not-a-key";
    process.env.TRANSLATION_GEMINI_MODEL = WEB_UI_GEMINI_PRICING_BASELINE.model;
    process.env.TRANSLATION_MAX_OUTPUT_TOKENS = "4096";
    process.env.TRANSLATION_TIMEOUT_MS = "30000";
    process.env.HU_WEB_UI_CATALOG_WRITE_MODE = "guarded";
    process.env.HU_PLP_THIN_GEMINI_MIN_SPACING_MS = "0";
    lockExplicitIsolatedMongoTestConfig({
      uri: server.getUri(),
      database: `hu_test_scoped_plp_${randomBytes(4).toString("hex")}`,
    });
    await connectMongoClient();
    setPublishedLocalizationPersistenceModeForTests("mongo");
    const db = getMongoDatabase();
    const work = db.collection(MONGO_COLLECTIONS.plpAutoBuildWork);
    await work.createIndex({ workKey: 1 }, { unique: true });
    const locale = "uk-UA";
    const languageId = "scoped-plp-local";
    const registryRevision = new Date().toISOString();
    await db.collection(MONGO_COLLECTIONS.languageRegistry).insertOne({
      locale, languageId, updatedAt: registryRevision,
      enabled: true, contentTranslationEnabled: true, aliasKeys: ["uk"],
    });
    await ensureTerminologyGlossarySeeded();

    let outbound = 0;
    globalThis.fetch = async () => {
      outbound++;
      throw new Error("No outbound requests are allowed in this test.");
    };
    const source = {
      kind: MEDIA_PLP_ENTITY_TYPE.CIVIC_MEDIA_PRINCIPLE,
      sourceId: CIVIC_MEDIA_SELECTION_PRINCIPLES[0]!.id,
    };
    const live = await inspectScopedPlpSource(locale, source);
    assert.equal(live.state, "gap");
    assert.ok(live.version && live.schemaVersion);
    const identity: LocalizationRecoveryIdentity = {
      owner: "plp", locale, ...source, version: live.version, schemaVersion: live.schemaVersion,
    };
    const ordinaryKey = plpBuildWorkKey({ locale, entityType: source.kind, entityId: source.sourceId });
    const historical = {
      workKey: ordinaryKey, status: "failed", locale: locale.toLowerCase(), attempts: 5, maxAttempts: 5,
      entityType: source.kind, entityId: source.sourceId, canonicalVersion: live.version,
      lastError: "HISTORICAL_FAILURE",
    };
    await work.insertOne({ ...historical });

    const inspection = await inspectScopedPlpRecovery(identity);
    assert.equal(inspection.state, "gap");
    assert.deepEqual(inspection.operations, ["generateContent"]);
    assert.equal(inspection.maxRequests, 1);
    assert.ok(inspection.estimatedInputTokens > 0);
    assert.equal(await work.countDocuments(), 1);
    for (const inexact of [
      { ...identity, locale: "uk" },
      { ...identity, version: "older" },
      { ...identity, schemaVersion: "other-schema" },
      { ...identity, sourceId: "nonexistent" },
      { ...identity, kind: "public_news" },
    ]) {
      assert.equal((await inspectScopedPlpRecovery(inexact)).state, "excluded");
    }
    process.env.TRANSLATION_PROVIDER = "deterministic";
    assert.equal((await inspectScopedPlpRecovery(identity)).reason, "PLP_RECOVERY_FENCED_PROVIDER_UNAVAILABLE");
    process.env.TRANSLATION_PROVIDER = "gemini";
    await work.updateOne({ workKey: ordinaryKey }, { $set: { status: "running" } });
    assert.equal((await inspectScopedPlpRecovery(identity)).reason, "PLP_RECOVERY_WORK_ALREADY_ACTIVE");
    await work.updateOne({ workKey: ordinaryKey }, { $set: { status: "failed" } });

    const recoveryId = "local-one-shot";
    await assert.rejects(runMongoTransaction(async (session) => {
      await enqueueScopedPlpRecovery(identity, recoveryId, session);
      throw new Error("rollback-test");
    }), /rollback-test/);
    assert.equal(await work.countDocuments(), 1);
    const enqueue = (id: string) => runMongoTransaction(async (session) => {
      await enqueueScopedPlpRecovery(identity, id, session);
      return true;
    });
    await enqueue(recoveryId);
    await enqueue(recoveryId);
    assert.equal(await work.countDocuments(), 2);
    assert.deepEqual(await work.findOne({ workKey: ordinaryKey }, { projection: { _id: 0 } }), historical);
    assert.equal(await work.countDocuments({
      status: "pending", $expr: { $lt: ["$attempts", "$maxAttempts"] },
    }), 0, "legacy pending-work claim cannot see the scoped row");

    delete process.env.HU_SCOPED_LOCALIZATION_RECOVERY;
    assert.equal(await probePlpAutoBuildImmediatelyDue(), false);
    assert.equal(await claimNextPlpAutoBuildWork({ skipProviderAdmission: true }), null);
    process.env.HU_SCOPED_LOCALIZATION_RECOVERY = "enabled";
    assert.equal(await probePlpAutoBuildImmediatelyDue(), true);
    const claimed = await claimNextPlpAutoBuildWork({ skipProviderAdmission: true });
    assert.ok(claimed);
    assert.equal(claimed.scopedRecovery?.locale, locale);
    assert.equal(claimed.scopedRecovery?.recoveryId, recoveryId);
    assert.equal(await processScopedPlpAutoBuildWork(claimed), "skipped", "a queue row alone is not ledger authority");
    await finishScopedPlpAutoBuildWork(claimed.workKey, "skipped");
    await enqueue(recoveryId);
    assert.equal(await probePlpAutoBuildImmediatelyDue(), false, "enqueue never reopens a terminal row");

    await enqueue("interrupted");
    const interrupted = await claimNextPlpAutoBuildWork({ skipProviderAdmission: true });
    assert.ok(interrupted);
    await work.updateOne({ workKey: interrupted.workKey }, { $set: { claimedAt: "2000-01-01T00:00:00.000Z" } });
    assert.equal(await claimNextPlpAutoBuildWork({ skipProviderAdmission: true }), null);
    assert.equal((await work.findOne({ workKey: interrupted.workKey }))?.status, "failed");
    assert.equal(outbound, 0);

    // Stub the actual HTTP boundary; it must reserve exactly one request and
    // publish only the approved identity using the standard PLP validators.
    const now = Date.now();
    const pricing = {
      ...WEB_UI_GEMINI_PRICING_BASELINE,
      verifiedOn: new Date(now - 86_400_000).toISOString().slice(0, 10),
      verifyBy: new Date(now + 172_800_000).toISOString().slice(0, 10),
    };
    const pricingRevision = randomUUID();
    await db.collection<{ _id: string } & Record<string, unknown>>(MONGO_COLLECTIONS.webUiGeminiPricingPolicy).insertOne({
      _id: pricing.model, revision: pricingRevision, policy: pricing,
    });
    const approvedId = "approved-scoped-plp";
    await recoveryRuns().insertOne({
      _id: approvedId, id: approvedId, documentType: "run", actorUserId: "local-admin",
      languageId, registryRevision, identity, basis: recoveryBasis(inspection),
      pricing, pricingRevision, maxRequests: 1, maxOutputTokens: inspection.maxOutputTokens,
      maxRequestBytes: RECOVERY_MAX_REQUEST_BYTES, providerTimeoutMs: 30_000,
      dispatchBy: new Date(now + 60_000).toISOString(),
      settleBy: new Date(now + 120_000).toISOString(), responseRecorded: false,
      state: "queued", reason: "Test approval", requests: 0, inputTokens: null, generatedTokens: null,
      estimatedUsdMicros: 10_000, observedUsdMicros: null, updatedAt: new Date(now).toISOString(),
    });
    const values: Record<string, string> = {
      title: "Прозорість редакційної роботи",
      description: "Редакція публічно пояснює, хто фінансує її діяльність та як вона ухвалює рішення.",
      whyItMatters: "Читачі можуть оцінити можливу упередженість перед тим, як довіряти повідомленню.",
    };
    globalThis.fetch = async (_url, init) => {
      outbound++;
      const { contents } = JSON.parse(String(init?.body));
      const { translations } = JSON.parse(contents[0].parts[0].text) as { translations: { key: string }[] };
      return Response.json({
        candidates: [{ finishReason: "STOP", content: { parts: [{ text: JSON.stringify({
          translations: translations.map(({ key }) => ({ key, value: values[key.split("#")[0]!] })),
        }) }] } }],
        usageMetadata: { promptTokenCount: 20, candidatesTokenCount: 10 },
      });
    };
    await enqueue(approvedId);
    const approved = await claimNextPlpAutoBuildWork({ skipProviderAdmission: true });
    assert.ok(approved);
    const outcome = await processScopedPlpAutoBuildWork(approved);
    const report = await recoveryRuns().findOne({ _id: approvedId });
    assert.equal(outcome, "succeeded", JSON.stringify({ outbound, state: report?.state, reason: report?.reason }));
    await finishScopedPlpAutoBuildWork(approved.workKey, "succeeded");
    assert.equal(await processScopedPlpAutoBuildWork(approved), "skipped");
    assert.equal(outbound, 1);
    assert.equal((await recoveryRuns().findOne({ _id: approvedId }))?.requests, 1);
    assert.equal((await recoveryRuns().findOne({ _id: approvedId }))?.state, "succeeded");
    assert.equal((await inspectScopedPlpRecovery(identity)).reason, "PLP_ALREADY_CURRENT");

    const current = await inspectScopedPlpSource(locale, source);
    assert.ok(current.published && current.contract);
    const missedCas = await runUniversalPlpBuild({
      contract: { ...current.contract, contentRevision: current.published[1] + 1 },
      liveCanonicalVersion: identity.version,
      expectedCurrentSnapshotId: "concurrent-pointer-already-replaced",
      layers: [{ source: "MACHINE", values }],
    });
    assert.equal(missedCas.status, "FAILED");
    assert.deepEqual((await inspectScopedPlpSource(locale, source)).published, current.published);
  } finally {
    globalThis.fetch = originalFetch;
    await disconnectMongoClient();
    await server.stop();
  }
});
