import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type { LanguageActivationJobRecord } from "@hu/types";
import { MongoMemoryReplSet } from "mongodb-memory-server-core";
import { lockExplicitIsolatedMongoTestConfig } from "../../../src/infrastructure/mongodb/explicit-isolated-mongo-test.js";
import { MONGO_COLLECTIONS } from "../../../src/infrastructure/mongodb/mongo-collections.js";
import { connectMongoClient, disconnectMongoClient } from "../../../src/infrastructure/mongodb/mongo-connection.js";
import { getMongoCollection } from "../../../src/infrastructure/mongodb/mongo-database.js";
import { emptyPendingDomains } from "../../../src/modules/language/language-localization-activation/language-activation-job.domains.js";
import { saveLanguageActivationJob } from "../../../src/modules/language/language-localization-activation/language-activation-job.repository.js";
import {
  createLanguageRegistryRecord,
  ensureLanguageRegistrySeeded,
  setLanguageRegistryForceMemoryForTests,
} from "../../../src/modules/language/language-registry/index.js";
import {
  processWebUiActivationTick,
  type WebUiActivationPreparationDeps,
} from "../../../src/modules/web-ui-message-packs/web-ui-activation-preparation.js";
import {
  catalogWriteBasis,
  runWithWebUiActivationCatalogOwner,
} from "../../../src/modules/web-ui-message-packs/web-ui-catalog-write-guard.js";
import {
  compareAndSetWebUiMessagePack,
  getWebUiMessagePackByLocale,
  writePublishedWebUiSourceFingerprints,
} from "../../../src/modules/web-ui-message-packs/web-ui-message-pack.repository.js";

const now = "2026-12-24T20:00:00.000Z";
const paths = ["common.save", "common.cancel"] as const;
const deps: WebUiActivationPreparationDeps = {
  includePaths: paths,
  loadLiveTerminology: async () => "",
  loadPackagedWebUiCatalog: () => null,
  readProviderCooldown: async () => ({ active: false, cooldownUntil: null }),
  translator: async () => assert.fail("unexpected provider invocation"),
};
const checkpointDocs = () => getMongoCollection(MONGO_COLLECTIONS.languageActivationWebUiCheckpoints);

async function seedJob(locale: string): Promise<LanguageActivationJobRecord> {
  await createLanguageRegistryRecord({
    locale, englishName: locale, nativeName: locale, textDirection: "ltr",
    fallbackLocale: "en", enabled: true, contentTranslationEnabled: true,
    searchEnabled: false, seoIndexingEnabled: false, pwaPersistedReadingEnabled: false,
    uiTranslationStatus: "none",
  });
  return saveLanguageActivationJob({
    jobId: `cutover-${locale}`, locale, languageId: `test-${locale}`, generation: 1,
    status: "running", domains: emptyPendingDomains(), lastError: null, diagnosticSummary: null,
    createdAt: now, updatedAt: now, startedAt: now, completedAt: null, createdByParticipantId: null,
    searchEnabledSnapshot: false, seoIndexingEnabledSnapshot: false,
  });
}

