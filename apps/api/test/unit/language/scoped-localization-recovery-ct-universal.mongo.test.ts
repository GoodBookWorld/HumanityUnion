import "./scoped-localization-recovery-ct-universal-env.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type { LocalizationRecoveryIdentity } from "@hu/types";
import { MongoMemoryReplSet } from "mongodb-memory-server-core";

import { deserializeDomainEventEnvelope } from "../../../src/infrastructure/events/event-serialization.js";
import { bootstrapContentTranslationOperatorPersistence } from "../../../src/infrastructure/mongodb/bootstrap-content-translation-operator-persistence.js";
import { lockExplicitIsolatedMongoTestConfig } from "../../../src/infrastructure/mongodb/explicit-isolated-mongo-test.js";
import { MONGO_COLLECTIONS as C } from "../../../src/infrastructure/mongodb/mongo-collections.js";
import { connectMongoClient, disconnectMongoClient } from "../../../src/infrastructure/mongodb/mongo-connection.js";
import { getMongoDatabase } from "../../../src/infrastructure/mongodb/mongo-database.js";
import { TRUSTED_MEDIA_RESOURCES } from "../../../src/modules/civic-media-center/content/trusted-media.js";
import { buildBlogPostTranslatableSource } from "../../../src/modules/language/content-translation-blog-source.js";
import { CIVIC_MEDIA_RECORD_ID } from "../../../src/modules/language/content-translation-civic-loaders.js";
import { planScopedCtRecovery, scopedCtWarmEventId } from "../../../src/modules/language/content-translation-scoped-recovery.js";
import { handleContentTranslationWarmRequestedEvent } from "../../../src/modules/language/content-translation-warm-consumer.js";
import { createLanguageRegistryRecord } from "../../../src/modules/language/language-registry/language-registry.repository.js";
import { setLanguageRegistryAdminAssertOverrideForTests } from "../../../src/modules/language/language-registry/language-registry.service.js";
import { loadNoSeedCivicMediaTranslationSource } from "../../../src/modules/language/language-localization-activation/activation-status-ct-sources.js";
import { ctContentStatusReader } from "../../../src/modules/language/localization-content-status-ct.js";
import { collectSourceTextLeaves, buildLocalizationInputVersionFromConcepts } from "../../../src/modules/language/localization-input-contract.js";
import { upsertContentTranslationMongo } from "../../../src/modules/language/persistence/content-translation.mongo.repository.js";
import { inspectScopedCtRecovery } from "../../../src/modules/language/scoped-localization-recovery-ct.js";
import {
  approveScopedLocalizationRecovery,
  previewScopedLocalizationRecovery,
  readScopedLocalizationRecovery,
} from "../../../src/modules/language/scoped-localization-recovery.service.js";
import {
  ensureTerminologyGlossarySeeded,
  listPersistedTerminologyConcepts,
} from "../../../src/modules/language/terminology-glossary/terminology-glossary.repository.js";
import { WEB_UI_GEMINI_PRICING_BASELINE } from "../../../src/modules/web-ui-message-packs/web-ui-gemini-pricing.js";

