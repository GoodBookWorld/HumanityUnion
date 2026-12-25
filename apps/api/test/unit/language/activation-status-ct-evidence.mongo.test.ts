import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";

import { CONTENT_TRANSLATION_WARM_REQUESTED } from "@hu/types";
import { MongoMemoryReplSet } from "mongodb-memory-server-core";

import { CATALOGUE_EVENTS } from "../../../src/infrastructure/events/catalogue-events.js";
import { lockExplicitIsolatedMongoTestConfig } from "../../../src/infrastructure/mongodb/explicit-isolated-mongo-test.js";
import { MONGO_COLLECTIONS as C } from "../../../src/infrastructure/mongodb/mongo-collections.js";
import { connectMongoClient, disconnectMongoClient } from "../../../src/infrastructure/mongodb/mongo-connection.js";
import { getMongoDatabase } from "../../../src/infrastructure/mongodb/mongo-database.js";
import { runMongoTransaction } from "../../../src/infrastructure/mongodb/mongo-transaction.js";
import { TRUSTED_MEDIA_RESOURCES } from "../../../src/modules/civic-media-center/content/trusted-media.js";
import { buildBlogPostTranslatableSource } from "../../../src/modules/language/content-translation-blog-source.js";
import { buildCivicMediaTranslatableSource } from "../../../src/modules/language/content-translation-civic-loaders.js";
import { readActivationCtEvidence, readActivationCtEvidenceFromMongo } from "../../../src/modules/language/language-localization-activation/activation-status-ct-evidence.js";
import { buildLocalizationInputVersionFromConcepts, collectSourceTextLeaves } from "../../../src/modules/language/localization-input-contract.js";
import { buildTerminologyConceptFromSeed, TERMINOLOGY_GLOSSARY_SEED_DEFINITIONS } from "../../../src/modules/language/terminology-glossary/terminology-glossary.seed.js";

