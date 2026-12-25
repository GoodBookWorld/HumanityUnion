import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type { WebUiMessageTree } from "@hu/types";
import { MongoMemoryReplSet } from "mongodb-memory-server-core";

import { CATALOGUE_EVENTS } from "../../../src/infrastructure/events/catalogue-events.js";
import { lockExplicitIsolatedMongoTestConfig } from "../../../src/infrastructure/mongodb/explicit-isolated-mongo-test.js";
import { MONGO_COLLECTIONS as collections } from "../../../src/infrastructure/mongodb/mongo-collections.js";
import { connectMongoClient, disconnectMongoClient } from "../../../src/infrastructure/mongodb/mongo-connection.js";
import { getMongoCollection } from "../../../src/infrastructure/mongodb/mongo-database.js";
import { toLanguageRegistryMongoDocument } from "../../../src/modules/language/language-registry/language-registry.mongo-document.js";
import type { LanguageActivationJobMongoDocument } from "../../../src/modules/language/language-localization-activation/language-activation-job.mongo-document.js";
import {
  commitActivationStatusReconciliation,
  createActivationStatusReconciliation,
} from "../../../src/modules/language/language-localization-activation/activation-status-reconciliation.js";
import {
  claimLanguageActivationExecution,
  getLanguageActivationJobById,
  readActivationReconciliationTarget,
  releaseLanguageActivationExecution,
  saveLanguageActivationJob,
} from "../../../src/modules/language/language-localization-activation/language-activation-job.repository.js";
import { runLocalizationReconciliationPass } from "../../../src/modules/language/localization-reconciliation-driver.js";
import {
  inspectWebUiCatalogWriteAvailability,
  withWebUiActivationGenerationFence,
} from "../../../src/modules/web-ui-message-packs/web-ui-catalog-write-guard.js";
import { compareAndSetWebUiMessagePack } from "../../../src/modules/web-ui-message-packs/web-ui-message-pack.repository.js";
import { loadBundledEnglishWebUiMessagePack } from "../../../src/modules/web-ui-message-packs/web-ui-message-pack.validate.js";
import { statusFixture } from "./activation-status-test-fixtures.js";

