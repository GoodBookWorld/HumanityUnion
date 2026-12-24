import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type { LocalizationGeminiPricingSettings, LocalizationGeminiPricingUpdate } from "@hu/types";
import type { Request, Response } from "express";
import { MongoMemoryReplSet } from "mongodb-memory-server-core";

import { lockExplicitIsolatedMongoTestConfig } from "../../../src/infrastructure/mongodb/explicit-isolated-mongo-test.js";
import { MONGO_COLLECTIONS } from "../../../src/infrastructure/mongodb/mongo-collections.js";
import { connectMongoClient, disconnectMongoClient } from "../../../src/infrastructure/mongodb/mongo-connection.js";
import { getMongoCollection } from "../../../src/infrastructure/mongodb/mongo-database.js";
import { setForceEnqueueFailureForTests } from "../../../src/infrastructure/outbox/outbox.repository.js";
import { listAdministrationAuditsForTarget } from "../../../src/modules/administration/audit.service.js";
import { setFindAuthUserByIdForTests } from "../../../src/modules/auth/auth-user.repository.js";
import { createAccessToken } from "../../../src/modules/auth/auth-tokens.js";
import adminLanguagesRouter from "../../../src/modules/language/language-registry/admin-languages.routes.js";
import { seedWebUiGeminiPricingBaseline } from "../../../src/modules/web-ui-message-packs/web-ui-gemini-pricing.js";
import { getWebUiPreparationProvider } from "../../../src/modules/web-ui-message-packs/web-ui-preparation-provider.js";

const model = "gemini-3.5-flash-lite";
const env = {
  WEB_UI_GEMINI_PREPARATION_MODE: "estimated-allowance",
  TRANSLATION_PROVIDER: "gemini", TRANSLATION_GEMINI_MODEL: model, GEMINI_API_KEY: "not-a-real-key",
};
const auditTarget = { targetType: "localization_gemini_pricing", targetId: model };
const path = "/localization-settings/gemini-pricing";

function request(role?: "admin" | "member", body?: unknown) {
  const token = role && createAccessToken({
    sub: role, memberId: `person-${role}`, role, displayName: role, email: `${role}@example.test`,
  });
  return new Promise<{ status: number; data: LocalizationGeminiPricingSettings | null }>((resolve, reject) => {
    let status = 200;
    const req = {
      method: body === undefined ? "GET" : "PUT", path, url: path,
      headers: token ? { authorization: `Bearer ${token}` } : {}, body,
    } as Request;
    const res = {
      status(code: number) { status = code; return this; },
      set() { return this; },
      json({ data }: { data: LocalizationGeminiPricingSettings | null }) {
        resolve({ status, data });
        return this;
      },
    } as Response;
    adminLanguagesRouter(req, res, (error?: unknown) => reject(error ?? new Error("Route not handled")));
  });
}

