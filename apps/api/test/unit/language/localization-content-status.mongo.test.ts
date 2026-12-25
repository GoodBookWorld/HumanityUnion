import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";

import { CONTENT_TRANSLATION_WARM_REQUESTED } from "@hu/types";
import { MongoMemoryServer } from "mongodb-memory-server-core";

import { CATALOGUE_EVENTS } from "../../../src/infrastructure/events/catalogue-events.js";
import { lockExplicitIsolatedMongoTestConfig } from "../../../src/infrastructure/mongodb/explicit-isolated-mongo-test.js";
import { MONGO_COLLECTIONS } from "../../../src/infrastructure/mongodb/mongo-collections.js";
import {
  connectMongoClient,
  disconnectMongoClient,
} from "../../../src/infrastructure/mongodb/mongo-connection.js";
import { getMongoDatabase } from "../../../src/infrastructure/mongodb/mongo-database.js";
import { buildBlogPostTranslatableSource } from "../../../src/modules/language/content-translation-blog-source.js";
import { emptyPendingDomains } from "../../../src/modules/language/language-localization-activation/language-activation-job.domains.js";
import { saveLanguageActivationJob } from "../../../src/modules/language/language-localization-activation/language-activation-job.repository.js";
import { createLanguageRegistryRecord } from "../../../src/modules/language/language-registry/language-registry.repository.js";
import { setLanguageRegistryAdminAssertOverrideForTests } from "../../../src/modules/language/language-registry/language-registry.service.js";
import { readAdminLocalizationContentStatus } from "../../../src/modules/language/localization-content-status.service.js";
import { upsertContentTranslationMongo } from "../../../src/modules/language/persistence/content-translation.mongo.repository.js";
import { setPublishedLocalizationPersistenceModeForTests } from "../../../src/modules/language/published-localized-presentation/persistence/repository.js";

