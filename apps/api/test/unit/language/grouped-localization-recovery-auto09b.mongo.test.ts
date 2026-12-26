import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { MongoMemoryReplSet } from "mongodb-memory-server-core";

import type { DomainEvent } from "../../../src/infrastructure/events/event-envelope.js";
import { lockExplicitIsolatedMongoTestConfig } from "../../../src/infrastructure/mongodb/explicit-isolated-mongo-test.js";
import { MONGO_COLLECTIONS as C } from "../../../src/infrastructure/mongodb/mongo-collections.js";
import { connectMongoClient, disconnectMongoClient } from "../../../src/infrastructure/mongodb/mongo-connection.js";
import { getMongoDatabase } from "../../../src/infrastructure/mongodb/mongo-database.js";
import { buildBlogPostTranslatableSource } from "../../../src/modules/language/content-translation-blog-source.js";
import { planScopedCtRecovery } from "../../../src/modules/language/content-translation-scoped-recovery.js";
import { handleContentTranslationWarmRequestedEvent } from "../../../src/modules/language/content-translation-warm-consumer.js";
import {
  approveGroupedLocalizationRecoveryPlan,
  buildGroupedLocalizationRecoveryPlan,
  haltInterruptedGroupedRecoveryPlans,
  readGroupedLocalizationRecoveryPlan,
  setGroupedRecoveryDispatchPumpForTests,
  setGroupedRecoveryTimingForTests,
  stopGroupedLocalizationRecoveryPlan,
} from "../../../src/modules/language/grouped-localization-recovery.service.js";
import {
  groupedRecoveryFences,
  groupedRecoveryPlans,
} from "../../../src/modules/language/grouped-localization-recovery-store.js";
import { toLanguageRegistryMongoDocument } from "../../../src/modules/language/language-registry/language-registry.mongo-document.js";
import { setLanguageRegistryAdminAssertOverrideForTests } from "../../../src/modules/language/language-registry/language-registry.service.js";
import {
  readLocalizationProviderPacing,
  setLocalizationProviderClockForTests,
  setLocalizationProviderPacingIntervalMsForTests,
  setLocalizationProviderSleepForTests,
  waitForLocalizationProviderPacingWindow,
} from "../../../src/modules/language/localization-provider-governor.js";
import {
  clearThinGeminiProviderCooldown,
  tryAcquireLocalizationProviderPacingPermit,
} from "../../../src/modules/language/media-plp-materializer/thin-gemini-provider-state.js";
import { setPublishedLocalizationPersistenceModeForTests } from "../../../src/modules/language/published-localized-presentation/persistence/repository.js";
import {
  claimNextPlpAutoBuildWork,
  finishScopedPlpAutoBuildWork,
} from "../../../src/modules/language/published-localized-presentation/universal/plp-auto-build-work.repository.js";
import { processScopedPlpAutoBuildWork } from "../../../src/modules/language/scoped-localization-recovery-plp.js";
import { previewScopedLocalizationRecovery } from "../../../src/modules/language/scoped-localization-recovery.service.js";
import { ensureTerminologyGlossarySeeded } from "../../../src/modules/language/terminology-glossary/terminology-glossary.repository.js";
import {
  WEB_UI_GEMINI_PRICING_BASELINE,
  WEB_UI_PREPARATION_GEMINI_MODEL as MODEL,
} from "../../../src/modules/web-ui-message-packs/web-ui-gemini-pricing.js";
import { statusFixture } from "./activation-status-test-fixtures.js";

function translateMockPayload(payload: Record<string, unknown>, targetText: string): Record<string, unknown> {
  const translateValue = (value: unknown, field?: string): unknown => {
    if (typeof value === "string") {
      const trimmed = value.trim();
      if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
        try {
          return JSON.stringify(translateValue(JSON.parse(trimmed)));
        } catch {
          // fall through to plain string
        }
      }
      return field === "content" ? `<p>${targetText}</p>` : targetText;
    }
    if (Array.isArray(value)) return value.map((item) => translateValue(item));
    if (value && typeof value === "object") {
      return Object.fromEntries(
        Object.entries(value as Record<string, unknown>).map(([k, v]) =>
          [k, k === "id" ? v : translateValue(v, k)],
        ),
      );
    }
    return value;
  };
  if (Array.isArray(payload.translations)) {
    return {
      translations: payload.translations.map(({ key }: { key: string }) => ({ key, value: targetText })),
    };
  }
  return Object.fromEntries(
    Object.entries(payload).map(([field, value]) => [field, translateValue(value, field)]),
  );
}

