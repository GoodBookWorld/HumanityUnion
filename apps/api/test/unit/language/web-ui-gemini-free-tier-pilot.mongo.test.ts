import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";

import { MongoClient } from "mongodb";
import { MongoMemoryServer } from "mongodb-memory-server-core";

import { readFreeTierPilotOptions, runFreeTierPilot } from "../../../scripts/pilot-web-ui-gemini-free-tier.js";
import { MONGO_COLLECTIONS } from "../../../src/infrastructure/mongodb/mongo-collections.js";
import { setLocalizationProviderPacingIntervalMsForTests } from "../../../src/modules/language/localization-provider-governor.js";
import { resetThinGeminiProviderStateForTests } from "../../../src/modules/language/media-plp-materializer/thin-gemini-provider-state.js";
import { translationReviewDigest } from "../../../src/modules/web-ui-message-packs/plan-translation-review.js";
import type { WebUiPreparationLedger } from "../../../src/modules/web-ui-message-packs/web-ui-preparation-contract.js";
import { getWebUiPreparationProvider } from "../../../src/modules/web-ui-message-packs/web-ui-preparation-provider.js";

const confirm = "--run-confirmed-free-tier";
const key = "test-key-not-real";
const dbName = "hu_test_web_ui_gemini_free_pilot";
const url = "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent";

beforeEach(() => {
  setLocalizationProviderPacingIntervalMsForTests(0);
  resetThinGeminiProviderStateForTests();
});
afterEach(() => {
  setLocalizationProviderPacingIntervalMsForTests(null);
  resetThinGeminiProviderStateForTests();
});

test("the local CLI defaults to preview and rejects app credentials, production and untrusted Mongo options", async () => {
  assert.equal(readFreeTierPilotOptions([], {}), null);
  assert.throws(() => readFreeTierPilotOptions(["--run"], {}), /confirming/);
  assert.throws(() => readFreeTierPilotOptions([confirm], { GEMINI_API_KEY: key }), /separate Free Tier key/);
  const env = { HU_GEMINI_FREE_PILOT_API_KEY: key };
  assert.throws(() => readFreeTierPilotOptions([confirm], { ...env, GEMINI_API_KEY: key }), /separate Free Tier key/);
  assert.throws(() => readFreeTierPilotOptions([confirm], { ...env, NODE_ENV: "production" }), /local only/);
  assert.throws(() => readFreeTierPilotOptions([confirm], { ...env, HU_GEMINI_FREE_PILOT_MONGO_PORT: "27017" }), /dedicated/);
  assert.throws(() => readFreeTierPilotOptions([confirm], { ...env, HU_GEMINI_FREE_PILOT_MONGO_PORT: "host:27028" }), /dedicated/);
  assert.equal(await getWebUiPreparationProvider({}), null);
});

