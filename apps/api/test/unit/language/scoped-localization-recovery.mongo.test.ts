import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { MEDIA_PLP_ENTITY_TYPE, type LocalizationRecoveryIdentity } from "@hu/types";
import { MongoMemoryReplSet } from "mongodb-memory-server-core";

import type { DomainEvent } from "../../../src/infrastructure/events/event-envelope.js";
import { lockExplicitIsolatedMongoTestConfig } from "../../../src/infrastructure/mongodb/explicit-isolated-mongo-test.js";
import { MONGO_COLLECTIONS as C } from "../../../src/infrastructure/mongodb/mongo-collections.js";
import { connectMongoClient, disconnectMongoClient } from "../../../src/infrastructure/mongodb/mongo-connection.js";
import { getMongoDatabase } from "../../../src/infrastructure/mongodb/mongo-database.js";
import { AdministrationForbiddenError } from "../../../src/modules/administration/administration.errors.js";
import { CIVIC_MEDIA_SELECTION_PRINCIPLES } from "../../../src/modules/civic-media-center/content/sections.js";
import { buildBlogPostTranslatableSource } from "../../../src/modules/language/content-translation-blog-source.js";
import { formatScopedCtTerminology, scopedCtWarmEventId } from "../../../src/modules/language/content-translation-scoped-recovery.js";
import { handleContentTranslationWarmRequestedEvent } from "../../../src/modules/language/content-translation-warm-consumer.js";
import { toLanguageRegistryMongoDocument } from "../../../src/modules/language/language-registry/language-registry.mongo-document.js";
import { setLanguageRegistryAdminAssertOverrideForTests } from "../../../src/modules/language/language-registry/language-registry.service.js";
import { inspectScopedPlpSource } from "../../../src/modules/language/localization-content-status-plp.js";
import { GeminiTranslationProvider } from "../../../src/modules/language/providers/gemini-translation-provider.js";
import { setPublishedLocalizationPersistenceModeForTests } from "../../../src/modules/language/published-localized-presentation/persistence/repository.js";
import { claimNextPlpAutoBuildWork, finishScopedPlpAutoBuildWork } from "../../../src/modules/language/published-localized-presentation/universal/plp-auto-build-work.repository.js";
import { processScopedPlpAutoBuildWork } from "../../../src/modules/language/scoped-localization-recovery-plp.js";
import { runScopedLocalizationRecovery } from "../../../src/modules/language/scoped-localization-recovery-dispatch.js";
import {
  approveScopedLocalizationRecovery, previewScopedLocalizationRecovery, readScopedLocalizationRecovery,
} from "../../../src/modules/language/scoped-localization-recovery.service.js";
import {
  ensureTerminologyGlossarySeeded, listPersistedTerminologyConcepts,
} from "../../../src/modules/language/terminology-glossary/terminology-glossary.repository.js";
import {
  WEB_UI_GEMINI_PRICING_BASELINE, WEB_UI_PREPARATION_GEMINI_MODEL as MODEL,
} from "../../../src/modules/web-ui-message-packs/web-ui-gemini-pricing.js";
import { statusFixture } from "./activation-status-test-fixtures.js";

