import "./scoped-localization-recovery-ct-universal-env.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";

import { CONTENT_TRANSLATION_WARM_REQUESTED } from "@hu/types";
import { MongoMemoryReplSet } from "mongodb-memory-server-core";

import { CATALOGUE_EVENTS } from "../../../src/infrastructure/events/catalogue-events.js";
import { bootstrapContentTranslationOperatorPersistence } from "../../../src/infrastructure/mongodb/bootstrap-content-translation-operator-persistence.js";
import { lockExplicitIsolatedMongoTestConfig } from "../../../src/infrastructure/mongodb/explicit-isolated-mongo-test.js";
import { MONGO_COLLECTIONS as C } from "../../../src/infrastructure/mongodb/mongo-collections.js";
import { connectMongoClient, disconnectMongoClient } from "../../../src/infrastructure/mongodb/mongo-connection.js";
import { getMongoDatabase } from "../../../src/infrastructure/mongodb/mongo-database.js";
import { TRUSTED_MEDIA_RESOURCES } from "../../../src/modules/civic-media-center/content/trusted-media.js";
import { buildBlogPostTranslatableSource } from "../../../src/modules/language/content-translation-blog-source.js";
import {
  buildCivicMediaTranslatableSource,
  CIVIC_MEDIA_RECORD_ID,
  loadCollectiveDecisionTranslationSource,
} from "../../../src/modules/language/content-translation-civic-loaders.js";
import { setPublishedLocalizationPersistenceModeForTests } from "../../../src/modules/language/published-localized-presentation/persistence/repository.js";
import { buildInitiativeTranslatableSource } from "../../../src/modules/language/content-translation.service.js";
import { createLanguageRegistryRecord } from "../../../src/modules/language/language-registry/language-registry.repository.js";
import { setLanguageRegistryAdminAssertOverrideForTests } from "../../../src/modules/language/language-registry/language-registry.service.js";
import { loadNoSeedCivicMediaTranslationSource } from "../../../src/modules/language/language-localization-activation/activation-status-ct-sources.js";
import { ctContentStatusReader } from "../../../src/modules/language/localization-content-status-ct.js";
import { readAdminLocalizationContentStatus } from "../../../src/modules/language/localization-content-status.service.js";
import { projectTrustedMediaResources } from "../../../src/modules/media-resources/media-resource.projections.js";
import { fromMediaResourceMongoDocument } from "../../../src/modules/media-resources/persistence/media-resource.mongo-document.js";
import { upsertContentTranslationMongo } from "../../../src/modules/language/persistence/content-translation.mongo.repository.js";
import { inspectScopedCtRecovery } from "../../../src/modules/language/scoped-localization-recovery-ct.js";
import { previewScopedLocalizationRecovery } from "../../../src/modules/language/scoped-localization-recovery.service.js";
import { activationStatusReconciliation } from "../../../src/modules/language/language-localization-activation/activation-status-reconciliation.js";
import { emptyPendingDomains } from "../../../src/modules/language/language-localization-activation/language-activation-job.domains.js";
import { saveLanguageActivationJob } from "../../../src/modules/language/language-localization-activation/language-activation-job.repository.js";

function mediaDoc(resource: (typeof TRUSTED_MEDIA_RESOURCES)[number], extra: Record<string, unknown> = {}) {
  const hasCountry = Boolean(resource.countryCode?.trim());
  return {
    id: resource.id,
    resourceType: "TRUSTED_MEDIA",
    scopeType: hasCountry ? "COUNTRY" : "WORLD",
    countryCode: hasCountry ? resource.countryCode!.toUpperCase() : null,
    name: resource.name,
    logoLabel: resource.logoLabel,
    logoUrl: resource.logoUrl ?? null,
    websiteUrl: resource.websiteUrl,
    categoryId: resource.categoryId,
    description: resource.explanation,
    secondaryText: resource.country,
    active: true,
    sortOrder: resource.sortOrder,
    createdAt: "2026-06-27T00:00:00.000Z",
    updatedAt: "2026-06-27T00:00:00.000Z",
    ...extra,
  };
}