test("AUTO-09B: 60s CT pacing, Civic Media no-seed recovery, Ukrainian PLP exclusion, Hebrew PLP eligibility, and stop/ownership/window/uncertainty guards", async (t) => {
  const server = await MongoMemoryReplSet.create({
    replSet: { count: 1, storageEngine: "wiredTiger" },
    instanceOpts: [{ ip: "127.0.0.1" }],
  });
  let pumping = false;
  t.after(async () => {
    pumping = false;
    setLocalizationProviderClockForTests(null);
    setLocalizationProviderSleepForTests(null);
    setLocalizationProviderPacingIntervalMsForTests(null);
    setLanguageRegistryAdminAssertOverrideForTests(null);
    setGroupedRecoveryDispatchPumpForTests(null);
    setGroupedRecoveryTimingForTests(null);
    delete process.env.HU_PLP_THIN_GEMINI_MIN_SPACING_MS;
    try { await clearThinGeminiProviderCooldown(); } catch { /* isolated cleanup */ }
    try { await haltInterruptedGroupedRecoveryPlans(); } catch { /* isolated cleanup */ }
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
  lockExplicitIsolatedMongoTestConfig({
    database: `hu_test_auto09b_${randomUUID().slice(0, 8)}`,
    uri: server.getUri(),
  });
  await connectMongoClient();
  setPublishedLocalizationPersistenceModeForTests("mongo");
  setLanguageRegistryAdminAssertOverrideForTests(async (userId) => ({
    userId,
    participantId: `${userId}-participant`,
  }));
  setGroupedRecoveryTimingForTests({ waitMs: 15_000, pollMs: 15, leaseMs: 30_000, heartbeatMs: 100 });

  // Active 60-second global provider pacing with a deterministic virtual clock.
  const PACING_MS = 60_000;
  let virtualNowMs = Date.now();
  let onSleepHook: ((ms: number) => Promise<void>) | null = null;
  setLocalizationProviderPacingIntervalMsForTests(PACING_MS);
  setLocalizationProviderClockForTests(() => virtualNowMs);
  setLocalizationProviderSleepForTests(async (ms) => {
    if (onSleepHook) {
      await onSleepHook(ms);
    }
    virtualNowMs += ms;
    await Promise.resolve();
  });

  const db = getMongoDatabase();
  const outbox = db.collection<{ envelope: string; eventId: string }>(C.outbox);
  const blogs = db.collection(C.blogPosts);
  const mediaResources = db.collection(C.mediaResources);
  const translations = db.collection(C.contentTranslations);
  const pricing = db.collection<{ _id: string; revision: string; policy: typeof WEB_UI_GEMINI_PRICING_BASELINE }>(
    C.webUiGeminiPricingPolicy,
  );
  await outbox.createIndex({ eventId: 1 }, { unique: true });
  await db.collection(C.plpAutoBuildWork).createIndex({ workKey: 1 }, { unique: true });
  await ensureTerminologyGlossarySeeded();

  const uk = statusFixture("uk").record;
  const he = statusFixture("he").record;
  await db.collection(C.languageRegistry).insertMany([
    toLanguageRegistryMongoDocument(uk),
    toLanguageRegistryMongoDocument(he),
  ]);

  const today = new Date().toISOString().slice(0, 10);
  const future = new Date(Date.now() + 7 * 86400_000).toISOString().slice(0, 10);
  const verifiedPolicy = { ...WEB_UI_GEMINI_PRICING_BASELINE, verifiedOn: today, verifyBy: future };
  let currentPricingRevision = randomUUID();
  await pricing.insertOne({ _id: MODEL, revision: currentPricingRevision, policy: verifiedPolicy });

  // Persist custom Ukrainian Trusted Media resources (leaving suspilne & european-pravda absent).
  const ukrainianResourceRows = [
    {
      id: "media-resource-c2236cde-558d-443f-a421-ac3ab490a66e",
      resourceType: "TRUSTED_MEDIA",
      scopeType: "COUNTRY",
      countryCode: "UA",
      name: "Суспільне Новини",
      logoLabel: "SN",
      websiteUrl: "https://suspilne.media/",
      categoryId: "public-broadcaster",
      description: "Суспільне Новини — головний суспільний мовник України. Власник — держава. Фінансується з держбюджету та донейтів.",
      active: true,
      sortOrder: 100,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    },
    {
      id: "media-resource-c8aaa0c0-0985-4ec3-8f14-50b0dea560fe",
      resourceType: "TRUSTED_MEDIA",
      scopeType: "COUNTRY",
      countryCode: "UA",
      name: "hromadske",
      logoLabel: "HR",
      websiteUrl: "https://hromadske.ua/",
      categoryId: "independent-media",
      description: "hromadske — незалежне українське медіа. Належить громадській організації (ГО «Громадське телебачення») та фінансується за рахунок донорів і внесків читачів.",
      active: true,
      sortOrder: 101,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    },
  ];
  await mediaResources.insertMany(ukrainianResourceRows);

  // One single-request blog post + one multi-request (2-chunk) blog post.
  const shortBlog = {
    postId: "auto09b-short-blog",
    title: "Civic dialogue summary",
    status: "published",
    excerpt: "Neighbors collaborated on clear civic standards.",
    content: "<p>Residents met to plan transparent community forums and shared records.</p>",
    updatedAt: "2026-01-01T00:00:00.000Z",
    publishedAt: "2026-01-01T00:00:00.000Z",
    originalLanguage: "en",
    authorParticipantId: "local-fixture",
    publishedVersion: 1,
  };
  const longParagraph = "<p>Democratic communities build shared resilience through transparent participation, accountable institutions, evidence-based verification, and sustained public deliberation across regions and languages.</p>";
  const longBlog = {
    postId: "auto09b-multi-chunk-blog",
    title: "Long civic governance guide",
    status: "published",
    excerpt: "A detailed guide covering verification, participation, and transparent accountability.",
    content: longParagraph.repeat(48),
    updatedAt: "2026-01-01T00:00:00.000Z",
    publishedAt: "2026-01-01T00:00:00.000Z",
    originalLanguage: "en",
    authorParticipantId: "local-fixture",
    publishedVersion: 1,
  };
  await blogs.insertMany([shortBlog, longBlog]);
  const longBlogSource = buildBlogPostTranslatableSource(longBlog);
  const longBlogPlan = planScopedCtRecovery(longBlogSource);
  assert.ok(longBlogPlan && longBlogPlan.maxRequests >= 2, `Expected multi-request blog plan, got ${longBlogPlan?.maxRequests}`);

  const fetchStartsVirtualMs: number[] = [];
  let fetchMode: "ok" | "timeout" = "ok";
  t.mock.method(globalThis, "fetch", async (url: string, init?: RequestInit) => {
    assert.equal(url, `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`);
    fetchStartsVirtualMs.push(virtualNowMs);
    if (fetchMode === "timeout") {
      throw Object.assign(new Error("mock timeout"), { name: "AbortError" });
    }
    const body = JSON.parse(String(init?.body ?? "{}"));
    const payload = JSON.parse(body.contents[0].parts[0].text) as Record<string, unknown>;
    const translated = translateMockPayload(payload, "Перекладений громадянський текст для перевірки.");
    return Response.json({
      candidates: [{ finishReason: "STOP", content: { parts: [{ text: JSON.stringify(translated) }] } }],
      usageMetadata: { promptTokenCount: 150, candidatesTokenCount: 40, thoughtsTokenCount: 5 },
    });
  });

  const handled = new Set<string>();
  setGroupedRecoveryDispatchPumpForTests(async () => {
    if (!pumping) return;
    const rows = await outbox.find({ eventId: { $regex: "^scoped-ct-warm:" } }).toArray();
    for (const row of rows) {
      if (handled.has(row.eventId)) continue;
      handled.add(row.eventId);
      await handleContentTranslationWarmRequestedEvent(JSON.parse(row.envelope) as DomainEvent<Record<string, unknown>>);
    }
    for (;;) {
      const pacing = await readLocalizationProviderPacing();
      if (pacing.blocked && pacing.nextProviderRequestAt) {
        await waitForLocalizationProviderPacingWindow(pacing.nextProviderRequestAt);
      }
      const claimed = await claimNextPlpAutoBuildWork({ skipProviderAdmission: true });
      if (!claimed) break;
      const result = await processScopedPlpAutoBuildWork(claimed);
      await finishScopedPlpAutoBuildWork(claimed.workKey, result);
    }
  });

  async function waitForPlan(planId: string, states: readonly string[]) {
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
      const plan = await readGroupedLocalizationRecoveryPlan({ actorUserId: "admin", planId });
      if (states.includes(plan.state)) return plan;
      await new Promise((resolve) => setTimeout(resolve, 15));
    }
    return readGroupedLocalizationRecoveryPlan({ actorUserId: "admin", planId });
  }

  // ---------------------------------------------------------------------------
  // 1. Discovery: Civic Media eligible (no-seed), Ukrainian-source uk PLP excluded, Hebrew PLP eligible
  // ---------------------------------------------------------------------------
  const discoveredPlan = await buildGroupedLocalizationRecoveryPlan({
    actorUserId: "admin",
    languageIds: [uk.languageId, he.languageId],
  });
  assert.equal(discoveredPlan.discovery, "complete");
  assert.equal(fetchStartsVirtualMs.length, 0);

  // Civic Media CT is included for both uk and he, and suspilne/european-pravda remain absent (no-seed).
  assert.equal(
    discoveredPlan.items.some((item) => item.identity.owner === "ct" && item.identity.kind === "civic_media" && item.identity.locale === "uk"),
    true,
  );
  assert.equal(
    discoveredPlan.items.some((item) => item.identity.owner === "ct" && item.identity.kind === "civic_media" && item.identity.locale === "he"),
    true,
  );
  assert.equal(await mediaResources.countDocuments({ id: { $in: ["suspilne", "european-pravda"] } }), 0);

  // Both Ukrainian-source custom resources are excluded for uk with PLP_SOURCE_ALREADY_IN_TARGET_LANGUAGE.
  for (const row of ukrainianResourceRows) {
    assert.equal(
      discoveredPlan.items.some((item) =>
        item.identity.owner === "plp" && item.identity.locale === "uk" && item.identity.sourceId === row.id),
      false,
    );
    assert.equal(
      discoveredPlan.exclusions.some((entry) =>
        entry.owner === "plp" && entry.locale === "uk" && entry.sourceId === row.id &&
        entry.reason === "PLP_SOURCE_ALREADY_IN_TARGET_LANGUAGE"),
      true,
    );
  }
  // Hebrew target for the exact same Ukrainian-source resource (Суспільне Новини) remains eligible.
  assert.equal(
    discoveredPlan.items.some((item) =>
      item.identity.owner === "plp" &&
      item.identity.locale === "he" &&
      item.identity.sourceId === "media-resource-c2236cde-558d-443f-a421-ac3ab490a66e"),
    true,
  );

  // ---------------------------------------------------------------------------
  // 2. Authorization window guard: multi-request CT rejected when pacing + timeout exceeds RECOVERY_EXECUTION_TTL_MS
  // ---------------------------------------------------------------------------
  setLocalizationProviderPacingIntervalMsForTests(15 * 60_000);
  const shortWindowPreview = await previewScopedLocalizationRecovery({
    actorUserId: "admin",
    languageId: uk.languageId,
    identity: {
      owner: "ct",
      locale: "uk",
      kind: "blog_post",
      sourceId: longBlog.postId,
      version: longBlogSource.sourceVersion,
    },
  });
  assert.equal(shortWindowPreview.state, "excluded");
  assert.match(shortWindowPreview.reason, /authorization window/i);
  setLocalizationProviderPacingIntervalMsForTests(PACING_MS);

  // ---------------------------------------------------------------------------
  // 3. Grouped CT execution after an earlier provider request under 60s pacing (single + multi-chunk + civic_media)
  // ---------------------------------------------------------------------------
  const ukPlan = await buildGroupedLocalizationRecoveryPlan({
    actorUserId: "admin",
    languageIds: [uk.languageId],
  });
  const ukCtItems = ukPlan.items.filter((item) => item.identity.owner === "ct");
  assert.equal(ukCtItems.length, 3); // short blog (1 req), long blog (>=2 reqs), civic_media
  assert.ok(ukPlan.items.some((item) => item.identity.owner === "plp"));

  // Close the 60s pacing window right before execution starts to simulate an earlier provider request.
  const prePermit = await tryAcquireLocalizationProviderPacingPermit({
    nowMs: virtualNowMs,
    intervalMs: PACING_MS,
  });
  assert.equal(prePermit.acquired, true);

  pumping = true;
  await approveGroupedLocalizationRecoveryPlan({ actorUserId: "admin", planId: ukPlan.id });
  const completedUk = await waitForPlan(ukPlan.id, ["completed", "stopped"]);
  assert.equal(completedUk.state, "completed", completedUk.stopReason);
  assert.equal(
    completedUk.items.every((item) => item.state === "succeeded"),
    true,
    JSON.stringify(completedUk.items.filter((item) => item.state !== "succeeded")),
  );
  assert.equal(completedUk.consumedRequests, ukPlan.maxRequests);
  assert.ok((completedUk.observedUsdMicros ?? 0) > 0);
  assert.ok(completedUk.observedUsdMicros <= completedUk.estimatedUsdMicros);

  // Every consecutive provider request respected the 60-second global pacing policy.
  assert.equal(fetchStartsVirtualMs.length, ukPlan.maxRequests);
  for (let i = 1; i < fetchStartsVirtualMs.length; i += 1) {
    assert.ok(
      fetchStartsVirtualMs[i]! - fetchStartsVirtualMs[i - 1]! >= PACING_MS,
      `Expected >= ${PACING_MS}ms spacing between requests ${i - 1} and ${i}, got ${fetchStartsVirtualMs[i]! - fetchStartsVirtualMs[i - 1]!}`,
    );
  }

  // Persisted translations exist for short blog, multi-chunk blog, and civic_media, and trusted media inventory was untouched.
  assert.equal(
    await translations.countDocuments({
      sourceKind: "blog_post",
      sourceRecordId: longBlog.postId,
      sourceVersion: longBlogSource.sourceVersion,
      targetLanguage: "uk",
    }),
    1,
  );
  assert.equal(
    await translations.countDocuments({
      sourceKind: "civic_media",
      sourceRecordId: "civic-media-center",
      targetLanguage: "uk",
    }),
    1,
  );
  assert.equal(await mediaResources.countDocuments({ id: { $in: ["suspilne", "european-pravda"] } }), 0);

  // ---------------------------------------------------------------------------
  // 4. Stop during pacing wait: aborts cleanly without preview/approval/HTTP spend
  // ---------------------------------------------------------------------------
  await clearThinGeminiProviderCooldown();
  const stopPlan = await buildGroupedLocalizationRecoveryPlan({
    actorUserId: "admin",
    languageIds: [he.languageId],
  });
  assert.equal(stopPlan.items[0]?.identity.owner, "ct");
  await tryAcquireLocalizationProviderPacingPermit({ nowMs: virtualNowMs, intervalMs: PACING_MS });
  const fetchesBeforeStop = fetchStartsVirtualMs.length;
  let stopTriggered = false;
  onSleepHook = async () => {
    if (!stopTriggered) {
      stopTriggered = true;
      await stopGroupedLocalizationRecoveryPlan({ actorUserId: "admin", planId: stopPlan.id });
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  };
  await approveGroupedLocalizationRecoveryPlan({ actorUserId: "admin", planId: stopPlan.id });
  const stoppedPlan = await waitForPlan(stopPlan.id, ["stopped", "completed"]);
  onSleepHook = null;
  assert.equal(stoppedPlan.state, "stopped");
  assert.equal(stoppedPlan.consumedRequests, 0);
  assert.equal(fetchStartsVirtualMs.length, fetchesBeforeStop);

  // ---------------------------------------------------------------------------
  // 5. Ownership loss during pacing wait: stale executor exits with zero spend
  // ---------------------------------------------------------------------------
  await clearThinGeminiProviderCooldown();
  const ownerPlan = await buildGroupedLocalizationRecoveryPlan({
    actorUserId: "admin",
    languageIds: [he.languageId],
  });
  assert.equal(ownerPlan.items[0]?.identity.owner, "ct");
  await tryAcquireLocalizationProviderPacingPermit({ nowMs: virtualNowMs, intervalMs: PACING_MS });
  const fetchesBeforeOwnerLoss = fetchStartsVirtualMs.length;
  let ownershipStolen = false;
  onSleepHook = async () => {
    if (!ownershipStolen) {
      ownershipStolen = true;
      await groupedRecoveryFences().updateOne(
        { _id: "grouped-recovery-execution" },
        { $set: { ownerToken: "stolen-by-other-instance", fencingGeneration: 999 } },
      );
      await groupedRecoveryPlans().updateOne(
        { _id: ownerPlan.id },
        { $set: { ownerToken: "stolen-by-other-instance", fencingGeneration: 999 } },
      );
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  };
  await approveGroupedLocalizationRecoveryPlan({ actorUserId: "admin", planId: ownerPlan.id });
  await new Promise((resolve) => setTimeout(resolve, 200));
  onSleepHook = null;
  assert.equal(fetchStartsVirtualMs.length, fetchesBeforeOwnerLoss);
  // Clean up stolen fence for the remaining assertions.
  await groupedRecoveryPlans().updateOne({ _id: ownerPlan.id }, { $set: { state: "stopped" } });
  await groupedRecoveryFences().updateOne({ _id: "grouped-recovery-execution" }, { $set: { planId: null } });

  // ---------------------------------------------------------------------------
  // 6. Pricing revision change during pacing wait: post-wait revalidation stops cleanly with zero spend
  // ---------------------------------------------------------------------------
  await clearThinGeminiProviderCooldown();
  const pricingPlan = await buildGroupedLocalizationRecoveryPlan({
    actorUserId: "admin",
    languageIds: [he.languageId],
  });
  assert.equal(pricingPlan.items[0]?.identity.owner, "ct");
  await tryAcquireLocalizationProviderPacingPermit({ nowMs: virtualNowMs, intervalMs: PACING_MS });
  const fetchesBeforePricingChange = fetchStartsVirtualMs.length;
  let pricingChanged = false;
  onSleepHook = async () => {
    if (!pricingChanged) {
      pricingChanged = true;
      currentPricingRevision = randomUUID();
      await pricing.updateOne({ _id: MODEL }, { $set: { revision: currentPricingRevision } });
    }
  };
  await approveGroupedLocalizationRecoveryPlan({ actorUserId: "admin", planId: pricingPlan.id });
  const pricingStopped = await waitForPlan(pricingPlan.id, ["stopped", "completed"]);
  onSleepHook = null;
  assert.equal(pricingStopped.state, "stopped");
  assert.match(pricingStopped.stopReason ?? "", /pricing/i);
  assert.equal(fetchStartsVirtualMs.length, fetchesBeforePricingChange);

  // ---------------------------------------------------------------------------
  // 7. Uncertain HTTP timeout on first CT item is NEVER retried and stops remaining work
  // ---------------------------------------------------------------------------
  await clearThinGeminiProviderCooldown();
  const uncertainPlan = await buildGroupedLocalizationRecoveryPlan({
    actorUserId: "admin",
    languageIds: [he.languageId],
  });
  assert.equal(uncertainPlan.items[0]?.identity.owner, "ct");
  const fetchesBeforeTimeout = fetchStartsVirtualMs.length;
  fetchMode = "timeout";
  await approveGroupedLocalizationRecoveryPlan({ actorUserId: "admin", planId: uncertainPlan.id });
  const uncertainDone = await waitForPlan(uncertainPlan.id, ["stopped", "completed"]);
  fetchMode = "ok";
  assert.equal(uncertainDone.state, "stopped");
  assert.equal(fetchStartsVirtualMs.length - fetchesBeforeTimeout, 1);
  assert.equal(uncertainDone.items[0]?.state, "uncertain");
  assert.equal(uncertainDone.items[1]?.state, "stopped");
});