test("approved CT and PLP work spends one bounded, live-validated request and never replays uncertainty", async (t) => {
  const server = await MongoMemoryReplSet.create({
    replSet: { count: 1, storageEngine: "wiredTiger" }, instanceOpts: [{ ip: "127.0.0.1" }],
  });
  t.after(async () => {
    setLanguageRegistryAdminAssertOverrideForTests(null);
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
  delete process.env.HU_PLP_AUTO_BUILD_LOCALES;
  lockExplicitIsolatedMongoTestConfig({ database: `hu_test_scoped_recovery_${randomUUID().slice(0, 8)}`, uri: server.getUri() });
  await connectMongoClient();
  setPublishedLocalizationPersistenceModeForTests("mongo");
  setLanguageRegistryAdminAssertOverrideForTests(async (userId) => {
    if (userId === "not-admin") throw new AdministrationForbiddenError();
    return { userId, participantId: `${userId}-participant` };
  });
  const db = getMongoDatabase();
  const outbox = db.collection<{ envelope: string; eventId: string }>(C.outbox);
  const translations = db.collection(C.contentTranslations);
  const pricing = db.collection<{ _id: string; revision: string; policy: typeof WEB_UI_GEMINI_PRICING_BASELINE }>(C.webUiGeminiPricingPolicy);
  const { record } = statusFixture("de");
  await db.collection(C.languageRegistry).insertMany([
    toLanguageRegistryMongoDocument(record), toLanguageRegistryMongoDocument(statusFixture("fr").record),
  ]);
  await ensureTerminologyGlossarySeeded();
  await outbox.createIndex({ eventId: 1 }, { unique: true });
  await db.collection(C.plpAutoBuildWork).createIndex({ workKey: 1 }, { unique: true });
  const today = new Date().toISOString().slice(0, 10);
  const future = new Date(Date.now() + 7 * 86400_000).toISOString().slice(0, 10);
  const verified = { ...WEB_UI_GEMINI_PRICING_BASELINE, verifiedOn: today, verifyBy: future };
  await pricing.insertOne({ _id: MODEL, revision: randomUUID(), policy: verified });

  const auth = { actorUserId: "admin", languageId: record.languageId };
  const preview = (identity: LocalizationRecoveryIdentity) => previewScopedLocalizationRecovery({ ...auth, identity });
  const approve = (token: unknown) => approveScopedLocalizationRecovery({ ...auth, token });
  const read = (id: string) => readScopedLocalizationRecovery({ ...auth, id });
  const blogs = db.collection(C.blogPosts);
  async function blog(sourceId: string): Promise<LocalizationRecoveryIdentity> {
    const row = {
      postId: sourceId, title: "Town garden planning", status: "published",
      excerpt: "Residents met to discuss plans for a shared public garden.",
      content: "<p>Community members planned a public garden using local volunteering and a shared budget.</p>",
      updatedAt: "2026-01-01T00:00:00.000Z", publishedAt: "2026-01-01T00:00:00.000Z",
      originalLanguage: "en", authorParticipantId: "local-fixture", publishedVersion: 1,
    };
    await blogs.insertOne(row);
    return { owner: "ct", kind: "blog_post", locale: record.locale, sourceId, version: buildBlogPostTranslatableSource(row).sourceVersion };
  }
  const event = async (id: string): Promise<DomainEvent<Record<string, unknown>>> => {
    const row = await outbox.findOne({ eventId: scopedCtWarmEventId(id) });
    assert.ok(row);
    return JSON.parse(row.envelope);
  };
  let fetches = 0;
  let timeout = false;
  const response = t.mock.method(globalThis, "fetch", async (url: string, init?: RequestInit) => {
    fetches++;
    assert.equal(url, `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`);
    assert.equal(init?.redirect, "error");
    if (timeout) throw Object.assign(new Error("local timed out"), { name: "AbortError" });
    const body = JSON.parse(String(init?.body));
    const payload = JSON.parse(body.contents[0].parts[0].text);
    const text = "Die Gemeinschaft plant einen öffentlichen Garten mit Freiwilligen und einem gemeinsamen Budget.";
    const translated = Array.isArray(payload.translations) ? {
      translations: payload.translations.map(({ key }: { key: string }) => ({ key, value: text })),
    } : Object.fromEntries(Object.keys(payload).map((field) =>
      [field, field === "content" ? `<p>${text}</p>` : text]));
    return Response.json({
      candidates: [{ finishReason: "STOP", content: { parts: [{ text: JSON.stringify(translated) }] } }],
      usageMetadata: { promptTokenCount: 123, candidatesTokenCount: 33, thoughtsTokenCount: 4 },
    });
  });
  const first = await blog("approved-ct");
  const other = await blog("unselected-ct");
  await assert.rejects(preview({ ...first, locale: "fr" }), /exact locale/);
  await assert.rejects(previewScopedLocalizationRecovery({ ...auth, actorUserId: "not-admin", identity: first }), AdministrationForbiddenError);
  assert.equal((await preview({ ...first, version: "obsolete" })).state, "excluded");
  const offered = await preview(first);
  assert.equal(offered.state, "ready", offered.reason);
  assert.equal(offered.maxRequests, 1);
  assert.equal(offered.maxRetries, 0);
  assert.equal(fetches, 0);
  assert.equal(await outbox.countDocuments(), 0);
  const alternate = await preview(first);
  const [a, b] = await Promise.all([approve(offered.token), approve(offered.token)]);
  assert.equal(a.id, b.id);
  await assert.rejects(approve(alternate.token), /active|already owns/);
  assert.equal(await outbox.countDocuments({ eventId: scopedCtWarmEventId(a.id) }), 1);
  assert.equal(fetches, 0);
  const ctEvent = await event(a.id);
  await Promise.all([handleContentTranslationWarmRequestedEvent(ctEvent), handleContentTranslationWarmRequestedEvent(ctEvent)]);
  assert.equal(fetches, 1);
  const ct = await read(a.id);
  assert.equal(ct.state, "succeeded", ct.reason);
  assert.equal(ct.inputTokens, 123);
  assert.equal(ct.generatedTokens, 37);
  assert.ok(ct.observedUsdMicros);
  assert.equal(await translations.countDocuments({ sourceRecordId: first.sourceId, targetLanguage: "de" }), 1);
  assert.equal(await translations.countDocuments({ $or: [{ sourceRecordId: other.sourceId }, { targetLanguage: "fr" }] }), 0);
  assert.equal((await preview(first)).state, "excluded", "current output suppresses further recovery");

  const changed = await blog("changed-after-approval");
  const changedApproval = await approve((await preview(changed)).token);
  await blogs.updateOne({ postId: changed.sourceId }, { $set: { title: "A newer canonical source" } });
  await handleContentTranslationWarmRequestedEvent(await event(changedApproval.id));
  assert.equal((await read(changedApproval.id)).state, "skipped");
  assert.equal(fetches, 1);

  const expired = await blog("expired-price");
  const validPriceOffer = await preview(expired);
  await pricing.updateOne({ _id: MODEL }, { $set: {
    revision: randomUUID(), policy: { ...verified, verifiedOn: "2026-01-01", verifyBy: "2026-01-02" },
  } });
  assert.equal((await preview(expired)).state, "unavailable");
  await assert.rejects(approve(validPriceOffer.token), /changed/);
  await pricing.updateOne({ _id: MODEL }, { $set: { revision: randomUUID(), policy: verified } });

  const approvalClock = await preview(expired);
  assert.equal(approvalClock.state, "ready", approvalClock.reason);
  const realNow = Date.now;
  const time = t.mock.method(Date, "now", () => realNow() + 121_000);
  try { await assert.rejects(approve(approvalClock.token), /changed/); }
  finally { time.mock.restore(); }

  const priceRace = await approve((await preview(expired)).token);
  await pricing.updateOne({ _id: MODEL }, { $set: { revision: randomUUID() } });
  await handleContentTranslationWarmRequestedEvent(await event(priceRace.id));
  assert.equal((await read(priceRace.id)).requests, 0, "dispatch itself rejects a changed pricing revision");
  assert.equal(fetches, 1);

  const media = { kind: MEDIA_PLP_ENTITY_TYPE.CIVIC_MEDIA_PRINCIPLE, sourceId: CIVIC_MEDIA_SELECTION_PRINCIPLES[0]!.id };
  const live = await inspectScopedPlpSource("de", media);
  assert.ok(live.version && live.schemaVersion);
  const plpIdentity: LocalizationRecoveryIdentity = { owner: "plp", locale: "de", ...media, version: live.version, schemaVersion: live.schemaVersion };
  const plpOffer = await preview(plpIdentity);
  assert.equal(plpOffer.state, "ready", plpOffer.reason);
  const plp = await approve(plpOffer.token);
  assert.equal(fetches, 1);
  const claimed = await claimNextPlpAutoBuildWork({ skipProviderAdmission: true });
  assert.equal(claimed?.scopedRecovery?.recoveryId, plp.id);
  assert.ok(claimed);
  const result = await processScopedPlpAutoBuildWork(claimed);
  await finishScopedPlpAutoBuildWork(claimed.workKey, result);
  const plpFinal = await read(plp.id);
  assert.equal(plpFinal.state, "succeeded", plpFinal.reason);
  assert.equal((await inspectScopedPlpSource("de", media)).state, "current");
  assert.equal((await inspectScopedPlpSource("fr", media)).state, "gap");
  assert.equal(fetches, 2);

  const uncertain = await blog("uncertain-ct");
  const uncertainRun = await approve((await preview(uncertain)).token);
  const uncertainEvent = await event(uncertainRun.id);
  timeout = true;
  await handleContentTranslationWarmRequestedEvent(uncertainEvent);
  await handleContentTranslationWarmRequestedEvent(uncertainEvent);
  assert.equal(fetches, 3);
  assert.equal(response.mock.callCount(), 3);
  const stopped = await read(uncertainRun.id);
  assert.equal(stopped.state, "uncertain", stopped.reason);
  assert.equal(stopped.requests, 1);
  assert.equal(stopped.observedUsdMicros, null);
  await assert.rejects(approve((await preview(uncertain)).token), /uncertain/);

  timeout = false;
  const allowance = await blog("transport-allowance");
  const budgetRun = await approve((await preview(allowance)).token);
  const terminologyContext = formatScopedCtTerminology(await listPersistedTerminologyConcepts(), "de");
  await runScopedLocalizationRecovery(budgetRun.id, allowance, async () => {
    const gemini = new GeminiTranslationProvider();
    const req = {
      sourceLanguage: "en" as const, targetLanguage: "de" as const,
      sourceRecordId: allowance.sourceId, sourceVersion: allowance.version,
      contentType: "structured_json" as const, text: JSON.stringify({ title: "Test" }), safetyCleared: true, terminologyContext,
    };
    await assert.rejects(gemini.translate({ ...req, targetLanguage: "fr" }), /approved recovery scope/);
    await assert.rejects(gemini.translate({ ...req, sourceRecordId: other.sourceId }), /approved recovery scope/);
    await assert.rejects(gemini.translate({ ...req, sourceVersion: "superseded" }), /approved recovery scope/);
    await assert.rejects(gemini.translate({ ...req, terminologyContext: `${terminologyContext}!` }), /approved recovery scope/);
    await assert.rejects(gemini.translate({ ...req, text: "a".repeat(60_000) }), /approved recovery scope/);
    assert.equal(fetches, 3);
    await gemini.translate(req);
    await assert.rejects(gemini.translate(req), /approved recovery scope/);
    return "failed"; // Test only the provider gate; no publication is attempted here.
  });
  assert.equal((await read(budgetRun.id)).requests, 1);
  assert.equal(fetches, 4);
});
