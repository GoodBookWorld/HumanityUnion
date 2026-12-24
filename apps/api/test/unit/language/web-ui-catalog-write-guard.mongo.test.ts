import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type { LanguageActivationJobRecord, WebUiActivationCheckpointRecord, WebUiMessageTree } from "@hu/types";
import { MongoMemoryReplSet } from "mongodb-memory-server-core";
import { lockExplicitIsolatedMongoTestConfig } from "../../../src/infrastructure/mongodb/explicit-isolated-mongo-test.js";
import { MONGO_COLLECTIONS } from "../../../src/infrastructure/mongodb/mongo-collections.js";
import { connectMongoClient, disconnectMongoClient } from "../../../src/infrastructure/mongodb/mongo-connection.js";
import { getMongoCollection } from "../../../src/infrastructure/mongodb/mongo-database.js";
import { setForceEnqueueFailureForTests } from "../../../src/infrastructure/outbox/outbox.repository.js";
import { listAdministrationAuditsForTarget } from "../../../src/modules/administration/audit.service.js";
import { emptyPendingDomains } from "../../../src/modules/language/language-localization-activation/language-activation-job.domains.js";
import { processWebUiActivationTick } from "../../../src/modules/web-ui-message-packs/web-ui-activation-preparation.js";
import { upsertWebUiActivationCheckpoint } from "../../../src/modules/web-ui-message-packs/web-ui-activation-checkpoint.repository.js";
import { hashWebUiEnglishFlatMap, loadPublicWebUiEnglishCorpus, planWebUiDraftBatches } from "../../../src/modules/web-ui-message-packs/web-ui-draft-builder.js";
import { WEB_UI_PARTIAL_REUSE_CONTRACT } from "../../../src/modules/web-ui-message-packs/web-ui-leaf-reuse.js";
import {
  catalogWriteBasis,
  getWebUiCatalogWriteMode,
  inspectWebUiCatalogWriteAvailability,
  runWithExpectedWebUiCatalogEpoch,
  runWithWebUiActivationCatalogOwner,
} from "../../../src/modules/web-ui-message-packs/web-ui-catalog-write-guard.js";
import { WebUiMessagePackRevisionConflictError } from "../../../src/modules/web-ui-message-packs/web-ui-message-pack.errors.js";
import {
  compareAndSetWebUiMessagePack,
  getWebUiMessagePackByLocale,
  writePublishedWebUiSourceFingerprints,
} from "../../../src/modules/web-ui-message-packs/web-ui-message-pack.repository.js";
import { loadBundledEnglishWebUiMessagePack } from "../../../src/modules/web-ui-message-packs/web-ui-message-pack.validate.js";

const now = "2026-12-24T20:00:00.000Z";
const messages = { common: { save: "Conservar", cancel: "Stop" } };
const jobs = () => getMongoCollection(MONGO_COLLECTIONS.languageActivationJobs);
const checkpoints = () => getMongoCollection(MONGO_COLLECTIONS.languageActivationWebUiCheckpoints);
const guards = () => getMongoCollection(MONGO_COLLECTIONS.webUiCatalogWriteGuards);
const conflict = WebUiMessagePackRevisionConflictError;

function job(locale: string, generation = 1) {
  return {
    jobId: `${locale}-${generation}`, locale, localeKey: locale.toLowerCase(), generation,
    status: "running", updatedAt: now,
    domains: { webUi: { status: "ready", dataReady: true }, ct: { remainingWorkItems: 7 } },
  };
}