test("activation CT reads exact live coverage and fails closed on uncertain scope or activity", async () => {
  const server = await MongoMemoryReplSet.create({
    replSet: { count: 1, storageEngine: "wiredTiger" },
    instanceOpts: [{ ip: "127.0.0.1" }],
  });
  const originalFetch = globalThis.fetch;
  const oldTestEnv = process.env.NODE_TEST_ENV;
  const oldInitiatives = process.env.INITIATIVE_PERSISTENCE;
  try {
    process.env.NODE_TEST_ENV = "true";
    process.env.INITIATIVE_PERSISTENCE = "mongodb";
    lockExplicitIsolatedMongoTestConfig({
      uri: server.getUri(),
      database: `hu_test_activation_ct_${randomBytes(4).toString("hex")}`,
    });
    await connectMongoClient();
    globalThis.fetch = () => { throw new Error("Status must not use outbound fetch"); };
    const db = getMongoDatabase();
    const blogs = db.collection(C.blogPosts);
    const translations = db.collection(C.contentTranslations);
    const outbox = db.collection(C.outbox);
    const claims = db.collection(C.processedEvents);
    const tombstones = db.collection(C.mediaResourceTombstones);
    const read = () => readActivationCtEvidence("uk");
    const createdAt = "2026-01-01T00:00:00.000Z";
    const post = {
      postId: "public-a",
      title: "Public park",
      excerpt: "The public park proposal",
      content: "<p>Community members planned a public park at the meeting.</p>",
      updatedAt: createdAt, publishedAt: createdAt, publishedVersion: 1,
      originalLanguage: "en", authorParticipantId: "fixture", status: "published",
    };
    const blog = buildBlogPostTranslatableSource(post);
    const civic = buildCivicMediaTranslatableSource([]);
    const ct = (source: typeof blog | typeof civic) => ({
      sourceKind: source.sourceKind,
      sourceRecordId: source.sourceRecordId,
      sourceVersion: source.sourceVersion,
      sourceLanguage: source.sourceLanguage,
      targetLanguage: "uk",
      translationId: `${source.sourceRecordId}-uk`,
      translationProvider: "manual",
      translationKind: "human",
      freshness: "current",
      stale: false,
      translatedContent: source.fields,
      createdAt,
    });
    const event = (extra: Record<string, unknown> = {}) => ({
      eventId: "queued", status: "pending", createdAt, aggregateId: "blog_post::public-a",
      aggregateType: "ContentTranslationSource",
      eventName: CATALOGUE_EVENTS.contentTranslationWarmRequested,
      envelope: JSON.stringify({ payload: {
        commandName: CONTENT_TRANSLATION_WARM_REQUESTED,
        sourceKind: "blog_post", sourceRecordId: "public-a",
        sourceVersion: "v-historical", targetLocales: ["fr"],
        ...extra,
      } }),
    });

    await blogs.insertMany([
      { ...post },
      { ...post, postId: "blocked", administrativelyBlocked: true },
      { ...post, postId: "draft", status: "draft" },
      { ...post, postId: "future", publishedAt: "9999-01-01T00:00:00.000Z" },
    ]);
    await translations.insertMany([ct(blog), ct(civic)]);
    assert.equal((await read()).state, "complete", "persisted empty trusted-media bag proves the current Civic Media version");
    assert.equal(await db.collection(C.mediaResources).countDocuments(), 0, "status did not seed media");
    assert.equal(await db.collection(C.terminologyGlossary).countDocuments(), 0, "legacy CT did not seed terminology");
    await tombstones.insertMany(TRUSTED_MEDIA_RESOURCES.map(({ id }) => ({ resourceType: "TRUSTED_MEDIA", id })));
    await outbox.insertMany([
      { ...event({ targetLocales: ["uk"] }), eventId: "historical-fail", status: "failed" },
      { ...event({ targetLocales: ["uk"], sourceVersion: blog.sourceVersion }), eventId: "exact-old-fail", status: "failed" },
      event(),
      {
        ...event({ sourceKind: "public_news", sourceRecordId: "source-news", targetLocales: ["uk"] }),
        eventId: "source-original", aggregateId: "public_news::source-news",
      },
    ]);
    const complete = await read();
    assert.equal(complete.state, "complete", JSON.stringify(complete));
    assert.deepEqual(await read(), complete);
    await runMongoTransaction(async (session) => {
      await blogs.findOne({ postId: post.postId }, { session });
      await blogs.updateOne({ postId: post.postId }, { $set: { title: "Concurrent canonical edit" } });
      assert.equal((await read()).state, "gap");
      assert.deepEqual(await readActivationCtEvidence("uk", session), complete);
      return true;
    }, { readConcern: { level: "snapshot" }, writeConcern: { w: "majority" } });
    await blogs.updateOne({ postId: post.postId }, { $set: { title: post.title } });
    assert.equal((await readActivationCtEvidenceFromMongo(db, "uk", () => false)).state, "insufficient");

    const concepts = TERMINOLOGY_GLOSSARY_SEED_DEFINITIONS.map((definition) => buildTerminologyConceptFromSeed(definition));
    const { localizationInputVersion } = buildLocalizationInputVersionFromConcepts({
      sourceVersion: blog.sourceVersion, targetLocale: "uk", concepts, sourceText: collectSourceTextLeaves(blog.fields),
    });
    await translations.updateOne({ sourceRecordId: post.postId }, { $set: { localizationInputVersion } });
    assert.equal((await read()).state, "insufficient", "versioned rows need observed terminology inputs");
    const glossary = db.collection(C.terminologyGlossary);
    assert.equal(await glossary.countDocuments(), 0, "terminology proof did not seed defaults");
    await glossary.insertMany(concepts.map((concept) => ({ ...concept })));
    assert.equal((await read()).state, "complete");
    await translations.updateOne({ sourceRecordId: post.postId }, { $set: { localizationInputVersion: "obsolete-input" } });
    assert.equal((await read()).state, "gap", "terminology input drift invalidates otherwise current CT");
    await translations.updateOne({ sourceRecordId: post.postId }, { $unset: { localizationInputVersion: "" } });
    await glossary.deleteMany({});
    assert.deepEqual(await read(), complete);

    await outbox.updateOne({ eventId: "queued" }, { $set: { envelope: event({ targetLocales: undefined }).envelope } });
    assert.equal((await read()).state, "active", "broad historical-version queue blocks current translation");
    await outbox.updateOne({ eventId: "queued" }, { $set: { envelope: "{" } });
    assert.equal((await read()).state, "active", "unattributable queue blocks completion");
    await outbox.deleteOne({ eventId: "queued" });
    await claims.insertOne({ eventId: "claim-without-outbox", consumerId: "content-translation-warm-v1",
      status: "processing", claimedAt: new Date().toISOString() });
    assert.equal((await read()).state, "active", "unattributable recent processing claim blocks completion");
    await claims.deleteMany({});
    assert.deepEqual(await read(), complete);

    await translations.updateOne({ sourceRecordId: post.postId }, { $set: { translatedContent: { title: "Парк", excerpt: "Пропозиція" } } });
    assert.equal((await read()).state, "gap", "Search discovery coverage is not full reading coverage");
    await translations.updateOne({ sourceRecordId: post.postId }, { $set: { translatedContent: blog.fields } });
    await blogs.updateOne({ postId: post.postId }, { $set: { title: "Changed title" } });
    assert.equal((await read()).state, "gap", "translation at the historical source version is not current");
    const changed = buildBlogPostTranslatableSource({ ...post, title: "Changed title" });
    await translations.insertOne(ct(changed));
    const changedBasis = await read();
    assert.equal(changedBasis.state, "complete");
    assert.notEqual(changedBasis.basis, complete.basis, "same counts do not hide source version changes");
    await blogs.updateOne({ postId: post.postId }, { $set: { postId: "public-b" } });
    const renamed = buildBlogPostTranslatableSource({ ...post, postId: "public-b", title: "Changed title" });
    await translations.insertOne(ct(renamed));
    const renamedBasis = await read();
    assert.equal(renamedBasis.state, "complete");
    assert.notEqual(renamedBasis.basis, changedBasis.basis, "same version does not hide a changed identity");

    const withDurableScopes = () => readActivationCtEvidenceFromMongo(db, "uk", () => true);
    await db.collection(C.initiatives).insertOne({
      initiativeId: "public-parent", title: "Заголовок", description: "Опис", updatedAt: createdAt,
      lifecyclePhase: "projected", visibility: { policy: "public" }, metadata: { language: "uk" },
    });
    await db.collection(C.decisionSessions).insertOne({
      initiativeId: "private-parent", sessionId: "irrelevant", status: "published",
    });
    assert.equal((await withDurableScopes()).state, "complete", "required child scopes are provably empty");
    await db.collection(C.decisionSessions).insertOne({
      initiativeId: "public-parent", sessionId: "requires-current-live-adapter", status: "published",
    });
    const unmeasured = await withDurableScopes();
    assert.equal(unmeasured.state, "insufficient");
    assert.match(unmeasured.reason, /decision_session/);
    await db.collection(C.initiatives).deleteOne({ initiativeId: "public-parent" });
    assert.deepEqual(await read(), renamedBasis, "nonpublic child records do not affect status coverage");

    await outbox.insertMany(Array.from({ length: 129 }, (_, i) => ({ ...event(), eventId: `other-${i}` })));
    const truncated = await read();
    assert.equal(truncated.state, "insufficient");
    assert.match(truncated.reason, /work exceeds the verification limit/);
    await outbox.deleteMany({ eventId: { $regex: "^other-" } });
    await blogs.insertMany(Array.from({ length: 129 }, (_, i) => ({ ...post, postId: `overflow-${i}` })));
    assert.equal((await read()).state, "insufficient", "truncated discovery cannot prove coverage");
    await blogs.deleteMany({ postId: { $regex: "^overflow-" } });
    assert.deepEqual(await read(), renamedBasis);
    assert.equal(await db.collection(C.mediaResources).countDocuments(), 0);
    assert.equal(await db.collection(C.terminologyGlossary).countDocuments(), 0);
    assert.equal(await outbox.countDocuments(), 3);
    assert.equal(await translations.countDocuments(), 4);
  } finally {
    globalThis.fetch = originalFetch;
    await disconnectMongoClient();
    await server.stop();
    if (oldTestEnv === undefined) delete process.env.NODE_TEST_ENV;
    else process.env.NODE_TEST_ENV = oldTestEnv;
    if (oldInitiatives === undefined) delete process.env.INITIATIVE_PERSISTENCE;
    else process.env.INITIATIVE_PERSISTENCE = oldInitiatives;
  }
});
