import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type { LocalizationRecoveryIdentity } from "@hu/types";
import { MongoMemoryReplSet } from "mongodb-memory-server-core";

import type { DomainEvent } from "../../../src/infrastructure/events/event-envelope.js";
import { lockExplicitIsolatedMongoTestConfig } from "../../../src/infrastructure/mongodb/explicit-isolated-mongo-test.js";
import { MONGO_COLLECTIONS as C } from "../../../src/infrastructure/mongodb/mongo-collections.js";
import { connectMongoClient, disconnectMongoClient } from "../../../src/infrastructure/mongodb/mongo-connection.js";
import { getMongoDatabase } from "../../../src/infrastructure/mongodb/mongo-database.js";
import { AdministrationForbiddenError } from "../../../src/modules/administration/administration.errors.js";
import { buildBlogPostTranslatableSource } from "../../../src/modules/language/content-translation-blog-source.js";
import { scopedCtWarmEventId } from "../../../src/modules/language/content-translation-scoped-recovery.js";
import { handleContentTranslationWarmRequestedEvent } from "../../../src/modules/language/content-translation-warm-consumer.js";
import { setGroupedRecoveryLimitsForTests } from "../../../src/modules/language/grouped-localization-recovery-contract.js";
import {
  approveGroupedLocalizationRecoveryPlan,
  buildGroupedLocalizationRecoveryPlan,
  haltInterruptedGroupedRecoveryPlans,
  readCurrentGroupedLocalizationRecoveryPlan,
  readGroupedLocalizationRecoveryPlan,
  setGroupedRecoveryDispatchPumpForTests,
  setGroupedRecoveryTimingForTests,
  stopGroupedLocalizationRecoveryPlan,
} from "../../../src/modules/language/grouped-localization-recovery.service.js";
import { groupedRecoveryPlans } from "../../../src/modules/language/grouped-localization-recovery-store.js";
import { clearThinGeminiProviderCooldown } from "../../../src/modules/language/media-plp-materializer/thin-gemini-provider-state.js";
import { toLanguageRegistryMongoDocument } from "../../../src/modules/language/language-registry/language-registry.mongo-document.js";
import { setLanguageRegistryAdminAssertOverrideForTests } from "../../../src/modules/language/language-registry/language-registry.service.js";
import { claimNextPlpAutoBuildWork, finishScopedPlpAutoBuildWork } from "../../../src/modules/language/published-localized-presentation/universal/plp-auto-build-work.repository.js";
import { processScopedPlpAutoBuildWork } from "../../../src/modules/language/scoped-localization-recovery-plp.js";
import {
  approveScopedLocalizationRecovery, previewScopedLocalizationRecovery,
} from "../../../src/modules/language/scoped-localization-recovery.service.js";
import { setPublishedLocalizationPersistenceModeForTests } from "../../../src/modules/language/published-localized-presentation/persistence/repository.js";
import { ensureTerminologyGlossarySeeded } from "../../../src/modules/language/terminology-glossary/terminology-glossary.repository.js";
import {
  WEB_UI_GEMINI_PRICING_BASELINE, WEB_UI_PREPARATION_GEMINI_MODEL as MODEL,
} from "../../../src/modules/web-ui-message-packs/web-ui-gemini-pricing.js";
import { statusFixture } from "./activation-status-test-fixtures.js";