function activation(locale: string, packBasis: string) {
  const head = job(locale);
  const parent: LanguageActivationJobRecord & { localeKey: string } = {
    ...head, status: "running",
    domains: emptyPendingDomains(), languageId: `${locale}-registry`,
    createdAt: now, startedAt: now, completedAt: null, createdByParticipantId: null,
    lastError: null, diagnosticSummary: null, searchEnabledSnapshot: false, seoIndexingEnabledSnapshot: false,
  };
  const includePaths = ["common.save", "common.cancel"];
  const { flat, requiredPaths } = loadPublicWebUiEnglishCorpus(includePaths);
  const plan = planWebUiDraftBatches(flat);
  const checkpoint: WebUiActivationCheckpointRecord = {
    checkpointId: `${locale}-checkpoint`, jobId: parent.jobId, locale, generation: 1,
    sourceHash: hashWebUiEnglishFlatMap(flat),
    catalogWriteBasis: packBasis, phase: "validating", preparationContract: WEB_UI_PARTIAL_REUSE_CONTRACT,
    terminologyMode: "live", leafCount: requiredPaths.length, batchCount: plan.length,
    completedBatchCount: plan.length, failedBatchCount: 0, qualityBatchCount: 0,
    qualityCompletedBatchCount: 0, suspiciousPathCount: 0, englishName: locale, nativeName: locale,
    textDirection: "ltr", detail: null, createdAt: now, updatedAt: now,
  };
  return { parent, checkpoint, includePaths };
}

async function epoch(locale: string): Promise<number> {
  const info = await inspectWebUiCatalogWriteAvailability(locale);
  assert.ok(info.state === "available");
  return info.epoch;
}

