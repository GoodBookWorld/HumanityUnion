import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type { LocalizationRecoveryIdentity } from "@hu/types";
import { MongoMemoryReplSet } from "mongodb-memory-server-core";

import { deserializeDomainEventEnvelope } from "../../../src/infrastructure/events/event-serialization.js";
import { lockExplicitIsolatedMongoTestConfig } from "../../../src/infrastructure/mongodb/explicit-isolated-mongo-test.js";
import { MONGO_COLLECTIONS } from "../../../src/infrastructure/mongodb/mongo-collections.js";
import { connectMongoClient, disconnectMongoClient } from "../../../src/infrastructure/mongodb/mongo-connection.js";
import { getMongoDatabase } from "../../../src/infrastructure/mongodb/mongo-database.js";
import { runMongoTransaction } from "../../../src/infrastructure/mongodb/mongo-transaction.js";
import { buildBlogPostTranslatableSource } from "../../../src/modules/language/content-translation-blog-source.js";
import { scopedCtWarmEventId } from "../../../src/modules/language/content-translation-scoped-recovery.js";
import {
  handleContentTranslationWarmRequestedEvent,
  processContentTranslationWarmRequested,
} from "../../../src/modules/language/content-translation-warm-consumer.js";
import { enqueueContentTranslationWarmRequested } from "../../../src/modules/language/content-translation-warm-enqueue.js";
import { createLanguageRegistryRecord } from "../../../src/modules/language/language-registry/language-registry.repository.js";
import { setLanguageRegistryAdminAssertOverrideForTests } from "../../../src/modules/language/language-registry/language-registry.service.js";
import { ctContentStatusReader } from "../../../src/modules/language/localization-content-status-ct.js";
import { upsertContentTranslationMongo } from "../../../src/modules/language/persistence/content-translation.mongo.repository.js";
import {
  enqueueScopedCtRecovery,
  inspectScopedCtRecovery,
} from "../../../src/modules/language/scoped-localization-recovery-ct.js";
import {
  approveScopedLocalizationRecovery,
  previewScopedLocalizationRecovery,
  readScopedLocalizationRecovery,
} from "../../../src/modules/language/scoped-localization-recovery.service.js";
import { WEB_UI_GEMINI_PRICING_BASELINE } from "../../../src/modules/web-ui-message-packs/web-ui-gemini-pricing.js";