test("recovery candidates, Civic Media no-seed evidence, and missing current translations stay exact", async (t) => {
  const mongo = await MongoMemoryReplSet.create({
    replSet: { count: 1, storageEngine: "wiredTiger" },
    instanceOpts: [{ ip: "127.0.0.1" }],
  });
  const previous = {
    NODE_TEST_ENV: process.env.NODE_TEST_ENV,
    CONTENT_TRANSLATION_PERSISTENCE: process.env.CONTENT_TRANSLATION_PERSISTENCE,
    CONTENT_TRANSLATION_FROZEN: process.env.CONTENT_TRANSLATION_FROZEN,
    HU_SCOPED_LOCALIZATION_RECOVERY: process.env.HU_SCOPED_LOCALIZATION_RECOVERY,
    HU_ACTIVATION_STATUS_RECONCILIATION: process.env.HU_ACTIVATION_STATUS_RECONCILIATION,
    HU_WEB_UI_CATALOG_WRITE_MODE: process.env.HU_WEB_UI_CATALOG_WRITE_MODE,
  };
  process.env.NODE_TEST_ENV = "true";
  process.env.CONTENT_TRANSLATION_PERSISTENCE = "mongo";
  process.env.CONTENT_TRANSLATION_FROZEN = "false";
  process.env.HU_WEB_UI_CATALOG_WRITE_MODE = "guarded";
  delete process.env.HU_SCOPED_LOCALIZATION_RECOVERY;
  delete process.env.HU_ACTIVATION_STATUS_RECONCILIATION;
  t.after(async () => {
    setLanguageRegistryAdminAssertOverrideForTests(null);
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    try { await disconnectMongoClient(); } finally { await mongo.stop(); }
  });
  lockExplicitIsolatedMongoTestConfig({
    database: `hu_test_recovery_08c3c_${randomUUID().slice(0, 8)}`,
    uri: mongo.getUri(),
  });
  await connectMongoClient();
  setPublishedLocalizationPersistenceModeForTests("mongo");
  setLanguageRegistryAdminAssertOverrideForTests(async (userId) => ({ userId, participantId: "admin-participant" }));
  const db = getMongoDatabase();
  const now = new Date().toISOString();
  await createLanguageRegistryRecord({
    locale: "en", englishName: "English", nativeName: "English", languageCode: "en",
    enabled: true, textDirection: "ltr",
  });
  const language = await createLanguageRegistryRecord({
    locale: "de", englishName: "German", nativeName: "Deutsch", languageCode: "de",
    enabled: true, contentTranslationEnabled: true, textDirection: "ltr",
  });
  const domains = emptyPendingDomains();
  await saveLanguageActivationJob({
    jobId: "activation-de", languageId: language.languageId, locale: "de", status: "running",
    generation: 1, domains, lastError: null, diagnosticSummary: null,
    createdAt: now, updatedAt: now, startedAt: now, completedAt: null,
    createdByParticipantId: null, seoIndexingEnabledSnapshot: false, searchEnabledSnapshot: false,
  });

  const omitted = new Set(["suspilne", "european-pravda"]);
  await db.collection(C.mediaResources).insertMany([
    ...TRUSTED_MEDIA_RESOURCES.filter(({ id }) => !omitted.has(id)).map((resource) => mediaDoc(resource)),
    {
      id: "trusted-same-name-a", resourceType: "TRUSTED_MEDIA", scopeType: "COUNTRY", countryCode: "UA",
      name: "Shared Name", logoLabel: "A", logoUrl: null, websiteUrl: "https://example.test/a",
      categoryId: "investigative-nonprofit", description: "First shared-name explanation.",
      secondaryText: "Ukraine", active: true, sortOrder: 100,
      createdAt: now, updatedAt: now,
    },
    {
      id: "trusted-same-name-b", resourceType: "TRUSTED_MEDIA", scopeType: "COUNTRY", countryCode: "UA",
      name: "Shared Name", logoLabel: "B", logoUrl: null, websiteUrl: "https://example.test/b",
      categoryId: "investigative-nonprofit", description: "Second shared-name explanation.",
      secondaryText: "Ukraine", active: true, sortOrder: 100,
      createdAt: now, updatedAt: now,
    },
  ]);
  await db.collection(C.mediaResourceTombstones).insertOne({
    resourceType: "TRUSTED_MEDIA", id: "european-pravda", deletedAt: now, deletedByParticipantId: "admin",
  });

  const snapshot = async () => ({
    media: await db.collection(C.mediaResources).find().sort({ id: 1 }).toArray(),
    tombstones: await db.collection(C.mediaResourceTombstones).find().sort({ id: 1 }).toArray(),
    translations: await db.collection(C.contentTranslations).countDocuments(),
    outbox: await db.collection(C.outbox).countDocuments(),
  });
  const beforeCivic = await snapshot();
  const civicSource = await loadNoSeedCivicMediaTranslationSource();
  assert.ok(civicSource);
  const persisted = (await db.collection(C.mediaResources).find({ resourceType: "TRUSTED_MEDIA", active: true }).toArray())
    .map((row) => fromMediaResourceMongoDocument(row as never));
  const expected = buildCivicMediaTranslatableSource(projectTrustedMediaResources(persisted));
  assert.equal(civicSource.sourceVersion, expected.sourceVersion);
  const explanations = JSON.parse(civicSource.fields.trustedMediaExplanations ?? "[]") as Array<{ id: string }>;
  const explanationIds = explanations.map(({ id }) => id);
  assert.ok(explanationIds.includes("trusted-same-name-a"));
  assert.ok(explanationIds.includes("trusted-same-name-b"));
  assert.ok(explanationIds.indexOf("trusted-same-name-a") < explanationIds.indexOf("trusted-same-name-b"));
  assert.equal(explanationIds.includes("suspilne"), false);
  assert.equal(explanationIds.includes("european-pravda"), false);
  const civicInspect = await ctContentStatusReader.inspect("de", { kind: "civic_media", sourceId: CIVIC_MEDIA_RECORD_ID });
  assert.equal(civicInspect.state, "gap");
  assert.equal(civicInspect.version, civicSource.sourceVersion);
  assert.deepEqual(await snapshot(), beforeCivic);

  const initiative = {
    initiativeId: "initiative-stale-1", stewardId: "steward-1",
    createdAt: now, updatedAt: now,
    title: "Community garden", description: "Residents will plant a shared public garden.",
    status: "proposal", lifecyclePhase: "projected", visibility: { policy: "public" },
    metadata: { category: "Community", tags: [], region: "Test", language: "en", communitySlug: "test", activityArea: "Environment" },
    revisions: [], contributions: [], timeline: [],
  };
  await db.collection(C.initiatives).insertOne({ _id: initiative.initiativeId, ...initiative });
  const decision = {
    decisionId: "decision-missing-1", initiativeId: initiative.initiativeId, decisionSessionId: "session-1",
    stewardId: "steward-1", sequenceNumber: 1, participationScope: "community", status: "opened",
    question: "Approve the community garden?", openedAt: now,
    closesAt: new Date(Date.now() + 86_400_000).toISOString(),
    createdAt: now, updatedAt: now,
    structuredContent: {
      title: "Garden decision", decisionSummary: "Residents approved the garden.",
      approvedActions: ["Plant beds"], rejectedAlternatives: ["Delay"], responsibleRoles: ["Steward"],
      implementationPriorities: ["Soil"], implementationTimeline: "Spring",
      decisionRationale: "Public benefit", decisionRisks: ["Weather"], successCriteria: ["Harvest"],
      requiredResources: ["Seeds"], supportingReferences: ["Session notes"], votingOutcomeSummary: "Supported",
    },
  };
  await db.collection(C.initiativeCollectiveDecisions).insertOne({ _id: decision.decisionId, ...decision });
  await bootstrapContentTranslationOperatorPersistence({ kinds: ["initiative", "collective_decision"] });
  const initiativeSource = buildInitiativeTranslatableSource(initiative as never);
  const decisionSource = await loadCollectiveDecisionTranslationSource(decision.decisionId);
  assert.ok(decisionSource);
  await upsertContentTranslationMongo({
    translationId: "initiative-stale", sourceKind: "initiative", sourceRecordId: initiative.initiativeId,
    sourceVersion: initiativeSource.sourceVersion, sourceLanguage: "en", targetLanguage: "de",
    translatedContent: { title: "Gemeinschaftsgarten", description: "Bewohner pflanzen einen Garten." },
    translationProvider: "gemini", translationKind: "machine",
    createdAt: now, updatedAt: now, stale: false, freshness: "current",
    localizationInputVersion: "stale-input-version",
  });

  const blogTemplate = {
    title: "Community meeting", excerpt: "Residents reviewed the park plans.",
    content: "<p>Community members reviewed the plans for the new park.</p>",
    updatedAt: now, publishedAt: now, publishedVersion: 1,
    originalLanguage: "en", authorParticipantId: null, status: "published" as const,
  };
  const blogs = ["blog-missing-history", "blog-missing-old-row", "blog-missing-old-attempt", "blog-missing-none"]
    .map((postId) => ({ ...blogTemplate, postId, slug: postId }));
  await db.collection(C.blogPosts).insertMany(blogs);
  const blogSources = blogs.map((blog) => buildBlogPostTranslatableSource(blog));
  await upsertContentTranslationMongo({
    translationId: "blog-old-row", sourceKind: "blog_post", sourceRecordId: "blog-missing-old-row",
    sourceVersion: "v-old-blog-row", sourceLanguage: "en", targetLanguage: "de",
    translatedContent: { title: "Treffen", excerpt: "Parkplaene", content: "<p>Die Plaene wurden geprueft.</p>" },
    translationProvider: "gemini", translationKind: "machine",
    createdAt: now, updatedAt: now, stale: true, freshness: "stale",
  });
  const invalidBlog = {
    ...blogTemplate, postId: "blog-invalid-1", slug: "blog-invalid-1",
  };
  await db.collection(C.blogPosts).insertOne(invalidBlog);
  const invalidBlogSource = buildBlogPostTranslatableSource(invalidBlog);
  await upsertContentTranslationMongo({
    translationId: "blog-invalid", sourceKind: "blog_post", sourceRecordId: invalidBlog.postId,
    sourceVersion: invalidBlogSource.sourceVersion, sourceLanguage: "en", targetLanguage: "de",
    translatedContent: {
      title: invalidBlog.title, excerpt: invalidBlog.excerpt, content: invalidBlog.content,
    },
    translationProvider: "gemini", translationKind: "machine",
    createdAt: now, updatedAt: now, stale: false, freshness: "current",
  });

  const extraDecisions = ["decision-missing-old-row", "decision-missing-none"].map((decisionId, index) => ({
    ...decision, decisionId, sequenceNumber: index + 2,
    question: `Approve the community garden ${index + 2}?`,
  }));
  await db.collection(C.initiativeCollectiveDecisions).insertMany(
    extraDecisions.map((row) => ({ _id: row.decisionId, ...row })),
  );
  await bootstrapContentTranslationOperatorPersistence({ kinds: ["collective_decision"] });
  await upsertContentTranslationMongo({
    translationId: "decision-old-row", sourceKind: "collective_decision", sourceRecordId: "decision-missing-old-row",
    sourceVersion: "v-old-decision-row", sourceLanguage: "en", targetLanguage: "de",
    translatedContent: { question: "Garten genehmigen?", outcomeSummary: "Ja", transparencyNote: "Oeffentlich" },
    translationProvider: "gemini", translationKind: "machine",
    createdAt: now, updatedAt: now, stale: true, freshness: "stale",
  });
  const decisionSources = await Promise.all(
    [decision.decisionId, ...extraDecisions.map(({ decisionId }) => decisionId)]
      .map((decisionId) => loadCollectiveDecisionTranslationSource(decisionId)),
  );
  assert.ok(decisionSources.every(Boolean));

  const failedAttempt = (
    eventId: string, kind: string, sourceId: string, sourceVersion: string,
  ) => ({
    eventId, aggregateType: "ContentTranslationSource",
    aggregateId: `${kind}::${sourceId}`, eventName: CATALOGUE_EVENTS.contentTranslationWarmRequested,
    status: "failed" as const, createdAt: now, failedAt: now, lastError: "provider detail not for display",
    envelope: JSON.stringify({ payload: {
      commandName: CONTENT_TRANSLATION_WARM_REQUESTED, sourceKind: kind,
      sourceRecordId: sourceId, sourceVersion, targetLocales: ["de"],
    } }),
  });
  await db.collection(C.outbox).insertMany([
    failedAttempt("failed-blog-history", "blog_post", "blog-missing-history", "v-old-blog"),
    failedAttempt("failed-blog-old-attempt", "blog_post", "blog-missing-old-attempt", "v-old-blog-attempt"),
    failedAttempt("failed-decision-old", "collective_decision", decision.decisionId, "v-old-decision"),
    failedAttempt("failed-decision-old-row", "collective_decision", "decision-missing-old-row", "v-old-decision-row"),
    ...Array.from({ length: 30 }, (_, index) => ({
      eventId: `failed-unrelated-${String(index).padStart(2, "0")}`,
      aggregateType: "ContentTranslationSource",
      aggregateId: `blog_post::unrelated-${index}`,
      eventName: CATALOGUE_EVENTS.contentTranslationWarmRequested,
      status: "failed" as const, createdAt: now, failedAt: now, lastError: "historical",
      envelope: JSON.stringify({ payload: {
        commandName: CONTENT_TRANSLATION_WARM_REQUESTED, sourceKind: "blog_post",
        sourceRecordId: `unrelated-${index}`, sourceVersion: "v-old", targetLocales: ["de"],
      } }),
    })),
  ]);

  for (const source of blogSources) {
    const inspected = await ctContentStatusReader.inspect("de", { kind: "blog_post", sourceId: source.sourceRecordId });
    assert.equal(inspected.state, "gap", source.sourceRecordId);
    assert.equal(inspected.version, source.sourceVersion);
    assert.equal((await inspectScopedCtRecovery({
      owner: "ct", kind: "blog_post", locale: "de", sourceId: source.sourceRecordId, version: source.sourceVersion,
    })).classification, "create_missing");
  }
  assert.equal((await ctContentStatusReader.inspect("de", { kind: "blog_post", sourceId: invalidBlog.postId })).reason,
    "ct_exact_invalid_translation");
  for (const source of decisionSources) {
    const inspected = await ctContentStatusReader.inspect("de", {
      kind: "collective_decision", sourceId: source!.sourceRecordId,
    });
    assert.equal(inspected.state, "gap", source!.sourceRecordId);
    assert.equal(inspected.version, source!.sourceVersion);
  }
  assert.equal((await ctContentStatusReader.inspect("de", { kind: "initiative", sourceId: initiative.initiativeId })).reason,
    "ct_exact_stale_translation");

  const pages = [];
  let cursor: string | undefined;
  do {
    const page = await readAdminLocalizationContentStatus({
      actorUserId: "admin", languageId: language.languageId, cursor, refresh: pages.length ? undefined : "1",
    });
    pages.push(page);
    cursor = page.nextCursor ?? undefined;
    assert.ok(pages.length <= 30);
  } while (cursor);
  const entries = pages.flatMap((page) => page.entries);
  const candidate = (sourceId: string) =>
    entries.find((entry) => entry.sourceId === sourceId && entry.state === "gap");
  assert.equal(candidate(initiative.initiativeId)?.recoveryCandidate, true);
  for (const source of blogSources) assert.equal(candidate(source.sourceRecordId)?.recoveryCandidate, true);
  assert.equal(candidate(invalidBlog.postId)?.recoveryCandidate, true);
  for (const source of decisionSources) assert.equal(candidate(source!.sourceRecordId)?.recoveryCandidate, true);
  assert.equal(candidate(CIVIC_MEDIA_RECORD_ID)?.recoveryCandidate, true);
  assert.ok(pages.some((page) => page.entries.some((entry) =>
    entry.sourceId === "blog-missing-history" && entry.recoveryCandidate)));
  assert.ok(entries.some((entry) => entry.owner === "plp" && entry.state === "gap" && entry.recoveryCandidate));
  assert.ok(pages.length > 1);

  const preview = await previewScopedLocalizationRecovery({
    actorUserId: "admin", languageId: language.languageId,
    identity: {
      owner: "ct", kind: "initiative", locale: "de",
      sourceId: initiative.initiativeId, version: initiativeSource.sourceVersion,
    },
  });
  assert.equal(preview.state, "unavailable");
  const reconciliation = await activationStatusReconciliation.preview({
    actorUserId: "admin", languageId: language.languageId,
  });
  assert.equal(reconciliation.state, "insufficient");
  assert.match(reconciliation.reason, /not enabled/);

  await db.collection(C.outbox).insertOne({
    eventId: "pending-initiative", aggregateType: "ContentTranslationSource",
    aggregateId: `initiative::${initiative.initiativeId}`,
    eventName: CATALOGUE_EVENTS.contentTranslationWarmRequested,
    status: "pending", createdAt: now,
    envelope: JSON.stringify({ payload: {
      commandName: CONTENT_TRANSLATION_WARM_REQUESTED, sourceKind: "initiative",
      sourceRecordId: initiative.initiativeId, sourceVersion: initiativeSource.sourceVersion, targetLocales: ["de"],
    } }),
  });
  const blockedPages = [];
  let blockedCursor: string | undefined;
  do {
    const page = await readAdminLocalizationContentStatus({
      actorUserId: "admin", languageId: language.languageId, cursor: blockedCursor,
      refresh: blockedPages.length ? undefined : "1",
    });
    blockedPages.push(page);
    blockedCursor = page.nextCursor ?? undefined;
    assert.ok(blockedPages.length <= 30);
  } while (blockedCursor);
  const blockedInitiative = blockedPages.flatMap((page) => page.entries)
    .find((entry) => entry.sourceId === initiative.initiativeId && entry.state === "gap");
  assert.ok(blockedInitiative);
  assert.equal(blockedInitiative.recoveryCandidate, undefined);
  assert.equal(await db.collection(C.mediaResources).countDocuments(), beforeCivic.media.length);
  assert.equal(await db.collection(C.mediaResources).countDocuments({
    id: { $in: ["suspilne", "european-pravda"] },
  }), 0);
  assert.equal(await db.collection(C.mediaResourceTombstones).countDocuments({ id: "european-pravda" }), 1);
  assert.equal((await loadNoSeedCivicMediaTranslationSource())?.sourceVersion, civicSource.sourceVersion);
});