test("shared WEB_UI write safety on an isolated replica set", async t => {
  const server = await MongoMemoryReplSet.create({
    replSet: { count: 1, storageEngine: "wiredTiger" },
    instanceOpts: [{ ip: "127.0.0.1" }],
  });
  const original = process.env.HU_WEB_UI_CATALOG_WRITE_MODE;
  t.after(async () => {
    if (original === undefined) delete process.env.HU_WEB_UI_CATALOG_WRITE_MODE;
    else process.env.HU_WEB_UI_CATALOG_WRITE_MODE = original;
    try { await disconnectMongoClient(); } finally { await server.stop(); }
  });
  t.mock.method(globalThis, "fetch", async () => assert.fail("No provider requests"));
  process.env.NODE_TEST_ENV = "true";
  process.env.HU_WEB_UI_CATALOG_WRITE_MODE = "guarded";
  lockExplicitIsolatedMongoTestConfig({ database: `hu_test_web_ui_guard_${randomUUID().slice(0, 8)}`, uri: server.getUri() });
  await connectMongoClient();
  await getMongoCollection(MONGO_COLLECTIONS.webUiMessagePacks).createIndex({ localeKey: 1 }, { unique: true });

  await t.test("freezes writers without affecting reads and fails closed on invalid configuration", async () => {
    const render = process.env.RENDER;
    process.env.RENDER = "true";
    process.env.HU_WEB_UI_CATALOG_WRITE_MODE = "legacy";
    try { assert.equal(getWebUiCatalogWriteMode(), "frozen"); }
    finally {
      if (render === undefined) delete process.env.RENDER;
      else process.env.RENDER = render;
    }
    process.env.HU_WEB_UI_CATALOG_WRITE_MODE = "guardd";
    try {
      assert.deepEqual(await inspectWebUiCatalogWriteAvailability("es"), { state: "frozen" });
      await assert.rejects(compareAndSetWebUiMessagePack({ locale: "es", messages, expectedRevision: null }), conflict);
      assert.equal(await getWebUiMessagePackByLocale("es"), null);
    } finally { process.env.HU_WEB_UI_CATALOG_WRITE_MODE = "guarded"; }
  });

  await t.test("only one guarded first publication commits", async () => {
    const request = { locale: "es", messages, expectedRevision: null };
    const observed = await epoch("es");
    const writes = await Promise.allSettled([
      runWithExpectedWebUiCatalogEpoch(observed, () => compareAndSetWebUiMessagePack(request)),
      runWithExpectedWebUiCatalogEpoch(observed, () => compareAndSetWebUiMessagePack(request)),
    ]);
    assert.equal(writes.filter(row => row.status === "fulfilled").length, 1);
    const loser = writes.find(row => row.status === "rejected");
    assert.ok(loser?.reason instanceof conflict);
    assert.equal((await getWebUiMessagePackByLocale("es"))?.revision, 1);
  });

  await t.test("content-only parent can remain running; a claim fences the stale publication plan", async () => {
    const locale = "de";
    const sourcePack = loadBundledEnglishWebUiMessagePack() as WebUiMessageTree;
    const created = await compareAndSetWebUiMessagePack({ locale, messages: sourcePack, expectedRevision: null });
    const parent = job(locale);
    await jobs().insertOne(parent);
    const plannedEpoch = await epoch(locale);
    let begin!: () => void;
    let end!: () => void;
    const begun = new Promise<void>(resolve => { begin = resolve; });
    const release = new Promise<void>(resolve => { end = resolve; });
    const owner = runWithWebUiActivationCatalogOwner(parent, async () => {
      begin();
      await release;
    });
    try {
      await Promise.race([begun, owner]);
      assert.deepEqual(await inspectWebUiCatalogWriteAvailability(locale), { state: "activation_owned" });
      await assert.rejects(runWithWebUiActivationCatalogOwner(parent, async () => assert.fail()), conflict);
      await assert.rejects(compareAndSetWebUiMessagePack({
        locale, messages: sourcePack, expectedRevision: created.revision,
      }), conflict);
      assert.equal(await writePublishedWebUiSourceFingerprints({
        locale, expected: created, updatedAt: now, sourceFingerprintsByPath: { "common.save": "current" },
      }), null);
    } finally {
      end();
      await owner;
    }

    const receipt = "a".repeat(64);
    const reviewed = {
      locale, messages: { ...sourcePack, common: { ...sourcePack.common as WebUiMessageTree, save: "Speichern" } },
      expectedRevision: created.revision, allowedChangedPaths: ["common.save"],
      expectedSourceFingerprintsByPath: created.sourceFingerprintsByPath ?? null,
      sourceFingerprintsByPath: { "common.save": "reviewed" },
      recordTranslationReviewKeys: [receipt],
      updatedByParticipantId: "isolated-admin",
      auditAdministrativeWrite: true as const,
    };
    await assert.rejects(runWithExpectedWebUiCatalogEpoch(plannedEpoch, () => compareAndSetWebUiMessagePack(reviewed)), conflict);
    const applied = await runWithExpectedWebUiCatalogEpoch(await epoch(locale), () => compareAndSetWebUiMessagePack(reviewed));
    assert.equal((applied.messages.common as WebUiMessageTree).save, "Speichern");
    assert.deepEqual(applied.appliedTranslationReviewKeys, [receipt]);
    assert.deepEqual(applied.messages.discussion, sourcePack.discussion);
    await assert.rejects(compareAndSetWebUiMessagePack({
      ...reviewed, expectedRevision: applied.revision,
      expectedSourceFingerprintsByPath: applied.sourceFingerprintsByPath ?? null,
    }), conflict);
    const auditScope = { targetType: "web_ui_catalog", targetId: locale };
    const [audit, ...duplicates] = await listAdministrationAuditsForTarget(auditScope);
    assert.equal(audit?.action, "localization.web_ui_catalog.write");
    assert.equal(audit?.afterSummary, "revision=2; status=published; reviewedOperations=1");
    assert.deepEqual(duplicates, []);
    assert.equal((await jobs().findOne({ jobId: parent.jobId }))?.status, "running");
    assert.equal((await jobs().findOne({ jobId: parent.jobId }))?.domains.ct.remainingWorkItems, 7);
    const before = await epoch(locale);
    setForceEnqueueFailureForTests(true);
    try {
      await assert.rejects(compareAndSetWebUiMessagePack({
        ...reviewed, expectedRevision: applied.revision,
        expectedSourceFingerprintsByPath: applied.sourceFingerprintsByPath ?? null,
        recordTranslationReviewKeys: ["b".repeat(64)],
      }));
    } finally { setForceEnqueueFailureForTests(false); }
    assert.equal(await epoch(locale), before);
    assert.deepEqual(await getWebUiMessagePackByLocale(locale), applied);
    assert.equal((await listAdministrationAuditsForTarget(auditScope)).length, 1);
  });

  await t.test("stamp-only CAS invalidates old basis and rolls back an unsuccessful write's epoch", async () => {
    const locale = "fr";
    const created = await compareAndSetWebUiMessagePack({ locale, messages, expectedRevision: null });
    const basis = catalogWriteBasis(created);
    const stamped = await writePublishedWebUiSourceFingerprints({
      locale, expected: created, updatedAt: now, sourceFingerprintsByPath: { "common.save": "new" },
    });
    assert.equal(stamped?.revision, created.revision);
    assert.notEqual(catalogWriteBasis(stamped), basis);
    const afterStamp = await epoch(locale);
    assert.equal(await writePublishedWebUiSourceFingerprints({
      locale, expected: created, updatedAt: now, sourceFingerprintsByPath: { "common.save": "stale" },
    }), null);
    assert.equal(await epoch(locale), afterStamp);
    const el = { locale, messages: { common: { save: "Enregistrer", cancel: "Stop" } }, expectedRevision: created.revision };
    const corrected = await compareAndSetWebUiMessagePack(el);
    assert.deepEqual(corrected.sourceFingerprintsByPath, { "common.save": "new" });
    assert.notEqual(catalogWriteBasis(corrected), catalogWriteBasis(stamped));
  });

  await t.test("late activation finalizer cannot apply stale output against a newer manual revision", async () => {
    const locale = "he";
    const observed = await compareAndSetWebUiMessagePack({ locale, messages, expectedRevision: null });
    const current = await compareAndSetWebUiMessagePack({
      locale, messages: { common: { save: "A newer manual correction", cancel: "Stop" } },
      expectedRevision: observed.revision,
    });
    const { parent, checkpoint, includePaths } = activation(locale, catalogWriteBasis(observed));
    await jobs().insertOne(parent);
    await upsertWebUiActivationCheckpoint(checkpoint);
    const outcome = await processWebUiActivationTick({
      job: parent, checkpointId: checkpoint.checkpointId,
      deps: { includePaths, translator: async () => assert.fail("stale activation called provider") },
    });
    assert.equal(outcome.published, false);
    assert.equal(outcome.checkpoint?.phase, "failed");
    assert.match(outcome.checkpoint?.detail ?? "", /source catalog changed or its pack basis is unknown/);
    assert.deepEqual(await getWebUiMessagePackByLocale(locale), current);
  });

  await t.test("legacy checkpoint and abandoned claim fail closed across Mongo reconnect", async () => {
    const locale = "zh-Hant";
    await checkpoints().insertOne({ locale, phase: "publishing", jobId: "older-job" });
    assert.deepEqual(await inspectWebUiCatalogWriteAvailability(locale), { state: "unknown" });
    await assert.rejects(compareAndSetWebUiMessagePack({ locale, messages, expectedRevision: null }), conflict);
    assert.equal(await guards().countDocuments({ _id: "zh-hant" }), 0);

    const parent = job("uk");
    await jobs().insertOne(parent);
    await guards().insertOne({ _id: "uk", owner: { jobId: parent.jobId, generation: 1, nonce: "interrupted" }, epoch: 1, updatedAt: now });
    await disconnectMongoClient();
    await connectMongoClient();
    assert.deepEqual(await inspectWebUiCatalogWriteAvailability("uk"), { state: "activation_owned" });
    await assert.rejects(runWithWebUiActivationCatalogOwner(parent, async () => assert.fail()), conflict);
    await assert.rejects(compareAndSetWebUiMessagePack({ locale: "uk", messages, expectedRevision: null }), conflict);
    assert.equal(await getWebUiMessagePackByLocale("uk"), null);
  });
});