test("scoped CT approves only bounded exact work and publishes at most one validated Blog translation", async (t) => {
  const mongo = await MongoMemoryReplSet.create({
    replSet: { count: 1, storageEngine: "wiredTiger" },
    instanceOpts: [{ ip: "127.0.0.1" }],
  });
  const model = WEB_UI_GEMINI_PRICING_BASELINE.model;
  const env = {
    NODE_TEST_ENV: "true",
    CONTENT_TRANSLATION_PERSISTENCE: "mongo",
    CONTENT_TRANSLATION_FROZEN: "false",
    HU_SCOPED_LOCALIZATION_RECOVERY: "enabled",
    HU_WEB_UI_CATALOG_WRITE_MODE: "guarded",
    TRANSLATION_PROVIDER: "gemini",
    TRANSLATION_GEMINI_MODEL: model,
    TRANSLATION_MAX_OUTPUT_TOKENS: "4096",
    GEMINI_API_KEY: "test-placeholder-never-sent",
  };
  const previous = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  Object.assign(process.env, env);
  t.after(async () => {
    setLanguageRegistryAdminAssertOverrideForTests(null);
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    try { await disconnectMongoClient(); } finally { await mongo.stop(); }
  });
  lockExplicitIsolatedMongoTestConfig({ database: `hu_test_scoped_ct_${randomUUID().slice(0, 8)}`, uri: mongo.getUri() });
  await connectMongoClient();
  setLanguageRegistryAdminAssertOverrideForTests(async (userId) => ({ userId, participantId: "admin-participant" }));
  const db = getMongoDatabase();
  const outbox = db.collection<{ eventId: string; envelope: string }>(MONGO_COLLECTIONS.outbox);
  const blogs = db.collection(MONGO_COLLECTIONS.blogPosts);
  const translatedContent = {
    title: "Зустріч громади",
    excerpt: "Люди обговорили плани щодо парку.",
    content: "<p>Мешканці обговорили плани щодо нового громадського парку.</p>",
  };
  let responseText = JSON.stringify(translatedContent);
  const fakeHttp = t.mock.method(globalThis, "fetch", async (url: string, init?: RequestInit) => {
    assert.match(url, /:generateContent$/);
    assert.equal(init?.redirect, "error");
    const body = JSON.parse(String(init?.body));
    assert.ok(body.generationConfig.maxOutputTokens >= 4096);
    assert.ok(body.generationConfig.maxOutputTokens <= 16384);
    assert.match(JSON.stringify(body.contents), /Community meeting/);
    return Response.json({
      candidates: [{ finishReason: "STOP", content: { parts: [{ text: responseText }] } }],
      usageMetadata: { promptTokenCount: 123, candidatesTokenCount: 77 },
    });
  });
  const now = new Date();
  await db.collection<{ _id: string }>(MONGO_COLLECTIONS.webUiGeminiPricingPolicy).insertOne({
    _id: model,
    revision: randomUUID(),
    policy: {
      ...WEB_UI_GEMINI_PRICING_BASELINE,
      verifiedOn: now.toISOString().slice(0, 10),
      verifyBy: new Date(now.getTime() + 2 * 86_400_000).toISOString().slice(0, 10),
    },
  });
  await createLanguageRegistryRecord({
    locale: "en", englishName: "English", nativeName: "English", languageCode: "en",
    enabled: true, textDirection: "ltr",
  });
  const language = await createLanguageRegistryRecord({
    locale: "uk", englishName: "Ukrainian", nativeName: "Українська", languageCode: "uk",
    enabled: true, contentTranslationEnabled: true, textDirection: "ltr",
  });
  const actor = { actorUserId: "admin", languageId: language.languageId };
  const blog = {
    title: "Community meeting",
    excerpt: "Residents reviewed the park plans.",
    content: "<p>Residents discussed plans for the new community park.</p>",
    updatedAt: now.toISOString(), publishedAt: now.toISOString(), publishedVersion: 1,
    originalLanguage: "en", authorParticipantId: null, status: "published",
  };
  async function insertBlog(postId: string, extra: Partial<typeof blog> & { administrativelyBlocked?: boolean } = {}) {
    const post = { ...blog, ...extra, postId };
    await blogs.insertOne(post);
    const identity: LocalizationRecoveryIdentity = {
      owner: "ct", kind: "blog_post", locale: "uk", sourceId: postId,
      version: buildBlogPostTranslatableSource(post).sourceVersion,
    };
    return identity;
  }
  async function approve(identity: LocalizationRecoveryIdentity) {
    const offer = await previewScopedLocalizationRecovery({ ...actor, identity });
    assert.equal(offer.state, "ready", offer.reason);
    if (offer.state !== "ready") throw new Error("Missing ready offer");
    const result = await approveScopedLocalizationRecovery({ ...actor, token: offer.token });
    assert.equal(result.state, "queued");
    const row = await outbox.findOne({ eventId: scopedCtWarmEventId(result.id) });
    assert.ok(row);
    return { id: result.id, event: deserializeDomainEventEnvelope(row.envelope) };
  }

  const selected = await insertBlog("selected");
  const edited = await insertBlog("edited");
  const scheduled = await insertBlog("scheduled", { publishedAt: new Date(now.getTime() + 86_400_000).toISOString() });
  const blocked = await insertBlog("blocked", { administrativelyBlocked: true });
  const complex = await insertBlog("complex", { content: `<p>${"A long paragraph with enough words to require chunks. ".repeat(120)}</p>` });

  assert.equal((await inspectScopedCtRecovery(selected)).maxRequests, 1);
  assert.equal((await ctContentStatusReader.inspect("uk", { kind: selected.kind, sourceId: selected.sourceId })).state, "gap");
  for (const identity of [scheduled, blocked, { ...selected, locale: "en" }, { ...selected, version: "different" }]) {
    assert.equal((await inspectScopedCtRecovery(identity)).state, "excluded");
  }
  const complexInspection = await inspectScopedCtRecovery(complex);
  assert.equal(complexInspection.state, "gap", complexInspection.reason);
  assert.ok(complexInspection.maxRequests >= 1);
  assert.equal(fakeHttp.mock.callCount(), 0);

  const previousVersion = {
    translationId: "previous", sourceKind: "blog_post" as const, sourceRecordId: selected.sourceId,
    sourceVersion: "previous-version", sourceLanguage: "en" as const, targetLanguage: "uk" as const,
    translatedContent, translationProvider: "gemini", translationKind: "machine" as const,
    createdAt: now.toISOString(), updatedAt: now.toISOString(), stale: false, freshness: "current" as const,
  };
  await upsertContentTranslationMongo(previousVersion);
  await assert.rejects(runMongoTransaction(async (session) => {
    await enqueueScopedCtRecovery(selected, "rolled-back", session);
    throw new Error("rollback fixture");
  }), /rollback fixture/);
  assert.equal(await outbox.findOne({ eventId: scopedCtWarmEventId("rolled-back") }), null);

  const stale = await approve(edited);
  await blogs.updateOne({ postId: edited.sourceId }, { $set: { title: "Edited canonical title" } });
  await handleContentTranslationWarmRequestedEvent(stale.event);
  assert.equal((await readScopedLocalizationRecovery({ ...actor, id: stale.id })).state, "skipped");
  assert.equal(fakeHttp.mock.callCount(), 0);

  const approved = await approve(selected);
  await assert.rejects(processContentTranslationWarmRequested(approved.event.payload), /Invalid ContentTranslationWarmRequested commandName/);
  for (const locale of ["uk", "fr"]) {
    const observed = await ctContentStatusReader.listObserved(locale, null, 50);
    assert.equal(observed.items.some((item) => item.identity?.sourceId === selected.sourceId &&
      item.state === "pending" && item.version === selected.version), locale === "uk");
  }
  const ordinary = await enqueueContentTranslationWarmRequested({ sourceKind: "blog_post", sourceRecordId: selected.sourceId });
  assert.equal(ordinary.enqueued, true);
  assert.equal((await inspectScopedCtRecovery(selected)).reason, "ct_warm_work_active");
  assert.equal((await enqueueContentTranslationWarmRequested({ sourceKind: "blog_post", sourceRecordId: selected.sourceId })).deduped, true);
  await outbox.updateOne({ eventId: ordinary.eventId! }, { $set: { status: "published" } });
  const before = await outbox.countDocuments();

  await Promise.all([
    handleContentTranslationWarmRequestedEvent(approved.event),
    handleContentTranslationWarmRequestedEvent(approved.event),
  ]);
  await handleContentTranslationWarmRequestedEvent(approved.event);
  const run = await readScopedLocalizationRecovery({ ...actor, id: approved.id });
  assert.equal(run.state, "succeeded", run.reason);
  assert.equal(run.requests, 1);
  assert.equal(fakeHttp.mock.callCount(), 1);
  assert.equal(await outbox.countDocuments(), before, "scoped completion does not enqueue readiness or other warm work");
  const records = await db.collection(MONGO_COLLECTIONS.contentTranslations).find().toArray();
  assert.equal(records.length, 2);
  const saved = records.find((row) => row.sourceVersion === selected.version);
  assert.equal(saved?.sourceRecordId, selected.sourceId);
  assert.equal(saved?.targetLanguage, "uk");
  assert.deepEqual(saved?.translatedContent, translatedContent);
  assert.equal(records.find((row) => row.sourceVersion === previousVersion.sourceVersion)?.stale, false);

  const invalid = await insertBlog("invalid-output");
  const invalidRun = await approve(invalid);
  responseText = JSON.stringify({ title: translatedContent.title });
  await handleContentTranslationWarmRequestedEvent(invalidRun.event);
  await handleContentTranslationWarmRequestedEvent(invalidRun.event);
  const failed = await readScopedLocalizationRecovery({ ...actor, id: invalidRun.id });
  assert.equal(failed.state, "failed");
  assert.equal(failed.requests, 1);
  assert.equal(fakeHttp.mock.callCount(), 2);
  assert.equal(await db.collection(MONGO_COLLECTIONS.contentTranslations).countDocuments({ sourceRecordId: invalid.sourceId }), 0);
});