test("grouped CT/PLP recovery plans, executes sequentially, and refuses unsafe continuation", async (t) => {
  const server = await MongoMemoryReplSet.create({
    replSet: { count: 1, storageEngine: "wiredTiger" }, instanceOpts: [{ ip: "127.0.0.1" }],
  });
  t.after(async () => {
    setLanguageRegistryAdminAssertOverrideForTests(null);
    setGroupedRecoveryLimitsForTests(null);
    setGroupedRecoveryDispatchPumpForTests(null);
    setGroupedRecoveryTimingForTests(null);
    delete process.env.HU_PLP_THIN_GEMINI_MIN_SPACING_MS;
    pumping = false;
    try { await haltInterruptedGroupedRecoveryPlans(); } catch { /* isolated shutdown */ }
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
  lockExplicitIsolatedMongoTestConfig({ database: `hu_test_grouped_recovery_${randomUUID().slice(0, 8)}`, uri: server.getUri() });
  await connectMongoClient();
  setPublishedLocalizationPersistenceModeForTests("mongo");
  setLanguageRegistryAdminAssertOverrideForTests(async (userId) => {
    if (userId === "not-admin") throw new AdministrationForbiddenError();
    return { userId, participantId: `${userId}-participant` };
  });
  setGroupedRecoveryTimingForTests({ waitMs: 12_000, pollMs: 20 });

  const db = getMongoDatabase();
  const outbox = db.collection<{ envelope: string; eventId: string }>(C.outbox);
  const blogs = db.collection(C.blogPosts);
  const translations = db.collection(C.contentTranslations);
  const pricing = db.collection<{ _id: string; revision: string; policy: typeof WEB_UI_GEMINI_PRICING_BASELINE }>(C.webUiGeminiPricingPolicy);
  const de = statusFixture("de").record;
  const fr = statusFixture("fr").record;
  await db.collection(C.languageRegistry).insertMany([
    toLanguageRegistryMongoDocument(de), toLanguageRegistryMongoDocument(fr),
  ]);
  await ensureTerminologyGlossarySeeded();
  await outbox.createIndex({ eventId: 1 }, { unique: true });
  await db.collection(C.plpAutoBuildWork).createIndex({ workKey: 1 }, { unique: true });
  const today = new Date().toISOString().slice(0, 10);
  const future = new Date(Date.now() + 7 * 86400_000).toISOString().slice(0, 10);
  const verified = { ...WEB_UI_GEMINI_PRICING_BASELINE, verifiedOn: today, verifyBy: future };
  const pricingRevision = randomUUID();
  await pricing.insertOne({ _id: MODEL, revision: pricingRevision, policy: verified });

  async function blog(sourceId: string) {
    const row = {
      postId: sourceId, title: "Town garden planning", status: "published",
      excerpt: "Residents met to discuss plans for a shared public garden.",
      content: "<p>Community members planned a public garden using local volunteering and a shared budget.</p>",
      updatedAt: "2026-01-01T00:00:00.000Z", publishedAt: "2026-01-01T00:00:00.000Z",
      originalLanguage: "en", authorParticipantId: "local-fixture", publishedVersion: 1,
    };
    await blogs.insertOne(row);
    return buildBlogPostTranslatableSource(row).sourceVersion;
  }

  const handled = new Set<string>();
  let fetches = 0;
  let timeout = false;
  t.mock.method(globalThis, "fetch", async (url: string, init?: RequestInit) => {
    fetches += 1;
    assert.equal(url, `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`);
    if (timeout) throw Object.assign(new Error("local timed out"), { name: "AbortError" });
    const body = JSON.parse(String(init?.body));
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
    const translated = Array.isArray(payload.translations) ? {
      translations: payload.translations.map(({ key }: { key: string }) => ({ key, value: text })),
    } : Object.fromEntries(Object.entries(payload).map(([field, value]) =>
      [field, translateValue(value, field)]));
    return Response.json({
      candidates: [{ finishReason: "STOP", content: { parts: [{ text: JSON.stringify(translated) }] } }],
      usageMetadata: { promptTokenCount: 123, candidatesTokenCount: 33, thoughtsTokenCount: 4 },
    });
  });

  let pumping = true;
  setGroupedRecoveryDispatchPumpForTests(async () => {
    if (!pumping) return;
    const rows = await outbox.find({ eventId: { $regex: "^scoped-ct-warm:" } }).toArray();
    for (const row of rows) {
      if (handled.has(row.eventId)) continue;
      handled.add(row.eventId);
      await handleContentTranslationWarmRequestedEvent(JSON.parse(row.envelope) as DomainEvent<Record<string, unknown>>);
    }
    for (;;) {
      const claimed = await claimNextPlpAutoBuildWork({ skipProviderAdmission: true });
      if (!claimed) break;
      const result = await processScopedPlpAutoBuildWork(claimed);
      await finishScopedPlpAutoBuildWork(claimed.workKey, result);
    }
  });

  async function waitForPlan(planId: string, states: readonly string[]) {
    const deadline = Date.now() + 90_000;
    while (Date.now() < deadline) {
      const plan = await readGroupedLocalizationRecoveryPlan({ actorUserId: "admin", planId });
      if (states.includes(plan.state)) return plan;
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
    return readGroupedLocalizationRecoveryPlan({ actorUserId: "admin", planId });
  }

  await blog("grouped-de-a");
  await blog("grouped-fr-b");
  for (let i = 0; i < 13; i += 1) await blog(`grouped-page-${i}`);

  await assert.rejects(
    buildGroupedLocalizationRecoveryPlan({ actorUserId: "not-admin", languageIds: [de.languageId] }),
    AdministrationForbiddenError,
  );

  setGroupedRecoveryLimitsForTests({ maxPagesPerLocale: 1 });
  await assert.rejects(
    buildGroupedLocalizationRecoveryPlan({ actorUserId: "admin", languageIds: [de.languageId] }),
    /incomplete/,
  );
  setGroupedRecoveryLimitsForTests(null);

  const plan = await buildGroupedLocalizationRecoveryPlan({
    actorUserId: "admin", languageIds: [de.languageId, fr.languageId],
  });
  assert.equal(plan.discovery, "complete");
  assert.equal(plan.state, "offered");
  assert.equal(plan.pricingRevision, pricingRevision);
  assert.ok(plan.items.length >= 2);
  assert.ok(plan.ctCount >= 2);
  assert.ok(plan.plpCount >= 1);
  assert.ok(plan.items.some((item) => item.identity.sourceId === "grouped-de-a"));
  assert.ok(plan.items.some((item) => item.identity.sourceId === "grouped-page-12"));
  assert.ok(plan.maxRequests >= plan.items.length);
  assert.ok(plan.estimatedUsdMicros > 0);
  assert.equal(plan.items.some((item) => item.identity.kind === "civic_media"), true);
  assert.equal(plan.exclusions.some((entry) => entry.reason === "civic_media_ct_excluded"), false);
  assert.ok(plan.items.filter((item) => item.identity.owner === "plp").every((item) => item.identity.version));
  const keys = plan.items.map((item) => item.key);
  assert.equal(new Set(keys).size, keys.length);
  assert.equal(fetches, 0);

  const expired = await buildGroupedLocalizationRecoveryPlan({ actorUserId: "admin", languageIds: [de.languageId] });
  const realNow = Date.now;
  const clock = t.mock.method(Date, "now", () => realNow() + 121_000);
  try {
    await assert.rejects(
      approveGroupedLocalizationRecoveryPlan({ actorUserId: "admin", planId: expired.id }),
      /expired/,
    );
  } finally {
    clock.mock.restore();
  }

  const execution = await buildGroupedLocalizationRecoveryPlan({ actorUserId: "admin", languageIds: [de.languageId] });
  pumping = false;
  const approved = await approveGroupedLocalizationRecoveryPlan({ actorUserId: "admin", planId: execution.id });
  assert.equal(approved.state === "approved" || approved.state === "running" || approved.state === "completed", true);
  const replay = await approveGroupedLocalizationRecoveryPlan({ actorUserId: "admin", planId: execution.id });
  assert.equal(replay.id, execution.id);

  const overlapping = await buildGroupedLocalizationRecoveryPlan({ actorUserId: "admin", languageIds: [fr.languageId] });
  await assert.rejects(
    approveGroupedLocalizationRecoveryPlan({ actorUserId: "admin", planId: overlapping.id }),
    /already executing/,
  );
  pumping = true;

  const finished = await waitForPlan(execution.id, ["completed", "stopped"]);
  assert.equal(
    finished.state,
    "completed",
    `${finished.state}: ${finished.stopReason ?? ""} ${finished.items.map((item) => `${item.identity.owner}:${item.identity.sourceId}:${item.state}`).join(",")}`,
  );
  assert.ok(finished.items.every((item) => item.state === "succeeded" || item.state === "skipped"));
  assert.ok(finished.consumedRequests >= 1);
  assert.equal(finished.consumedRequests, finished.items.reduce((sum, item) => sum + item.requests, 0));
  assert.ok(fetches >= 1);
  const current = await readCurrentGroupedLocalizationRecoveryPlan({ actorUserId: "admin" });
  assert.equal(
    current?.id === execution.id || current?.id === overlapping.id || current?.id === expired.id || current?.id === plan.id,
    true,
  );

  const lost = await readGroupedLocalizationRecoveryPlan({ actorUserId: "admin", planId: execution.id });
  assert.equal(lost.state, "completed");

  const remainingBlog = await blog("grouped-stop");
  await blog("grouped-stop-second");
  const stopPlan = await buildGroupedLocalizationRecoveryPlan({ actorUserId: "admin", languageIds: [de.languageId] });
  assert.ok(stopPlan.items.some((item) => item.identity.sourceId === "grouped-stop"));
  assert.ok(stopPlan.items.some((item) => item.identity.sourceId === "grouped-stop-second"));
  pumping = false;
  await approveGroupedLocalizationRecoveryPlan({ actorUserId: "admin", planId: stopPlan.id });
  await new Promise((resolve) => setTimeout(resolve, 60));
  await stopGroupedLocalizationRecoveryPlan({ actorUserId: "admin", planId: stopPlan.id });
  pumping = true;
  const stopped = await waitForPlan(stopPlan.id, ["completed", "stopped"]);
  assert.equal(stopped.state, "stopped");
  assert.ok(stopped.items.some((item) => item.state === "succeeded"));
  assert.ok(stopped.items.some((item) => item.state === "stopped"));

  const budgetBefore = await buildGroupedLocalizationRecoveryPlan({
    actorUserId: "admin", languageIds: [de.languageId],
  });
  assert.ok(budgetBefore.items.length >= 1);
  const cappedId = budgetBefore.id;
  await groupedRecoveryPlans().updateOne(
    { _id: cappedId },
    { $set: { "items.0.requests": budgetBefore.maxRequests } },
  );
  await approveGroupedLocalizationRecoveryPlan({ actorUserId: "admin", planId: cappedId });
  const cappedDone = await waitForPlan(cappedId, ["stopped", "completed"]);
  assert.equal(cappedDone.state, "stopped");
  assert.match(cappedDone.stopReason ?? "", /allowance/);

  const uncertainId = "grouped-uncertain";
  await blog(uncertainId);
  await blog("grouped-after-uncertain");
  const uncertainPlan = await buildGroupedLocalizationRecoveryPlan({ actorUserId: "admin", languageIds: [de.languageId] });
  timeout = true;
  await approveGroupedLocalizationRecoveryPlan({ actorUserId: "admin", planId: uncertainPlan.id });
  const uncertainDone = await waitForPlan(uncertainPlan.id, ["stopped", "completed"]);
  timeout = false;
  await clearThinGeminiProviderCooldown();
  assert.equal(uncertainDone.state, "stopped");
  assert.ok(uncertainDone.items.some((item) => item.state === "uncertain"));
  assert.ok(uncertainDone.items.some((item) => item.state === "stopped"));
  assert.match(uncertainDone.stopReason ?? "", /uncertain/);

  const restartPlan = await buildGroupedLocalizationRecoveryPlan({ actorUserId: "admin", languageIds: [de.languageId] });
  await groupedRecoveryPlans().updateOne({ _id: restartPlan.id }, { $set: { state: "running" } });
  const fetchesBeforeRestart = fetches;
  const halted = await haltInterruptedGroupedRecoveryPlans();
  assert.ok(halted.halted >= 1);
  const afterRestart = await readGroupedLocalizationRecoveryPlan({ actorUserId: "admin", planId: restartPlan.id });
  assert.equal(afterRestart.state, "stopped");
  assert.match(afterRestart.stopReason ?? "", /restarted/);
  assert.equal(afterRestart.items.every((item) => item.state === "stopped" || item.runId), true);
  assert.equal(fetches, fetchesBeforeRestart);

  const protectedVersion = await blog("grouped-manual");
  await translations.insertOne({
    sourceKind: "blog_post", sourceRecordId: "grouped-manual", sourceVersion: protectedVersion,
    targetLanguage: "de", translationKind: "human", translationProvider: "manual",
    translatedContent: { title: "Garten", excerpt: "Text", content: "<p>Text</p>" },
  });
  const protectedPlan = await buildGroupedLocalizationRecoveryPlan({ actorUserId: "admin", languageIds: [de.languageId] });
  assert.equal(protectedPlan.items.some((item) => item.identity.sourceId === "grouped-manual"), false);

  const changeVersion = await blog("grouped-changed");
  const changePlan = await buildGroupedLocalizationRecoveryPlan({ actorUserId: "admin", languageIds: [de.languageId] });
  await blogs.updateOne({ postId: "grouped-changed" }, { $set: { title: "A newer canonical source" } });
  await approveGroupedLocalizationRecoveryPlan({ actorUserId: "admin", planId: changePlan.id });
  const changedDone = await waitForPlan(changePlan.id, ["completed", "stopped"]);
  const changedItem = changedDone.items.find((item) => item.identity.sourceId === "grouped-changed");
  assert.ok(changedItem);
  assert.equal(changedItem.state, "skipped");
  assert.ok(changedItem.skipReason);

  const pricedPlan = await buildGroupedLocalizationRecoveryPlan({ actorUserId: "admin", languageIds: [de.languageId] });
  await pricing.updateOne({ _id: MODEL }, { $set: { revision: randomUUID() } });
  await assert.rejects(
    approveGroupedLocalizationRecoveryPlan({ actorUserId: "admin", planId: pricedPlan.id }),
    /pricing/,
  );
  await pricing.updateOne({ _id: MODEL }, { $set: { revision: pricingRevision, policy: verified } });

  const midRunPricePlan = await buildGroupedLocalizationRecoveryPlan({
    actorUserId: "admin", languageIds: [de.languageId],
  });
  await blog("grouped-price-mid-run");
  const midRunPlan = await buildGroupedLocalizationRecoveryPlan({
    actorUserId: "admin", languageIds: [de.languageId],
  });
  pumping = false;
  await approveGroupedLocalizationRecoveryPlan({ actorUserId: "admin", planId: midRunPlan.id });
  await new Promise((resolve) => setTimeout(resolve, 60));
  await pricing.updateOne({ _id: MODEL }, { $set: { revision: randomUUID() } });
  pumping = true;
  const midRunDone = await waitForPlan(midRunPlan.id, ["stopped", "completed"]);
  await pricing.updateOne({ _id: MODEL }, { $set: { revision: pricingRevision, policy: verified } });
  assert.equal(midRunDone.state, "stopped");
  assert.match(midRunDone.stopReason ?? "", /pricing/);
  void midRunPricePlan;

  const concurrentVersion = await blog("grouped-concurrent");
  const concurrentPlan = await buildGroupedLocalizationRecoveryPlan({
    actorUserId: "admin", languageIds: [de.languageId],
  });
  assert.ok(concurrentPlan.items.some((item) => item.identity.sourceId === "grouped-concurrent"));
  const concurrentIdentity: LocalizationRecoveryIdentity = {
    owner: "ct", kind: "blog_post", locale: "de", sourceId: "grouped-concurrent", version: concurrentVersion,
  };
  const singleOffer = await previewScopedLocalizationRecovery({
    actorUserId: "admin", languageId: de.languageId, identity: concurrentIdentity,
  });
  assert.equal(singleOffer.state, "ready", singleOffer.reason);
  const singleRun = await approveScopedLocalizationRecovery({
    actorUserId: "admin", languageId: de.languageId, token: singleOffer.token,
  });
  const singleRow = await outbox.findOne({ eventId: scopedCtWarmEventId(singleRun.id) });
  assert.ok(singleRow);
  handled.add(singleRow.eventId);
  await handleContentTranslationWarmRequestedEvent(
    JSON.parse(singleRow.envelope) as DomainEvent<Record<string, unknown>>,
  );
  assert.equal(await translations.countDocuments({ sourceRecordId: "grouped-concurrent", targetLanguage: "de" }), 1);
  await approveGroupedLocalizationRecoveryPlan({ actorUserId: "admin", planId: concurrentPlan.id });
  const concurrentDone = await waitForPlan(concurrentPlan.id, ["completed", "stopped"]);
  const concurrentItem = concurrentDone.items.find((item) => item.identity.sourceId === "grouped-concurrent");
  assert.ok(concurrentItem);
  assert.equal(concurrentItem.state, "skipped", `${concurrentItem.state}: ${concurrentItem.skipReason ?? ""}`);

  process.env.HU_SCOPED_LOCALIZATION_RECOVERY = "";
  await assert.rejects(
    buildGroupedLocalizationRecoveryPlan({ actorUserId: "admin", languageIds: [de.languageId] }),
    /enabled recovery/,
  );
  process.env.HU_SCOPED_LOCALIZATION_RECOVERY = "enabled";

  const identity: LocalizationRecoveryIdentity = {
    owner: "ct", kind: "blog_post", locale: "de", sourceId: "grouped-de-a",
    version: (await blogs.findOne({ postId: "grouped-de-a" }))
      ? buildBlogPostTranslatableSource((await blogs.findOne({ postId: "grouped-de-a" }))!).sourceVersion
      : changeVersion,
  };
  const single = await previewScopedLocalizationRecovery({
    actorUserId: "admin", languageId: de.languageId, identity,
  });
  assert.equal(single.state, "excluded");

  const remainingIdentity = await previewScopedLocalizationRecovery({
    actorUserId: "admin", languageId: de.languageId,
    identity: {
      owner: "ct", kind: "blog_post", locale: "de", sourceId: "grouped-page-0",
      version: buildBlogPostTranslatableSource((await blogs.findOne({ postId: "grouped-page-0" }))!).sourceVersion,
    },
  });
  assert.equal(remainingIdentity.state, "excluded");

  void remainingBlog;
});