test("the isolated schema-free run prepares three unsigned drafts in four sequential generations", async (t) => {
  const mongo = await MongoMemoryServer.create({ instance: { ip: "127.0.0.1" } });
  t.after(() => mongo.stop());
  const originalMongoUri = process.env.MONGODB_URI;
  const originalDbName = process.env.MONGODB_DATABASE;
  const env = { HU_GEMINI_FREE_PILOT_API_KEY: key, HU_GEMINI_FREE_PILOT_MONGO_PORT: new URL(mongo.getUri()).port };
  const opts = readFreeTierPilotOptions([confirm], env)!;
  const db = await MongoClient.connect(mongo.getUri());
  t.after(() => db.close());
  const ledger = db.db(dbName).collection<WebUiPreparationLedger>(MONGO_COLLECTIONS.webUiPreparationLedger);
  const digests: string[] = [];
  const replies: Record<string, string[]>[] = [
    {},
    { "navigation.pilotPlural": ["نتيجة واحدة", " نتائج"] },
    { "navigation.pilotPlain": ["Abrir lista"] },
    { "navigation.pilotPlaceholder": ["Abrir "] },
  ];
  const keys = [
    ["navigation.pilotPlural"], ["navigation.pilotPlural"],
    ["navigation.pilotPlaceholder", "navigation.pilotPlain"], ["navigation.pilotPlaceholder"],
  ];
  let inFlight = 0;
  const providerErrors: unknown[] = [];
  const fetch = t.mock.method(globalThis, "fetch", async (...[endpoint, options]: Parameters<typeof globalThis.fetch>) => {
    try {
      assert.equal(endpoint, url); // No count, model substitution or fallback endpoint.
      assert.equal(options?.redirect, "error");
      assert.equal(new Headers(options?.headers).get("x-goog-api-key"), key);
      assert.equal(++inFlight, 1);
      const body = String(options?.body);
      const request = JSON.parse(body);
      assert.deepEqual(request.generationConfig, {
        candidateCount: 1, responseMimeType: "application/json", maxOutputTokens: 2_048,
        thinkingConfig: { thinkingLevel: "MINIMAL" },
      });
      assert.equal(request.serviceTier, "standard");
      assert.equal(request.tools, undefined);
      assert.equal(request.cachedContent, undefined);
      const i = digests.length;
      const system = request.systemInstruction.parts[0].text;
      assert.match(system, /Glossary/);
      assert.match(system, /Each value must be a JSON array of strings/);
      assert.ok(system.includes(`Target locale: ${i < 2 ? "ar" : "es"}.`));
      assert.deepEqual(Object.keys(JSON.parse(request.contents[0].parts[0].text)).sort(), keys[i]);
      const digest = translationReviewDigest(["gemini-3.5-flash-lite", body]);
      const state = await ledger.findOne({});
      assert.equal(state?.active?.attempts.length, i + 1);
      assert.equal(state?.active?.attempts.at(-1)?.status, "reserved");
      assert.equal(state?.active?.attempts.at(-1)?.requestDigest, digest);
      assert.equal(state?.active?.attempts.at(-1)?.reservedMicros, 0);
      assert.ok(replies[i]);
      digests.push(digest);
      return Response.json({
        candidates: [{ finishReason: "STOP", content: { parts: [{ text: JSON.stringify(replies[i]) }] } }],
        ...(i !== 0 && { usageMetadata: { promptTokenCount: 900, candidatesTokenCount: 12, thoughtsTokenCount: 2 } }),
      });
    } catch (error) {
      providerErrors.push(error);
      throw error;
    } finally {
      inFlight--;
    }
  });

  const report = await runFreeTierPilot(opts);
  assert.ifError(providerErrors[0]);
  assert.equal(process.env.MONGODB_URI, originalMongoUri);
  assert.equal(process.env.MONGODB_DATABASE, originalDbName);
  assert.equal(report.status, "complete");
  assert.equal(report.generationAttemptsReserved, 4);
  assert.equal(report.estimatedGeminiCostUsd, 0);
  assert.equal(report.actualBillingVerified, false);
  assert.deepEqual(report.observedUsageByAttempt, [
    null, ...Array.from({ length: 3 }, () => ({ inputTokens: 900, outputTokens: 12, thinkingTokens: 2 })),
  ]);
  assert.equal(report.published, false);
  assert.equal(report.approvalCreated, false);
  assert.deepEqual(report.reviewEvidence.flatMap(({ entries }) => entries.map(({ locale, operation, target }) =>
    [locale, operation, target],
  )), [
    ["ar", "insert", "{count, plural, one {نتيجة واحدة} other {# نتائج}}"],
    ["es", "insert", "Abrir {page}"],
    ["es", "insert", "Abrir lista"],
  ]);
  assert.deepEqual((await db.db(dbName).listCollections().toArray()).map(({ name }) => name), [MONGO_COLLECTIONS.webUiPreparationLedger]);
  assert.equal((await runFreeTierPilot(opts)).alreadyStarted, true);
  assert.equal(fetch.mock.callCount(), 4);
});

test("an uncertain dispatch stays quarantined across invocations; other pilot keys are not dispatched", async (t) => {
  const mongo = await MongoMemoryServer.create({ instance: { ip: "127.0.0.1" } });
  t.after(() => mongo.stop());
  const opts = readFreeTierPilotOptions([confirm], {
    HU_GEMINI_FREE_PILOT_API_KEY: key, HU_GEMINI_FREE_PILOT_MONGO_PORT: new URL(mongo.getUri()).port,
  })!;
  const fetch = t.mock.method(globalThis, "fetch", async () => { throw new Error("transport interrupted"); });
  const report = await runFreeTierPilot(opts);
  assert.equal(report.status, "uncertain");
  assert.equal(report.providerErrorCode, "network_failure");
  assert.equal(report.generationAttemptsReserved, 1);
  assert.deepEqual(report.observedUsageByAttempt, [null]);
  assert.deepEqual(report.reviewEvidence, []);
  const replay = await runFreeTierPilot(opts);
  assert.equal(replay.alreadyStarted, true);
  assert.equal(replay.status, "uncertain");
  assert.equal(fetch.mock.callCount(), 1);
});