test("status-only reconciliation fences workers, queue changes, generation creation, and competing updates", async (t) => {
  const server = await MongoMemoryReplSet.create({
    replSet: { count: 1, storageEngine: "wiredTiger" },
    instanceOpts: [{ ip: "127.0.0.1" }],
  });
  t.after(async () => {
    try { await disconnectMongoClient(); } finally { await server.stop(); }
  });
  process.env.NODE_TEST_ENV = "true";
  process.env.HU_WEB_UI_CATALOG_WRITE_MODE = "guarded";
  process.env.HU_ACTIVATION_STATUS_RECONCILIATION = "enabled";
  lockExplicitIsolatedMongoTestConfig({ database: `hu_test_activation_status_${randomUUID().slice(0, 8)}`, uri: server.getUri() });
  await connectMongoClient();
  t.mock.method(globalThis, "fetch", async () => assert.fail("status reconciliation may not call providers"));

  const jobs = getMongoCollection<LanguageActivationJobMongoDocument>(collections.languageActivationJobs);
  const registry = getMongoCollection(collections.languageRegistry);
  const plp = getMongoCollection(collections.plpAutoBuildWork);
  const checkpoints = getMongoCollection(collections.languageActivationWebUiCheckpoints);
  const audit = getMongoCollection(collections.administrationAuditLog);
  const outbox = getMongoCollection(collections.outbox);
  await jobs.createIndex({ jobId: 1 }, { unique: true });

  const { record, job: base } = statusFixture("uk");
  await registry.insertOne(toLanguageRegistryMongoDocument(record));
  await compareAndSetWebUiMessagePack({
    locale: record.locale, expectedRevision: null,
    messages: loadBundledEnglishWebUiMessagePack() as WebUiMessageTree,
    sourceFingerprintsByPath: { "common.save": "manual-source-stamp" },
  });
  const job = {
    ...base,
    domains: {
      ...base.domains, webUi: { ...base.domains.webUi, preparationPhase: "ready" as const, checkpointId: "checkpoint" },
    },
  };
  await saveLanguageActivationJob(job);
  await checkpoints.insertOne({ locale: record.locale, jobId: job.jobId, generation: job.generation, checkpointId: "checkpoint", phase: "ready" });
  await audit.insertOne({ auditId: "original-audit" });
  await plp.insertOne({ entityType: "civic_media_trusted", locale: "uk", status: "failed", canonicalVersion: "old-version", entityId: "source" });
  await outbox.insertOne({ eventId: "old-CT-failure", aggregateType: "ContentTranslationSource",
    eventName: CATALOGUE_EVENTS.contentTranslationWarmRequested, status: "failed" });

  const complete = async () => ({ state: "complete" as const, basis: "fresh identity-and-version proof", reason: "" });
  const makeApi = (commit = commitActivationStatusReconciliation) => createActivationStatusReconciliation({
    authorize: async () => ({ record, participantId: "admin-participant" }),
    readTarget: readActivationReconciliationTarget,
    inspectCatalog: inspectWebUiCatalogWriteAvailability,
    readVocabulary: async () => true,
    readContent: async () => ({
      ct: await complete(),
      plp: { ...await complete(), required: [{ kind: "civic_media_trusted", sourceId: "source" }] },
    }),
    scheduled: () => false,
    enabled: () => true,
    now: Date.now,
    commit,
  });
  const input = { actorUserId: "admin", languageId: record.languageId };
  const api = makeApi();
  const check = () => api.preview(input);

  const runningOffer = await check();
  assert.equal(runningOffer.state, "ready");
  const owner = await claimLanguageActivationExecution(job);
  assert.ok(owner);
  // Content-only processing does not take WEB_UI ownership.
  assert.equal((await inspectWebUiCatalogWriteAvailability(record.locale)).state, "available");
  assert.equal((await api.apply({ ...input, token: runningOffer.token })).state, "active");
  await releaseLanguageActivationExecution(job.jobId, owner);

  const driverEntered = Promise.withResolvers<void>();
  const releaseDriver = Promise.withResolvers<void>();
  const driver = runLocalizationReconciliationPass(record.locale, {
    resolveLocale: async () => {
      driverEntered.resolve();
      await releaseDriver.promise;
      return null;
    },
  });
  try {
    await Promise.race([driverEntered.promise, driver.then(() => assert.fail("Expected a driver pass"))]);
    // The test service's process-local scheduled check is disabled; only
    // the durable claim can report work started by a different replica.
    assert.equal((await check()).state, "active");
  } finally {
    releaseDriver.resolve();
    await driver;
  }

  const staleOffer = await check();
  await saveLanguageActivationJob({ ...job, diagnosticSummary: "revised at the same timestamp" });
  assert.equal((await api.apply({ ...input, token: staleOffer.token })).state, "concurrent");

  const queueRace = makeApi(async (args) => {
    await plp.insertOne({ workKey: "late-required", locale: "uk", entityType: "civic_media_trusted", status: "pending", entityId: "source" });
    return commitActivationStatusReconciliation(args);
  });
  const queueOffer = await queueRace.preview(input);
  assert.equal(queueOffer.state, "ready");
  assert.equal((await queueRace.apply({ ...input, token: queueOffer.token })).state, "concurrent");
  await plp.deleteOne({ workKey: "late-required" });
  await plp.insertOne({ workKey: "obsolete-running", locale: "uk", entityType: "civic_media_trusted", status: "running", entityId: "removed-source" });
  assert.equal((await getLanguageActivationJobById(job.jobId))?.status, "running");

  const generationRace = makeApi(async (args) => {
    await withWebUiActivationGenerationFence(record.locale, (session) =>
      saveLanguageActivationJob({ ...job, jobId: "uk-2", generation: 2, status: "queued" }, session));
    return commitActivationStatusReconciliation(args);
  });
  const generationOffer = await generationRace.preview(input);
  assert.equal(generationOffer.state, "ready");
  assert.equal((await generationRace.apply({ ...input, token: generationOffer.token })).state, "concurrent");
  await jobs.deleteOne({ jobId: "uk-2" });
  assert.equal((await getLanguageActivationJobById(job.jobId))?.status, "running");

  const immutable = [
    collections.languageRegistry, collections.languageActivationWebUiCheckpoints,
    collections.administrationAuditLog, collections.outbox, collections.plpAutoBuildWork,
    collections.webUiMessagePacks, collections.contentTranslations,
  ];
  const snapshot = () => Promise.all(immutable.map((name) => getMongoCollection(name).find().sort({ _id: 1 }).toArray()));
  const before = await snapshot();
  const catalogBefore = await inspectWebUiCatalogWriteAvailability(record.locale);
  const previous = await jobs.findOne({ jobId: job.jobId });
  const [a, b] = await Promise.all([check(), check()]);
  assert.equal(a.state, "ready");
  assert.equal(b.state, "ready");
  const results = await Promise.all([a, b].map(({ token }) => api.apply({ ...input, token })));
  assert.equal(results.filter((item) => item.reason === "Activation status reconciled. No translation work was started.").length, 1);
  const final = await jobs.findOne({ jobId: job.jobId });
  assert.equal(final?.status, "completed");
  assert.deepEqual(final?.domains, previous?.domains);
  assert.equal(final?.diagnosticSummary, previous?.diagnosticSummary);
  assert.equal(final?.statusReconciliation?.previousStatus, "running");
  assert.equal(final?.statusReconciliation?.actorParticipantId, "admin-participant");
  assert.equal(final?.recordRevision, (previous?.recordRevision ?? 0) + 1);
  assert.deepEqual(await snapshot(), before);
  assert.deepEqual(await inspectWebUiCatalogWriteAvailability(record.locale), catalogBefore);

  assert.equal(await claimLanguageActivationExecution(job), null);
  await saveLanguageActivationJob({ ...job, status: "running" });
  assert.deepEqual(await jobs.findOne({ jobId: job.jobId }), final);
});