test("guarded WEB_UI activation publication on an isolated replica set", async (t) => {
  const server = await MongoMemoryReplSet.create({
    replSet: { count: 1, storageEngine: "wiredTiger", ip: "127.0.0.1" },
  });
  const oldMode = process.env.HU_WEB_UI_CATALOG_WRITE_MODE;
  t.after(async () => {
    if (oldMode === undefined) delete process.env.HU_WEB_UI_CATALOG_WRITE_MODE;
    else process.env.HU_WEB_UI_CATALOG_WRITE_MODE = oldMode;
    setLanguageRegistryForceMemoryForTests(false);
    try { await disconnectMongoClient(); } finally { await server.stop(); }
  });
  t.mock.method(globalThis, "fetch", async () => assert.fail("live provider invoked"));
  process.env.NODE_TEST_ENV = "true";
  process.env.HU_WEB_UI_CATALOG_WRITE_MODE = "guarded";
  lockExplicitIsolatedMongoTestConfig({ database: `hu_test_web_ui_activation_${randomUUID().slice(0, 8)}`, uri: server.getUri() });
  await connectMongoClient();
  await getMongoCollection(MONGO_COLLECTIONS.webUiMessagePacks).createIndex({ localeKey: 1 }, { unique: true });
  setLanguageRegistryForceMemoryForTests(true);
  await ensureLanguageRegistrySeeded();

  const seedPartial = (locale: string) => compareAndSetWebUiMessagePack({
    locale,
    expectedRevision: null,
    messages: { common: { save: "Manual", loading: "Manual outside activation scope" } },
    sourceNote: "reviewed manually",
    updatedByParticipantId: "test-editor",
    sourceFingerprintsByPath: { "common.save": "old manual stamp", "common.loading": "unrelated stamp" },
  });

  await t.test("provider sends only missing leaves; exact committed output resumes without resend", async () => {
    const locale = "eo";
    const initial = await seedPartial(locale);
    const job = await seedJob(locale);
    const calls: string[][] = [];
    const providerDeps: WebUiActivationPreparationDeps = {
      ...deps,
      translator: async (request) => {
        const values = JSON.parse(request.text) as Record<string, string[]>;
        calls.push(Object.keys(values));
        return {
          translatedText: JSON.stringify(Object.fromEntries(
            Object.entries(values).map(([key, spans]) => [key, spans.map(() => "Nuligi")]),
          )),
          providerId: "deterministic",
          isPlaceholder: false,
        };
      },
    };
    const first = await processWebUiActivationTick({ job, deps: providerDeps });
    assert.equal(first.checkpoint?.catalogWriteBasis, catalogWriteBasis(initial));
    const second = await processWebUiActivationTick({ job, deps });
    assert.equal(second.checkpoint?.phase, "validating");
    const finished = await processWebUiActivationTick({ job, deps });
    assert.ok(finished.published);
    assert.deepEqual(calls, [["common.cancel"]]);
    const pack = await getWebUiMessagePackByLocale(locale);
    assert.deepEqual(pack?.messages, {
      common: { save: "Manual", cancel: "Nuligi", loading: "Manual outside activation scope" },
    });
    assert.equal(pack?.sourceNote, initial.sourceNote);
    assert.equal(pack?.updatedByParticipantId, initial.updatedByParticipantId);
    assert.equal(pack?.sourceFingerprintsByPath?.["common.save"], "old manual stamp");
    assert.equal(pack?.sourceFingerprintsByPath?.["common.loading"], "unrelated stamp");
    assert.match(pack?.sourceFingerprintsByPath?.["common.cancel"] ?? "", /^[a-f0-9]{64}$/);
    assert.ok(finished.checkpoint?.catalogPublicationBasis);
    await checkpointDocs().updateOne(
      { checkpointId: finished.checkpoint.checkpointId },
      { $set: { phase: "publishing" } },
    );
    const recovered = await processWebUiActivationTick({ job, deps });
    assert.equal(recovered.checkpoint?.phase, "ready");
    assert.equal(recovered.providerCalls, 0);
    assert.deepEqual(await getWebUiMessagePackByLocale(locale), pack);
    assert.ok(pack);
    await runWithWebUiActivationCatalogOwner(job, () => writePublishedWebUiSourceFingerprints({
      locale, expected: pack, sourceFingerprintsByPath: { "common.save": "post-publication stamp" }, updatedAt: now,
    }));
    await checkpointDocs().updateOne(
      { checkpointId: finished.checkpoint.checkpointId },
      { $set: { phase: "publishing" } },
    );
    const changed = await processWebUiActivationTick({ job, deps });
    assert.equal(changed.checkpoint?.phase, "failed");
    assert.equal(changed.webUi.dataReady, false);
  });

  await t.test("same revision stamp change, unknown legacy basis and changed English fail closed", async () => {
    for (const [locale, mutate] of [
      ["fy", "stamp"], ["jv", "legacy"], ["la", "source"],
    ] as const) {
      const initial = await seedPartial(locale);
      const job = await seedJob(locale);
      const first = await processWebUiActivationTick({
        job,
        deps: {
          ...deps,
          // Persist the checkpoint without starting a provider.
          readProviderCooldown: async () => ({ active: true, cooldownUntil: "2099-01-01T00:00:00Z" }),
        },
      });
      assert.ok(first.checkpoint?.catalogWriteBasis);
      if (mutate === "stamp") {
        const changed = await runWithWebUiActivationCatalogOwner(job, () => writePublishedWebUiSourceFingerprints({
          locale, expected: initial, sourceFingerprintsByPath: { "common.save": "another stamp" }, updatedAt: now,
        }));
        assert.equal(changed?.revision, initial.revision);
      } else if (mutate === "legacy") {
        await checkpointDocs().updateOne({ checkpointId: first.checkpoint.checkpointId }, { $unset: { catalogWriteBasis: "" } });
        await assert.rejects(processWebUiActivationTick({ job, deps }), /Legacy WEB_UI checkpoint ownership cannot be verified/);
        assert.equal((await checkpointDocs().findOne({ checkpointId: first.checkpoint.checkpointId }))?.phase, first.checkpoint.phase);
        assert.equal((await getWebUiMessagePackByLocale(locale))?.revision, initial.revision);
        continue;
      }
      const result = await processWebUiActivationTick({
        job,
        deps: mutate === "source" ? { ...deps, includePaths: [...paths, "common.loading"] } : deps,
      });
      assert.equal(result.checkpoint?.phase, "failed");
      assert.equal(result.webUi.dataReady, false);
      assert.equal(result.providerCalls, 0);
      assert.equal((await getWebUiMessagePackByLocale(locale))?.revision, initial.revision);
    }
  });

  await t.test("packaged adoption adds missing scoped values and preserves unstamped manual ones", async () => {
    const locale = "oc";
    const initial = await seedPartial(locale);
    const job = await seedJob(locale);
    const result = await processWebUiActivationTick({
      job,
      deps: {
        ...deps,
        loadPackagedWebUiCatalog: () => ({ common: { save: "Enregistrar", cancel: "Anullar", loading: "Cargament…" } }),
      },
    });
    assert.ok(result.published);
    assert.equal(result.providerCalls, 0);
    const pack = await getWebUiMessagePackByLocale(locale);
    assert.deepEqual(pack?.messages, {
      common: { save: "Manual", cancel: "Anullar", loading: "Manual outside activation scope" },
    });
    assert.equal(pack?.sourceNote, initial.sourceNote);
    assert.deepEqual(pack?.sourceFingerprintsByPath, initial.sourceFingerprintsByPath);
  });

  await t.test("guarded activation can adopt a legitimate first pack", async () => {
    const locale = "tt";
    const job = await seedJob(locale);
    const messages = { common: { save: "Сакларга", cancel: "Баш тартырга" } };
    const result = await processWebUiActivationTick({
      job, deps: { ...deps, loadPackagedWebUiCatalog: () => messages },
    });
    assert.ok(result.published);
    assert.equal(result.providerCalls, 0);
    const pack = await getWebUiMessagePackByLocale(locale);
    assert.equal(pack?.revision, 1);
    assert.deepEqual(pack?.messages, messages);
  });
});