test("admin Gemini pricing is validated, durable, conflict-safe and audited atomically", async (t) => {
  const mongo = await MongoMemoryReplSet.create({
    replSet: { count: 1, storageEngine: "wiredTiger" },
    instanceOpts: [{ ip: "127.0.0.1" }],
  });
  t.after(async () => {
    setForceEnqueueFailureForTests(false);
    setFindAuthUserByIdForTests(null);
    try { await disconnectMongoClient(); } finally { await mongo.stop(); }
  });
  process.env.NODE_TEST_ENV = "true";
  lockExplicitIsolatedMongoTestConfig({
    database: `hu_test_gemini_pricing_${randomUUID().slice(0, 8)}`,
    uri: mongo.getUri(),
  });
  await connectMongoClient();
  const forbiddenTransport = t.mock.method(globalThis, "fetch", async () => assert.fail("No provider requests"));
  const oldDate = "2026-12-24T20:00:00Z";
  let now = Date.parse(oldDate);
  t.mock.method(Date, "now", () => now);
  setFindAuthUserByIdForTests(async (id) => ({
    userId: id, status: "active", role: id === "admin" ? "admin" : "member",
    memberId: `person-${id}`, email: `${id}@example.test`, displayName: id,
    passwordHash: "", emailVerificationStatus: "verified", createdAt: oldDate, updatedAt: oldDate,
  }));
  assert.equal((await request()).status, 401);
  assert.equal((await request(undefined, {})).status, 401);
  assert.equal((await request("member")).status, 403);
  assert.equal((await request("member", {})).status, 403);
  assert.equal((await request("admin")).data?.status, "missing");
  assert.equal(await getWebUiPreparationProvider(env), null);

  await Promise.all([seedWebUiGeminiPricingBaseline(), seedWebUiGeminiPricingBaseline()]);
  const baseline = (await request("admin")).data!;
  assert.equal(baseline.status, "current");
  assert.deepEqual(baseline.policy, {
    model, inputMicrosPerMillion: 300_000, generatedMicrosPerMillion: 2_500_000,
    sourceUrl: `https://ai.google.dev/gemini-api/docs/models/${model}`,
    verifiedOn: "2026-12-24", verifyBy: "2027-01-01",
  });
  assert.equal((await getWebUiPreparationProvider(env))?.policy.maxAttemptCostMicros, 7_520);
  const { model: _model, ...baselineFields } = baseline.policy;
  const input: LocalizationGeminiPricingUpdate = {
    ...baselineFields, revision: baseline.revision, confirmedVerification: true,
    sourceUrl: "https://ai.google.dev/gemini-api/docs/pricing",
    verifiedOn: "2027-01-01", verifyBy: "2027-02-01",
    inputMicrosPerMillion: 350_000, generatedMicrosPerMillion: 3_000_000,
  };
  now = Date.parse("2027-01-01T00:00:00Z");
  assert.equal((await request("admin")).data?.status, "expired");
  assert.equal(await getWebUiPreparationProvider(env), null);
  await seedWebUiGeminiPricingBaseline();
  assert.equal((await request("admin")).data?.revision, baseline.revision);
  for (const invalid of [
    { confirmedVerification: false }, { inputMicrosPerMillion: 0 }, { generatedMicrosPerMillion: 5.5 },
    { sourceUrl: "https://ai.google.dev.example.test/gemini-api/docs/pricing" },
    { sourceUrl: `${input.sourceUrl}?key=secret` },
    { verifiedOn: "2027-01-02" }, { verifiedOn: "2026-12-24" }, { verifyBy: "2027-02-29" },
    { verifyBy: "2026-12-31" }, { model: "another-model" },
  ]) {
    assert.equal((await request("admin", { ...input, ...invalid })).status, 400);
  }
  assert.deepEqual(await listAdministrationAuditsForTarget(auditTarget), []);
  setForceEnqueueFailureForTests(true);
  assert.equal((await request("admin", input)).status, 503);
  assert.equal((await request("admin")).data?.revision, baseline.revision);
  assert.deepEqual(await listAdministrationAuditsForTarget(auditTarget), []);
  setForceEnqueueFailureForTests(false);

  const competing = await Promise.all([
    request("admin", input),
    request("admin", { ...input, verifyBy: "2027-02-02" }),
  ]);
  assert.deepEqual(competing.map((entry) => entry.status).sort(), [200, 409]);
  const saved = competing.find((entry) => entry.status === 200)!.data!;
  assert.notEqual(saved.revision, baseline.revision);
  assert.equal((await request("admin", input)).status, 409);
  await disconnectMongoClient();
  await connectMongoClient();
  assert.deepEqual((await request("admin")).data, saved);
  const provider = await getWebUiPreparationProvider(env);
  assert.equal(provider?.policy.priceRevision, saved.revision);
  assert.equal(provider?.policy.maxAttemptCostMicros, 8_944);
  const audits = await listAdministrationAuditsForTarget(auditTarget);
  assert.equal(audits.length, 1);
  assert.equal(audits[0]?.action, "localization.gemini_pricing.update");
  assert.equal(audits[0]?.actorParticipantId, "person-admin");
  assert.match(audits[0]?.beforeSummary ?? "", /input=300000/);
  assert.match(audits[0]?.afterSummary ?? "", /input=350000.*output\+thinking=3000000/);

  const collection = getMongoCollection(MONGO_COLLECTIONS.webUiGeminiPricingPolicy);
  await collection.updateOne({}, { $set: { "policy.inputMicrosPerMillion": -1 } });
  assert.equal((await request("admin")).data?.status, "invalid");
  assert.equal(await getWebUiPreparationProvider(env), null);
  now = Date.parse(oldDate);
  await collection.deleteOne({});
  await seedWebUiGeminiPricingBaseline();
  assert.equal((await request("admin")).data?.status, "missing");
  assert.equal(await getWebUiPreparationProvider(env), null);
  assert.equal(forbiddenTransport.mock.callCount(), 0);
});