test("universal scoped CT recovery classifies supported kinds and never persists a partial repair", async (t) => {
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
    INITIATIVE_PERSISTENCE: "mongodb",
    DECISION_SESSION_PERSISTENCE: "mongodb",
    INITIATIVE_COLLECTIVE_DECISION_PERSISTENCE: "mongodb",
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
  lockExplicitIsolatedMongoTestConfig({ database: `hu_test_scoped_ct_u_${randomUUID().slice(0, 8)}`, uri: mongo.getUri() });
  await connectMongoClient();
  setLanguageRegistryAdminAssertOverrideForTests(async (userId) => ({ userId, participantId: "admin-participant" }));
  const db = getMongoDatabase();
  const now = new Date();
  await db.collection(C.webUiGeminiPricingPolicy).insertOne({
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
  await db.collection(C.mediaResourceTombstones).insertMany(
    TRUSTED_MEDIA_RESOURCES.map(({ id }) => ({ resourceType: "TRUSTED_MEDIA", id })),
  );
  const mediaBefore = await db.collection(C.mediaResources).countDocuments();

  const civicSource = await loadNoSeedCivicMediaTranslationSource();
  assert.ok(civicSource);
  assert.equal(civicSource.sourceRecordId, CIVIC_MEDIA_RECORD_ID);
  const listed = await ctContentStatusReader.listSources("uk", null, 50);
  assert.ok(listed.items.some((item) => item.kind === "civic_media" && item.sourceId === CIVIC_MEDIA_RECORD_ID) ||
    listed.nextCursor !== null);
  const civicInspect = await ctContentStatusReader.inspect("uk", { kind: "civic_media", sourceId: CIVIC_MEDIA_RECORD_ID });
  assert.notEqual(civicInspect.reason, "ct_source_unmeasured");
  assert.equal(await db.collection(C.mediaResources).countDocuments(), mediaBefore);

  const initiative = {
    initiativeId: "initiative-recovery-1", stewardId: "steward-1",
    createdAt: now.toISOString(), updatedAt: now.toISOString(),
    title: "Community garden", description: "Residents will plant a shared public garden.",
    status: "proposal", lifecyclePhase: "projected", visibility: { policy: "public" },
    metadata: { category: "Community", tags: [], region: "Test", language: "en", communitySlug: "test", activityArea: "Environment" },
    revisions: [], contributions: [], timeline: [],
  };
  await db.collection(C.initiatives).insertOne({ _id: initiative.initiativeId, ...initiative });
  const session = {
    sessionId: "session-recovery-1", initiativeId: initiative.initiativeId, initiativeVersion: 1,
    stewardId: "steward-1", title: "Garden decision session", purpose: "Choose the garden plan.",
    decisionQuestion: "Should the garden proceed?", status: "published",
    opensAt: now.toISOString(), closesAt: new Date(now.getTime() + 86_400_000).toISOString(),
    createdAt: now.toISOString(), updatedAt: now.toISOString(), publishedAt: now.toISOString(),
    structuredContent: {
      decisionContext: "The neighbourhood needs a shared garden.",
      objectives: ["Grow food"], options: ["Approve", "Decline"], supportingArguments: ["Public benefit"],
      risks: ["Maintenance"], dependencies: ["Land access"], requiredResources: ["Tools"],
      suggestedTimeline: "Spring", suggestedParticipants: ["Residents"],
      suggestedResponsibleRoles: ["Steward"], unresolvedQuestions: ["Water access"],
    },
  };
  await db.collection(C.decisionSessions).insertOne({ _id: session.sessionId, ...session });
  const decision = {
    decisionId: "decision-recovery-1", initiativeId: initiative.initiativeId, decisionSessionId: session.sessionId,
    stewardId: "steward-1", sequenceNumber: 1, participationScope: "community", status: "opened",
    question: "Approve the community garden?", openedAt: now.toISOString(),
    closesAt: new Date(now.getTime() + 86_400_000).toISOString(),
    createdAt: now.toISOString(), updatedAt: now.toISOString(),
    structuredContent: {
      title: "Garden decision", decisionSummary: "Residents approved the garden.",
      approvedActions: ["Plant beds"], rejectedAlternatives: ["Delay"], responsibleRoles: ["Steward"],
      implementationPriorities: ["Soil"], implementationTimeline: "Spring",
      decisionRationale: "Public benefit", decisionRisks: ["Weather"], successCriteria: ["Harvest"],
      requiredResources: ["Seeds"], supportingReferences: ["Session notes"], votingOutcomeSummary: "Supported",
    },
  };
  await db.collection(C.initiativeCollectiveDecisions).insertOne({ _id: decision.decisionId, ...decision });
  await bootstrapContentTranslationOperatorPersistence({
    kinds: ["initiative", "decision_session", "collective_decision"],
  });

  const { loadDecisionSessionTranslationSource, loadCollectiveDecisionTranslationSource } =
    await import("../../../src/modules/language/content-translation-civic-loaders.js");
  const { buildInitiativeTranslatableSource } =
    await import("../../../src/modules/language/content-translation.service.js");
  const initiativeSource = buildInitiativeTranslatableSource(initiative as never);
  const sessionSource = await loadDecisionSessionTranslationSource(session.sessionId);
  const decisionSource = await loadCollectiveDecisionTranslationSource(decision.decisionId);
  assert.ok(sessionSource && decisionSource);

  const identities = {
    blog: null as LocalizationRecoveryIdentity | null,
    initiative: {
      owner: "ct" as const, kind: "initiative", locale: "uk",
      sourceId: initiative.initiativeId, version: initiativeSource.sourceVersion,
    },
    session: {
      owner: "ct" as const, kind: "decision_session", locale: "uk",
      sourceId: session.sessionId, version: sessionSource.sourceVersion,
    },
    decision: {
      owner: "ct" as const, kind: "collective_decision", locale: "uk",
      sourceId: decision.decisionId, version: decisionSource.sourceVersion,
    },
    civic: {
      owner: "ct" as const, kind: "civic_media", locale: "uk",
      sourceId: CIVIC_MEDIA_RECORD_ID, version: civicSource.sourceVersion,
    },
  };

  const blog = {
    postId: "blog-recovery-1", slug: "blog-recovery-1", title: "Community meeting", excerpt: "Residents reviewed the park plans.",
    content: `<p>${"A long paragraph with enough words to require chunks. ".repeat(90)}</p>`,
    updatedAt: now.toISOString(), publishedAt: now.toISOString(), publishedVersion: 1,
    originalLanguage: "en", authorParticipantId: null, status: "published",
  };
  await db.collection(C.blogPosts).insertOne(blog);
  identities.blog = {
    owner: "ct", kind: "blog_post", locale: "uk", sourceId: blog.postId,
    version: buildBlogPostTranslatableSource(blog).sourceVersion,
  };

  const concepts = await listPersistedTerminologyConcepts();
  const staleInput = "stale-input-version";
  await upsertContentTranslationMongo({
    translationId: "initiative-stale", sourceKind: "initiative", sourceRecordId: initiative.initiativeId,
    sourceVersion: initiativeSource.sourceVersion, sourceLanguage: "en", targetLanguage: "uk",
    translatedContent: { title: "Громадський сад", description: "Мешканці посадять спільний сад." },
    translationProvider: "gemini", translationKind: "machine",
    createdAt: now.toISOString(), updatedAt: now.toISOString(), stale: false, freshness: "current",
    localizationInputVersion: staleInput,
  });
  await upsertContentTranslationMongo({
    translationId: "session-invalid", sourceKind: "decision_session", sourceRecordId: session.sessionId,
    sourceVersion: sessionSource.sourceVersion, sourceLanguage: "en", targetLanguage: "uk",
    translatedContent: {
      title: "Сесія", purpose: "Обрати план.", decisionQuestion: "Чи продовжувати?",
      structuredContent: '{"decisionContext":"truncated"',
    },
    translationProvider: "gemini", translationKind: "machine",
    createdAt: now.toISOString(), updatedAt: now.toISOString(), stale: false, freshness: "current",
    localizationInputVersion: buildLocalizationInputVersionFromConcepts({
      sourceVersion: sessionSource.sourceVersion, targetLocale: "uk", concepts,
      sourceText: collectSourceTextLeaves(sessionSource.fields),
    }).localizationInputVersion,
  });
  await upsertContentTranslationMongo({
    translationId: "civic-invalid", sourceKind: "civic_media", sourceRecordId: CIVIC_MEDIA_RECORD_ID,
    sourceVersion: civicSource.sourceVersion, sourceLanguage: "en", targetLanguage: "uk",
    translatedContent: { ...civicSource.fields, trustedMediaExplanations: '[{"id":"x"' },
    translationProvider: "gemini", translationKind: "machine",
    createdAt: now.toISOString(), updatedAt: now.toISOString(), stale: false, freshness: "current",
  });
  await upsertContentTranslationMongo({
    translationId: "human-row", sourceKind: "collective_decision", sourceRecordId: decision.decisionId,
    sourceVersion: decisionSource.sourceVersion, sourceLanguage: "en", targetLanguage: "uk",
    translatedContent: { ...decisionSource.fields, question: "Людський переклад питання" },
    translationProvider: "human", translationKind: "human",
    createdAt: now.toISOString(), updatedAt: now.toISOString(), stale: false, freshness: "current",
  });

  assert.equal((await inspectScopedCtRecovery(identities.blog!)).classification, "create_missing");
  assert.equal((await inspectScopedCtRecovery(identities.initiative)).classification, "refresh_stale");
  assert.equal((await inspectScopedCtRecovery(identities.session)).classification, "repair_invalid");
  assert.equal((await inspectScopedCtRecovery(identities.civic)).classification, "repair_invalid");
  assert.equal((await inspectScopedCtRecovery(identities.decision)).reason, "ct_human_translation_protected");
  assert.equal((await inspectScopedCtRecovery({ ...identities.blog!, sourceId: "missing-live-source" })).reason,
    "ct_source_version_unavailable");
  assert.equal((await ctContentStatusReader.inspect("uk", { kind: "initiative", sourceId: initiative.initiativeId })).reason,
    "ct_exact_stale_translation");
  assert.equal((await ctContentStatusReader.inspect("uk", { kind: "decision_session", sourceId: session.sessionId })).reason,
    "ct_exact_invalid_translation");
  assert.equal((await ctContentStatusReader.inspect("uk", { kind: "civic_media", sourceId: CIVIC_MEDIA_RECORD_ID })).reason,
    "ct_exact_invalid_translation");
  await db.collection(C.decisionSessions).insertOne({
    _id: "session-unhydrated", sessionId: "session-unhydrated", initiativeId: initiative.initiativeId,
    initiativeVersion: 1, stewardId: "steward-1", title: "Unhydrated session", purpose: "Stay unpublished to recovery.",
    decisionQuestion: "Can this be recovered?", status: "published",
    opensAt: now.toISOString(), closesAt: new Date(now.getTime() + 86_400_000).toISOString(),
    createdAt: now.toISOString(), updatedAt: now.toISOString(), publishedAt: now.toISOString(),
  });
  await db.collection(C.decisionSessions).insertOne({
    _id: "session-draft", sessionId: "session-draft", initiativeId: initiative.initiativeId,
    initiativeVersion: 1, stewardId: "steward-1", title: "Draft session", purpose: "Not public.",
    decisionQuestion: "Hidden?", status: "draft",
    opensAt: now.toISOString(), closesAt: new Date(now.getTime() + 86_400_000).toISOString(),
    createdAt: now.toISOString(), updatedAt: now.toISOString(),
  });
  assert.equal((await ctContentStatusReader.inspect("uk", { kind: "decision_session", sourceId: "session-unhydrated" })).reason,
    "ct_runtime_source_unavailable");
  assert.equal((await ctContentStatusReader.inspect("uk", { kind: "decision_session", sourceId: "session-draft" })).reason,
    "ct_source_not_applicable");
  assert.equal((await ctContentStatusReader.inspect("uk", { kind: "decision_session", sourceId: "session-missing" })).reason,
    "ct_live_source_unresolved");
  assert.equal((await inspectScopedCtRecovery({
    owner: "ct", kind: "decision_session", locale: "uk", sourceId: "session-unhydrated", version: "v-unhydrated",
  })).state, "excluded");

  let fetches = 0;
  let failSecondCount = 0;
  let duringFetch: (() => Promise<void>) | null = null;
  let mode: "ok" | "truncate" | "fail-second" | "malformed" | "timeout" = "ok";
  t.mock.method(globalThis, "fetch", async (_url: string, init?: RequestInit) => {
    fetches += 1;
    if (duringFetch) {
      const mutate = duringFetch;
      duringFetch = null;
      await mutate();
    }
    if (mode === "timeout") throw Object.assign(new Error("local timed out"), { name: "AbortError" });
    const body = JSON.parse(String(init?.body));
    const payload = JSON.parse(body.contents[0].parts[0].text) as Record<string, string>;
    if (mode === "truncate") {
      return Response.json({
        candidates: [{ finishReason: "MAX_TOKENS", content: { parts: [{ text: '{"title":"частково"' }] } }],
        usageMetadata: { promptTokenCount: 20, candidatesTokenCount: 8 },
      });
    }
    if (mode === "fail-second") {
      failSecondCount += 1;
    }
    if (mode === "fail-second" && failSecondCount > 1) {
      return Response.json({
        candidates: [{ finishReason: "STOP", content: { parts: [{ text: '{"missing":true}' }] } }],
        usageMetadata: { promptTokenCount: 20, candidatesTokenCount: 8 },
      });
    }
    const translated = Object.fromEntries(Object.entries(payload).map(([key, value]) => {
      if (mode === "malformed" && (value.trim().startsWith("{") || value.trim().startsWith("["))) {
        return [key, '{"broken":'];
      }
      if (value.trim().startsWith("{") || value.trim().startsWith("[")) {
        try {
          const parsed = JSON.parse(value) as unknown;
          const rewrite = (node: unknown): unknown => {
            if (typeof node === "string") return node.trim() ? `Переклад: ${node}` : node;
            if (Array.isArray(node)) return node.map(rewrite);
            if (node && typeof node === "object") {
              return Object.fromEntries(Object.entries(node).map(([child, item]) => [child, rewrite(item)]));
            }
            return node;
          };
          return [key, JSON.stringify(rewrite(parsed))];
        } catch {
          return [key, `Переклад ${key}`];
        }
      }
      return [key, key === "content" ? `<p>Переклад ${value.replace(/<[^>]+>/g, "").slice(0, 80)}</p>` : `Переклад ${value}`];
    }));
    return Response.json({
      candidates: [{ finishReason: "STOP", content: { parts: [{ text: JSON.stringify(translated) }] } }],
      usageMetadata: { promptTokenCount: 40, candidatesTokenCount: 18 },
    });
  });

  const preview = await previewScopedLocalizationRecovery({ ...actor, identity: identities.blog! });
  assert.equal(preview.state, "ready", preview.reason);
  assert.ok((preview.maxRequests ?? 0) >= 1);
  assert.equal(preview.estimatedRequests, preview.maxRequests);
  assert.ok(preview.pricingRevision);
  assert.ok(preview.executionExpiresAt);
  assert.ok(preview.expiresAt);
  assert.equal(preview.classification, "create_missing");
  assert.equal(preview.identity.sourceId, blog.postId);
  assert.equal(preview.identity.locale, "uk");
  assert.equal(preview.identity.version, identities.blog!.version);
  const approved = await approveScopedLocalizationRecovery({ ...actor, token: preview.token });
  const eventRow = await db.collection<{ envelope: string }>(C.outbox).findOne({ eventId: scopedCtWarmEventId(approved.id) });
  assert.ok(eventRow);
  await handleContentTranslationWarmRequestedEvent(deserializeDomainEventEnvelope(eventRow.envelope));
  const run = await readScopedLocalizationRecovery({ ...actor, id: approved.id });
  assert.equal(run.state, "succeeded", run.reason);
  assert.equal(run.requests, preview.maxRequests);
  assert.equal(fetches, preview.maxRequests);
  const saved = await db.collection(C.contentTranslations).findOne({
    sourceRecordId: blog.postId, sourceVersion: identities.blog!.version, targetLanguage: "uk",
  });
  assert.equal(saved?.translationKind, "machine");

  const invalidPreview = await previewScopedLocalizationRecovery({ ...actor, identity: identities.session });
  assert.equal(invalidPreview.state, "ready", invalidPreview.reason);
  mode = "malformed";
  const invalidApproved = await approveScopedLocalizationRecovery({ ...actor, token: invalidPreview.token });
  const invalidEvent = await db.collection<{ envelope: string }>(C.outbox).findOne({
    eventId: scopedCtWarmEventId(invalidApproved.id),
  });
  await handleContentTranslationWarmRequestedEvent(deserializeDomainEventEnvelope(invalidEvent!.envelope));
  const invalidRun = await readScopedLocalizationRecovery({ ...actor, id: invalidApproved.id });
  assert.equal(invalidRun.state, "failed");
  const preserved = await db.collection(C.contentTranslations).findOne({ translationId: "session-invalid" });
  assert.equal(preserved?.translatedContent.structuredContent, '{"decisionContext":"truncated"');

  mode = "truncate";
  const civicPreview = await previewScopedLocalizationRecovery({ ...actor, identity: identities.civic });
  assert.equal(civicPreview.state, "ready", civicPreview.reason);
  assert.equal(civicPreview.classification, "repair_invalid");
  const civicApproved = await approveScopedLocalizationRecovery({ ...actor, token: civicPreview.token });
  const civicEvent = await db.collection<{ envelope: string }>(C.outbox).findOne({
    eventId: scopedCtWarmEventId(civicApproved.id),
  });
  await handleContentTranslationWarmRequestedEvent(deserializeDomainEventEnvelope(civicEvent!.envelope));
  assert.equal((await readScopedLocalizationRecovery({ ...actor, id: civicApproved.id })).state, "failed");
  assert.equal((await db.collection(C.contentTranslations).findOne({ translationId: "civic-invalid" }))
    ?.translatedContent.trustedMediaExplanations, '[{"id":"x"');

  const missingCollective = {
    ...decision, decisionId: "decision-recovery-missing", question: "Should the missing garden proceed?",
  };
  await db.collection(C.initiativeCollectiveDecisions).insertOne({
    _id: missingCollective.decisionId, ...missingCollective,
  });
  await bootstrapContentTranslationOperatorPersistence({ kinds: ["collective_decision"] });
  const missingSource = await loadCollectiveDecisionTranslationSource(missingCollective.decisionId);
  assert.ok(missingSource);
  const missingIdentity = {
    owner: "ct" as const, kind: "collective_decision", locale: "uk",
    sourceId: missingCollective.decisionId, version: missingSource.sourceVersion,
  };
  assert.equal((await inspectScopedCtRecovery(missingIdentity)).classification, "create_missing");

  mode = "ok";
  const stalePreview = await previewScopedLocalizationRecovery({ ...actor, identity: identities.initiative });
  assert.equal(stalePreview.state, "ready", stalePreview.reason);
  const staleApproved = await approveScopedLocalizationRecovery({ ...actor, token: stalePreview.token });
  const staleEvent = await db.collection<{ envelope: string }>(C.outbox).findOne({
    eventId: scopedCtWarmEventId(staleApproved.id),
  });
  await handleContentTranslationWarmRequestedEvent(deserializeDomainEventEnvelope(staleEvent!.envelope));
  const staleRun = await readScopedLocalizationRecovery({ ...actor, id: staleApproved.id });
  assert.equal(staleRun.state, "succeeded", staleRun.reason);
  const refreshed = await db.collection(C.contentTranslations).findOne({ translationId: "initiative-stale" });
  assert.notEqual(refreshed?.localizationInputVersion, staleInput);
  assert.equal((await inspectScopedCtRecovery(identities.initiative)).classification, "no_action");
  assert.equal(await db.collection(C.mediaResources).countDocuments(), mediaBefore);

  const missingPreview = await previewScopedLocalizationRecovery({ ...actor, identity: missingIdentity });
  assert.equal(missingPreview.state, "ready", missingPreview.reason);
  const missingApproved = await approveScopedLocalizationRecovery({ ...actor, token: missingPreview.token });
  const missingEvent = await db.collection<{ envelope: string }>(C.outbox).findOne({
    eventId: scopedCtWarmEventId(missingApproved.id),
  });
  await handleContentTranslationWarmRequestedEvent(deserializeDomainEventEnvelope(missingEvent!.envelope));
  assert.equal((await readScopedLocalizationRecovery({ ...actor, id: missingApproved.id })).state, "succeeded");
  assert.equal((await inspectScopedCtRecovery(missingIdentity)).classification, "no_action");

  const unusable = {
    ...initiative, initiativeId: "initiative-unusable", title: "Unusable garden",
    description: "Residents still need a usable translation of this garden plan.",
  };
  await db.collection(C.initiatives).insertOne({ _id: unusable.initiativeId, ...unusable });
  await bootstrapContentTranslationOperatorPersistence({ kinds: ["initiative"] });
  const unusableSource = buildInitiativeTranslatableSource(unusable as never);
  await upsertContentTranslationMongo({
    translationId: "initiative-unusable", sourceKind: "initiative", sourceRecordId: unusable.initiativeId,
    sourceVersion: unusableSource.sourceVersion, sourceLanguage: "en", targetLanguage: "uk",
    translatedContent: { title: "Непридатний сад" },
    translationProvider: "gemini", translationKind: "machine",
    createdAt: now.toISOString(), updatedAt: now.toISOString(), stale: false, freshness: "current",
  });
  const unusableIdentity = {
    owner: "ct" as const, kind: "initiative", locale: "uk",
    sourceId: unusable.initiativeId, version: unusableSource.sourceVersion,
  };
  assert.equal((await inspectScopedCtRecovery(unusableIdentity)).classification, "repair_invalid");
  const unusablePreview = await previewScopedLocalizationRecovery({ ...actor, identity: unusableIdentity });
  assert.equal(unusablePreview.state, "ready", unusablePreview.reason);
  const unusableApproved = await approveScopedLocalizationRecovery({ ...actor, token: unusablePreview.token });
  const unusableEvent = await db.collection<{ envelope: string }>(C.outbox).findOne({
    eventId: scopedCtWarmEventId(unusableApproved.id),
  });
  await handleContentTranslationWarmRequestedEvent(deserializeDomainEventEnvelope(unusableEvent!.envelope));
  assert.equal((await readScopedLocalizationRecovery({ ...actor, id: unusableApproved.id })).state, "succeeded");
  assert.equal((await db.collection(C.contentTranslations).findOne({ translationId: "initiative-unusable" }))
    ?.translatedContent.description?.startsWith("Переклад"), true);

  mode = "ok";
  const civicRepair = await previewScopedLocalizationRecovery({ ...actor, identity: identities.civic });
  assert.equal(civicRepair.state, "ready", civicRepair.reason);
  const civicRepairApproved = await approveScopedLocalizationRecovery({ ...actor, token: civicRepair.token });
  const civicRepairEvent = await db.collection<{ envelope: string }>(C.outbox).findOne({
    eventId: scopedCtWarmEventId(civicRepairApproved.id),
  });
  await handleContentTranslationWarmRequestedEvent(deserializeDomainEventEnvelope(civicRepairEvent!.envelope));
  assert.equal((await readScopedLocalizationRecovery({ ...actor, id: civicRepairApproved.id })).state, "succeeded");
  const repairedCivic = await db.collection(C.contentTranslations).findOne({ translationId: "civic-invalid" });
  assert.notEqual(repairedCivic?.translatedContent.trustedMediaExplanations, '[{"id":"x"');
  JSON.parse(String(repairedCivic?.translatedContent.trustedMediaExplanations));

  const chunkBlog = {
    postId: "blog-chunk-fail", slug: "blog-chunk-fail", title: "Chunked meeting", excerpt: "Residents reviewed the park plans.",
    content: `<p>${"A long paragraph with enough words to require chunks. ".repeat(220)}</p>`,
    updatedAt: now.toISOString(), publishedAt: now.toISOString(), publishedVersion: 1,
    originalLanguage: "en", authorParticipantId: null, status: "published",
  };
  await db.collection(C.blogPosts).insertOne(chunkBlog);
  const chunkIdentity = {
    owner: "ct" as const, kind: "blog_post", locale: "uk", sourceId: chunkBlog.postId,
    version: buildBlogPostTranslatableSource(chunkBlog).sourceVersion,
  };
  const chunkPlan = planScopedCtRecovery({
    sourceKind: "blog_post", fields: buildBlogPostTranslatableSource(chunkBlog).fields,
  });
  assert.ok(chunkPlan && chunkPlan.maxRequests > 1);
  mode = "fail-second";
  failSecondCount = 0;
  const beforeFail = fetches;
  const chunkPreview = await previewScopedLocalizationRecovery({ ...actor, identity: chunkIdentity });
  assert.equal(chunkPreview.state, "ready", chunkPreview.reason);
  assert.ok((chunkPreview.maxRequests ?? 0) > 1);
  const chunkApproved = await approveScopedLocalizationRecovery({ ...actor, token: chunkPreview.token });
  const chunkEvent = await db.collection<{ envelope: string }>(C.outbox).findOne({
    eventId: scopedCtWarmEventId(chunkApproved.id),
  });
  await handleContentTranslationWarmRequestedEvent(deserializeDomainEventEnvelope(chunkEvent!.envelope));
  const chunkRun = await readScopedLocalizationRecovery({ ...actor, id: chunkApproved.id });
  assert.equal(chunkRun.state, "failed");
  assert.equal(fetches, beforeFail + 2);
  assert.equal(await db.collection(C.contentTranslations).countDocuments({ sourceRecordId: chunkBlog.postId }), 0);

  const sourceChange = {
    postId: "blog-source-change", slug: "blog-source-change", title: "Source change meeting", excerpt: "Residents reviewed the park plans.",
    content: "<p>Residents discussed plans for the new community park.</p>",
    updatedAt: now.toISOString(), publishedAt: now.toISOString(), publishedVersion: 1,
    originalLanguage: "en", authorParticipantId: null, status: "published",
  };
  await db.collection(C.blogPosts).insertOne(sourceChange);
  const sourceChangeIdentity = {
    owner: "ct" as const, kind: "blog_post", locale: "uk", sourceId: sourceChange.postId,
    version: buildBlogPostTranslatableSource(sourceChange).sourceVersion,
  };
  mode = "ok";
  const sourcePreview = await previewScopedLocalizationRecovery({ ...actor, identity: sourceChangeIdentity });
  assert.equal(sourcePreview.state, "ready", sourcePreview.reason);
  const sourceApproved = await approveScopedLocalizationRecovery({ ...actor, token: sourcePreview.token });
  await db.collection(C.blogPosts).updateOne({ postId: sourceChange.postId }, { $set: { title: "Edited after approval" } });
  const beforeSource = fetches;
  await handleContentTranslationWarmRequestedEvent(deserializeDomainEventEnvelope((await db.collection<{ envelope: string }>(C.outbox).findOne({
    eventId: scopedCtWarmEventId(sourceApproved.id),
  }))!.envelope));
  assert.equal((await readScopedLocalizationRecovery({ ...actor, id: sourceApproved.id })).state, "skipped");
  assert.equal(fetches, beforeSource);

  const concurrentMissing = {
    postId: "blog-concurrent-missing", slug: "blog-concurrent-missing", title: "Concurrent missing meeting", excerpt: "Residents reviewed the park plans.",
    content: "<p>Residents discussed plans for the new community park.</p>",
    updatedAt: now.toISOString(), publishedAt: now.toISOString(), publishedVersion: 1,
    originalLanguage: "en", authorParticipantId: null, status: "published",
  };
  await db.collection(C.blogPosts).insertOne(concurrentMissing);
  const concurrentMissingIdentity = {
    owner: "ct" as const, kind: "blog_post", locale: "uk", sourceId: concurrentMissing.postId,
    version: buildBlogPostTranslatableSource(concurrentMissing).sourceVersion,
  };
  const concurrentPreview = await previewScopedLocalizationRecovery({ ...actor, identity: concurrentMissingIdentity });
  assert.equal(concurrentPreview.state, "ready", concurrentPreview.reason);
  const concurrentApproved = await approveScopedLocalizationRecovery({ ...actor, token: concurrentPreview.token });
  await upsertContentTranslationMongo({
    translationId: "human-concurrent", sourceKind: "blog_post", sourceRecordId: concurrentMissing.postId,
    sourceVersion: concurrentMissingIdentity.version, sourceLanguage: "en", targetLanguage: "uk",
    translatedContent: {
      title: "Людський заголовок", excerpt: "Людський уривок", content: "<p>Людський текст.</p>",
    },
    translationProvider: "human", translationKind: "human",
    createdAt: now.toISOString(), updatedAt: now.toISOString(), stale: false, freshness: "current",
  });
  await handleContentTranslationWarmRequestedEvent(deserializeDomainEventEnvelope((await db.collection<{ envelope: string }>(C.outbox).findOne({
    eventId: scopedCtWarmEventId(concurrentApproved.id),
  }))!.envelope));
  assert.equal((await readScopedLocalizationRecovery({ ...actor, id: concurrentApproved.id })).state, "skipped");
  assert.equal((await db.collection(C.contentTranslations).findOne({ translationId: "human-concurrent" }))?.translationKind, "human");

  const concurrentStale = {
    ...initiative, initiativeId: "initiative-concurrent", title: "Concurrent garden",
    description: "Residents will plant a shared public garden after a concurrent edit.",
  };
  await db.collection(C.initiatives).insertOne({ _id: concurrentStale.initiativeId, ...concurrentStale });
  await bootstrapContentTranslationOperatorPersistence({ kinds: ["initiative"] });
  const concurrentStaleSource = buildInitiativeTranslatableSource(concurrentStale as never);
  await upsertContentTranslationMongo({
    translationId: "initiative-concurrent", sourceKind: "initiative", sourceRecordId: concurrentStale.initiativeId,
    sourceVersion: concurrentStaleSource.sourceVersion, sourceLanguage: "en", targetLanguage: "uk",
    translatedContent: { title: "Сад", description: "Мешканці посадять сад." },
    translationProvider: "gemini", translationKind: "machine",
    createdAt: now.toISOString(), updatedAt: now.toISOString(), stale: false, freshness: "current",
    localizationInputVersion: staleInput,
  });
  const concurrentStaleIdentity = {
    owner: "ct" as const, kind: "initiative", locale: "uk",
    sourceId: concurrentStale.initiativeId, version: concurrentStaleSource.sourceVersion,
  };
  const concurrentStalePreview = await previewScopedLocalizationRecovery({ ...actor, identity: concurrentStaleIdentity });
  assert.equal(concurrentStalePreview.state, "ready", concurrentStalePreview.reason);
  const concurrentStaleApproved = await approveScopedLocalizationRecovery({ ...actor, token: concurrentStalePreview.token });
  duringFetch = async () => {
    await db.collection(C.contentTranslations).updateOne({ translationId: "initiative-concurrent" }, {
      $set: { updatedAt: new Date(now.getTime() + 1_000).toISOString(), "translatedContent.title": "Паралельна правка" },
    });
  };
  await handleContentTranslationWarmRequestedEvent(deserializeDomainEventEnvelope((await db.collection<{ envelope: string }>(C.outbox).findOne({
    eventId: scopedCtWarmEventId(concurrentStaleApproved.id),
  }))!.envelope));
  const concurrentStaleRun = await readScopedLocalizationRecovery({ ...actor, id: concurrentStaleApproved.id });
  assert.notEqual(concurrentStaleRun.state, "succeeded");
  assert.equal((await db.collection(C.contentTranslations).findOne({ translationId: "initiative-concurrent" }))
    ?.translatedContent.title, "Паралельна правка");

  const concurrentGenerate = {
    postId: "blog-concurrent-generate", slug: "blog-concurrent-generate", title: "Concurrent generate meeting",
    excerpt: "Residents reviewed the park plans.",
    content: "<p>Residents discussed plans for the new community park.</p>",
    updatedAt: now.toISOString(), publishedAt: now.toISOString(), publishedVersion: 1,
    originalLanguage: "en", authorParticipantId: null, status: "published",
  };
  await db.collection(C.blogPosts).insertOne(concurrentGenerate);
  const concurrentGenerateIdentity = {
    owner: "ct" as const, kind: "blog_post", locale: "uk", sourceId: concurrentGenerate.postId,
    version: buildBlogPostTranslatableSource(concurrentGenerate).sourceVersion,
  };
  const concurrentGeneratePreview = await previewScopedLocalizationRecovery({ ...actor, identity: concurrentGenerateIdentity });
  assert.equal(concurrentGeneratePreview.state, "ready", concurrentGeneratePreview.reason);
  const concurrentGenerateApproved = await approveScopedLocalizationRecovery({ ...actor, token: concurrentGeneratePreview.token });
  duringFetch = async () => {
    await upsertContentTranslationMongo({
      translationId: "human-during-generate", sourceKind: "blog_post", sourceRecordId: concurrentGenerate.postId,
      sourceVersion: concurrentGenerateIdentity.version, sourceLanguage: "en", targetLanguage: "uk",
      translatedContent: {
        title: "Людський заголовок", excerpt: "Людський уривок", content: "<p>Людський текст.</p>",
      },
      translationProvider: "human", translationKind: "human",
      createdAt: now.toISOString(), updatedAt: now.toISOString(), stale: false, freshness: "current",
    });
  };
  await handleContentTranslationWarmRequestedEvent(deserializeDomainEventEnvelope((await db.collection<{ envelope: string }>(C.outbox).findOne({
    eventId: scopedCtWarmEventId(concurrentGenerateApproved.id),
  }))!.envelope));
  assert.notEqual((await readScopedLocalizationRecovery({ ...actor, id: concurrentGenerateApproved.id })).state, "succeeded");
  assert.equal((await db.collection(C.contentTranslations).findOne({ translationId: "human-during-generate" }))?.translationKind, "human");

  const glossaryBlog = {
    postId: "blog-glossary-change", slug: "blog-glossary-change", title: "Glossary meeting", excerpt: "Residents reviewed the park plans.",
    content: "<p>Residents discussed plans for the new community park.</p>",
    updatedAt: now.toISOString(), publishedAt: now.toISOString(), publishedVersion: 1,
    originalLanguage: "en", authorParticipantId: null, status: "published",
  };
  await db.collection(C.blogPosts).insertOne(glossaryBlog);
  const glossaryIdentity = {
    owner: "ct" as const, kind: "blog_post", locale: "uk", sourceId: glossaryBlog.postId,
    version: buildBlogPostTranslatableSource(glossaryBlog).sourceVersion,
  };
  const glossaryPreview = await previewScopedLocalizationRecovery({ ...actor, identity: glossaryIdentity });
  assert.equal(glossaryPreview.state, "ready", glossaryPreview.reason);
  const glossaryApproved = await approveScopedLocalizationRecovery({ ...actor, token: glossaryPreview.token });
  await ensureTerminologyGlossarySeeded();
  const beforeGlossary = fetches;
  await handleContentTranslationWarmRequestedEvent(deserializeDomainEventEnvelope((await db.collection<{ envelope: string }>(C.outbox).findOne({
    eventId: scopedCtWarmEventId(glossaryApproved.id),
  }))!.envelope));
  assert.equal((await readScopedLocalizationRecovery({ ...actor, id: glossaryApproved.id })).state, "skipped");
  assert.equal(fetches, beforeGlossary);

  const uncertainBlog = {
    postId: "blog-uncertain", slug: "blog-uncertain", title: "Uncertain meeting", excerpt: "Residents reviewed the park plans.",
    content: "<p>Residents discussed plans for the new community park.</p>",
    updatedAt: now.toISOString(), publishedAt: now.toISOString(), publishedVersion: 1,
    originalLanguage: "en", authorParticipantId: null, status: "published",
  };
  await db.collection(C.blogPosts).insertOne(uncertainBlog);
  const uncertainIdentity = {
    owner: "ct" as const, kind: "blog_post", locale: "uk", sourceId: uncertainBlog.postId,
    version: buildBlogPostTranslatableSource(uncertainBlog).sourceVersion,
  };
  const uncertainPreview = await previewScopedLocalizationRecovery({ ...actor, identity: uncertainIdentity });
  assert.equal(uncertainPreview.state, "ready", uncertainPreview.reason);
  const uncertainApproved = await approveScopedLocalizationRecovery({ ...actor, token: uncertainPreview.token });
  const uncertainEvent = deserializeDomainEventEnvelope((await db.collection<{ envelope: string }>(C.outbox).findOne({
    eventId: scopedCtWarmEventId(uncertainApproved.id),
  }))!.envelope);
  mode = "timeout";
  const beforeUncertain = fetches;
  await handleContentTranslationWarmRequestedEvent(uncertainEvent);
  await handleContentTranslationWarmRequestedEvent(uncertainEvent);
  const uncertainRun = await readScopedLocalizationRecovery({ ...actor, id: uncertainApproved.id });
  assert.equal(uncertainRun.state, "uncertain");
  assert.equal(fetches, beforeUncertain + 1);
  await assert.rejects(previewScopedLocalizationRecovery({ ...actor, identity: uncertainIdentity }).then(async (offer) => {
    if (offer.state === "ready") return approveScopedLocalizationRecovery({ ...actor, token: offer.token });
    throw new Error(offer.reason);
  }), /uncertain|changed|already owns/);

  const expiredBlog = {
    postId: "blog-expired", slug: "blog-expired", title: "Expired meeting", excerpt: "Residents reviewed the park plans.",
    content: "<p>Residents discussed plans for the new community park.</p>",
    updatedAt: now.toISOString(), publishedAt: now.toISOString(), publishedVersion: 1,
    originalLanguage: "en", authorParticipantId: null, status: "published",
  };
  await db.collection(C.blogPosts).insertOne(expiredBlog);
  const expiredIdentity = {
    owner: "ct" as const, kind: "blog_post", locale: "uk", sourceId: expiredBlog.postId,
    version: buildBlogPostTranslatableSource(expiredBlog).sourceVersion,
  };
  const expiredPreview = await previewScopedLocalizationRecovery({ ...actor, identity: expiredIdentity });
  assert.equal(expiredPreview.state, "ready", expiredPreview.reason);
  const realNow = Date.now;
  const clock = t.mock.method(Date, "now", () => realNow() + 121_000);
  try {
    await assert.rejects(approveScopedLocalizationRecovery({ ...actor, token: expiredPreview.token }), /changed/);
  } finally {
    clock.mock.restore();
  }

  const priceBlog = {
    postId: "blog-price-change", slug: "blog-price-change", title: "Price meeting", excerpt: "Residents reviewed the park plans.",
    content: "<p>Residents discussed plans for the new community park.</p>",
    updatedAt: now.toISOString(), publishedAt: now.toISOString(), publishedVersion: 1,
    originalLanguage: "en", authorParticipantId: null, status: "published",
  };
  await db.collection(C.blogPosts).insertOne(priceBlog);
  const priceIdentity = {
    owner: "ct" as const, kind: "blog_post", locale: "uk", sourceId: priceBlog.postId,
    version: buildBlogPostTranslatableSource(priceBlog).sourceVersion,
  };
  mode = "ok";
  const pricePreview = await previewScopedLocalizationRecovery({ ...actor, identity: priceIdentity });
  assert.equal(pricePreview.state, "ready", pricePreview.reason);
  const priceApproved = await approveScopedLocalizationRecovery({ ...actor, token: pricePreview.token });
  await db.collection(C.webUiGeminiPricingPolicy).updateOne({ _id: model }, { $set: { revision: randomUUID() } });
  const beforePrice = fetches;
  await handleContentTranslationWarmRequestedEvent(deserializeDomainEventEnvelope((await db.collection<{ envelope: string }>(C.outbox).findOne({
    eventId: scopedCtWarmEventId(priceApproved.id),
  }))!.envelope));
  assert.equal((await readScopedLocalizationRecovery({ ...actor, id: priceApproved.id })).requests, 0);
  assert.equal(fetches, beforePrice);

  const humanPreview = await previewScopedLocalizationRecovery({ ...actor, identity: identities.decision });
  assert.equal(humanPreview.state, "excluded");
  assert.equal(humanPreview.reason, "ct_human_translation_protected");
  assert.equal(await db.collection(C.mediaResources).countDocuments(), mediaBefore);
});