test("measures persisted activation, exact-locale PLP work and live sources without writes or outbound requests", async () => {
  const server = await MongoMemoryServer.create({ instance: { ip: "127.0.0.1" } });
  const originalFetch = globalThis.fetch;
  const originalFreeze = process.env.CONTENT_TRANSLATION_FROZEN;
  try {
    process.env.NODE_TEST_ENV = "true";
    process.env.CONTENT_TRANSLATION_FROZEN = "false";
    lockExplicitIsolatedMongoTestConfig({
      uri: server.getUri(),
      database: `hu_test_content_status_${randomBytes(4).toString("hex")}`,
    });
    await connectMongoClient();
    setPublishedLocalizationPersistenceModeForTests("mongo");
    await createLanguageRegistryRecord({
      locale: "en",
      englishName: "English",
      nativeName: "English",
      enabled: true,
      textDirection: "ltr",
    });
    const language = await createLanguageRegistryRecord({
      locale: "uk",
      languageCode: "uk",
      englishName: "Ukrainian",
      nativeName: "Українська",
      enabled: true,
      contentTranslationEnabled: true,
      textDirection: "ltr",
    });
    const now = new Date().toISOString();
    const domains = emptyPendingDomains();
    await saveLanguageActivationJob({
      jobId: "test-activation",
      languageId: language.languageId,
      locale: language.locale,
      status: "running",
      generation: 1,
      domains: { ...domains, ct: { ...domains.ct, remainingWorkItems: 31 } },
      lastError: null,
      diagnosticSummary: null,
      createdAt: now,
      updatedAt: now,
      startedAt: now,
      completedAt: null,
      createdByParticipantId: null,
      seoIndexingEnabledSnapshot: false,
      searchEnabledSnapshot: false,
    });
    const db = getMongoDatabase();
    const blog = {
      title: "Community planning",
      excerpt: "Public meeting on a new park",
      content: "<p>Community members reviewed the plans for the new park.</p>",
      updatedAt: now,
      publishedAt: now,
      publishedVersion: 1,
      originalLanguage: "en",
      authorParticipantId: "private-fixture-author",
      status: "published",
    };
    const blogIds = ["already-satisfied", "missing", "potential", "removed"];
    await db.collection(MONGO_COLLECTIONS.blogPosts).insertMany(
      blogIds.map((postId) => ({
        ...blog,
        postId,
        administrativelyBlocked: postId === "removed",
      })),
    );
    const blogs = blogIds.map((postId) => buildBlogPostTranslatableSource({ ...blog, postId }));
    await upsertContentTranslationMongo({
      translationId: "translated-blog",
      sourceKind: "blog_post",
      sourceRecordId: "already-satisfied",
      sourceVersion: blogs[0]!.sourceVersion,
      sourceLanguage: "en",
      targetLanguage: "uk",
      translatedContent: {
        title: "Планування громади",
        excerpt: "Громадська зустріч щодо нового парку",
        content: "<p>Члени громади розглянули плани нового парку.</p>",
      },
      translationProvider: "gemini",
      translationKind: "machine",
      createdAt: now,
      updatedAt: now,
      stale: false,
      freshness: "current",
    });
    await db.collection(MONGO_COLLECTIONS.outbox).insertMany(
      blogs
        .filter((source) => source.sourceRecordId !== "potential")
        .map((source) => ({
          eventId: `failed-${source.sourceRecordId}`,
          aggregateType: "ContentTranslationSource",
          aggregateId: `blog_post::${source.sourceRecordId}`,
          eventName: CATALOGUE_EVENTS.contentTranslationWarmRequested,
          status: "failed",
          createdAt: now,
          failedAt: now,
          lastError: "provider detail not for display",
          envelope: JSON.stringify({
            payload: {
              commandName: CONTENT_TRANSLATION_WARM_REQUESTED,
              sourceKind: "blog_post",
              sourceRecordId: source.sourceRecordId,
              sourceVersion: source.sourceVersion,
              targetLocales: ["uk"],
            },
          }),
        })),
    );
    await db.collection(MONGO_COLLECTIONS.plpAutoBuildWork).insertMany([
      {
        workKey: "uk-trusted-media",
        locale: "uk",
        entityType: "civic_media_trusted",
        entityId: "suspilne",
        canonicalVersion: "historical-version",
        status: "failed",
        lastError: "provider detail not for display",
      },
      {
        workKey: "other-locale",
        locale: "de",
        entityType: "civic_media_trusted",
        entityId: "bbc",
        canonicalVersion: "foreign-version",
        status: "running",
      },
    ]);
    const snapshot = async () => {
      const collections = await db.listCollections({}, { nameOnly: true }).toArray();
      return Promise.all(
        collections
          .map(({ name }) => name)
          .sort()
          .map(async (name) => [name, await db.collection(name).find().sort({ _id: 1 }).toArray()]),
      );
    };
    const before = await snapshot();
    setLanguageRegistryAdminAssertOverrideForTests(async (userId) => ({
      userId,
      participantId: "admin-participant",
    }));
    let outbound = 0;
    globalThis.fetch = async () => {
      outbound += 1;
      throw new Error("Status must not make provider or other HTTP calls.");
    };

    const pages = [];
    let cursor: string | undefined;
    do {
      const page = await readAdminLocalizationContentStatus({
        actorUserId: "admin",
        languageId: language.languageId,
        cursor,
      });
      pages.push(page);
      assert.equal(page.activation.status, "running");
      assert.equal(page.activation.reconciliation, "requires_more_evidence");
      assert.ok(pages.length <= 20, "bounded fixture pages must advance to exhaustion");
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    const entries = pages.flatMap((page) => page.entries);
    assert.ok(
      entries.some(
        (entry) =>
          entry.owner === "plp" &&
          entry.sourceId === "suspilne" &&
          entry.state === "gap" &&
          entry.version &&
          entry.schemaVersion,
      ),
    );
    assert.ok(
      entries.some((entry) => entry.state === "obsolete" && entry.version === "historical-version"),
    );
    assert.ok(
      entries.some(
        (entry) => entry.sourceId === "already-satisfied" && entry.state === "satisfied",
      ),
    );
    assert.ok(
      entries.some(
        (entry) =>
          entry.sourceId === "missing" &&
          entry.state === "gap" &&
          entry.version === blogs[1]!.sourceVersion,
      ),
    );
    assert.ok(
      entries.some((entry) => entry.sourceId === "potential" && entry.state === "gap" &&
        entry.reason === "ct_exact_missing_translation_ready"),
    );
    assert.ok(entries.some((entry) => entry.sourceId === "removed" && entry.state === "obsolete"));
    assert.ok(!entries.some((entry) => entry.state === "running"));
    assert.doesNotMatch(
      JSON.stringify(pages),
      /foreign-version|remainingWorkItems|provider detail|private-fixture-author|Community planning/,
    );
    assert.equal(outbound, 0);
    assert.deepEqual(await snapshot(), before);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalFreeze === undefined) delete process.env.CONTENT_TRANSLATION_FROZEN;
    else process.env.CONTENT_TRANSLATION_FROZEN = originalFreeze;
    setLanguageRegistryAdminAssertOverrideForTests(null);
    await disconnectMongoClient();
    await server.stop();
  }
});
