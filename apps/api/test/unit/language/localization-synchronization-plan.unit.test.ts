import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";

import {
  emptyLanguageLocalizationCountBucket,
  emptyPwaCivicCoverageScalars,
  type LanguageActivationJobRecord,
  type LanguageRegistryRecord,
  type LocalizationPreparedPublicationResult,
  type LocalizationSynchronizationPlan,
  type WebUiMessagePackRecord,
  type WebUiMessageTree,
} from "@hu/types";
import type { Request, Response } from "express";

import {
  AdministrationForbiddenError,
  AdministrationUnauthorizedError,
} from "../../../src/modules/administration/administration.errors.js";
import { setAuthUserLookupOverrideForTests } from "../../../src/modules/auth/auth-active-account-gate.js";
import { createAccessToken } from "../../../src/modules/auth/auth-tokens.js";
import { listContentTranslationWarmMemoryPendingForTests } from "../../../src/modules/language/content-translation-warm-enqueue.js";
import { emptyPendingDomains } from "../../../src/modules/language/language-localization-activation/language-activation-job.domains.js";
import {
  getActiveLanguageActivationJobByLocale,
  listLanguageActivationJobs,
  resetLanguageActivationJobStoreForTests,
  saveLanguageActivationJob,
  setLanguageActivationJobForceMemoryForTests,
} from "../../../src/modules/language/language-localization-activation/language-activation-job.repository.js";
import adminLanguagesRouter from "../../../src/modules/language/language-registry/admin-languages.routes.js";
import {
  createLanguageRegistryRecord,
  ensureLanguageRegistrySeeded,
  listPersistedLanguageRegistry,
  resetLanguageRegistryStoreForTests,
  setLanguageRegistryForceMemoryForTests,
  updateLanguageRegistryRecord,
} from "../../../src/modules/language/language-registry/language-registry.repository.js";
import { setLanguageRegistryAdminAssertOverrideForTests } from "../../../src/modules/language/language-registry/language-registry.service.js";
import { planLocalizationSynchronization } from "../../../src/modules/language/localization-synchronization-plan.service.js";
import {
  prepareCatalogSource,
  readPackagedCatalog,
} from "../../../src/modules/web-ui-message-packs/observe-web-ui-synchronization.js";
import { fingerprintWebUiEnglishLeaf } from "../../../src/modules/web-ui-message-packs/web-ui-draft-builder.js";
import { readWebUiMessagePath } from "../../../src/modules/web-ui-message-packs/web-ui-leaf-reuse.js";
import {
  getPublishedWebUiMessagePackByLocale,
  listWebUiMessagePacks,
  resetWebUiMessagePackStoreForTests,
  setWebUiMessagePackForceMemoryForTests,
  upsertWebUiMessagePack,
} from "../../../src/modules/web-ui-message-packs/web-ui-message-pack.repository.js";
import { setWebUiMessagePackAdminAssertOverrideForTests } from "../../../src/modules/web-ui-message-packs/web-ui-message-pack.service.js";

const now = "2026-03-01T00:00:00Z";
const registry: LanguageRegistryRecord = {
  languageId: "test-ar",
  locale: "ar",
  languageCode: "ar",
  englishName: "Arabic",
  nativeName: "العربية",
  textDirection: "rtl",
  fallbackLocale: "en",
  enabled: true,
  uiTranslationStatus: "partial",
  contentTranslationEnabled: true,
  searchEnabled: true,
  seoIndexingEnabled: false,
  pwaPersistedReadingEnabled: false,
  aliases: [],
  providerMappings: {},
  createdAt: now,
  updatedAt: now,
};
const english = {
  workspace: {
    a: "Save",
    b: "Added",
    c: "Count {limit, number}",
    d: "Changed",
    e: "OK",
    f: "Missing",
  },
};
const source = prepareCatalogSource(english, "checkout_web_english");

function pack(
  messages: WebUiMessageTree,
  sourceFingerprintsByPath?: WebUiMessagePackRecord["sourceFingerprintsByPath"],
): WebUiMessagePackRecord {
  return {
    locale: "ar",
    packId: "pack",
    revision: 3,
    status: "published",
    messages,
    sourceFingerprintsByPath,
    createdAt: now,
    updatedAt: now,
  };
}

function activation(status: LanguageActivationJobRecord["status"]): LanguageActivationJobRecord {
  return {
    jobId: "activation",
    locale: registry.locale,
    languageId: registry.languageId,
    generation: 1,
    status,
    domains: emptyPendingDomains(),
    lastError: null,
    diagnosticSummary: null,
    createdAt: now,
    updatedAt: now,
    startedAt: null,
    completedAt: null,
    createdByParticipantId: null,
    searchEnabledSnapshot: true,
    seoIndexingEnabledSnapshot: false,
  };
}

function coverage() {
  const ct = { ...emptyLanguageLocalizationCountBucket(), current: 4, activeWork: 2, failed: 1 };
  const plpMedia = { ...emptyLanguageLocalizationCountBucket(), current: 5, pending: 3 };
  return {
    locale: registry.locale,
    ct,
    plpMedia,
    coverage: { ...emptyPwaCivicCoverageScalars(), coverageMeasurement: "complete" as const },
    kindRows: [
      {
        kindId: "initiative",
        status: "measured" as const,
        counts: ct,
        reason: null,
        ownership: "CT_OWNED" as const,
      },
      {
        kindId: "civic_media_editorial",
        status: "measured" as const,
        counts: plpMedia,
        reason: null,
        ownership: "PLP_OWNED" as const,
      },
    ],
    PROVIDER_CALLS: 0 as const,
    WRITES_PERFORMED: 0 as const,
    usedFullCorpusHydrate: false as const,
    readinessModel: "presentation_coverage" as const,
  };
}

type Readers = NonNullable<Parameters<typeof planLocalizationSynchronization>[1]>;
const testReaders = (overrides: Partial<Readers> = {}): Readers => ({
  listLanguages: async () => [registry],
  catalogInputs: () => ({
    source,
    parity: { ok: true, discrepancies: [] },
    englishPackage: { status: "available", messages: english },
  }),
  packaged: () => ({
    status: "available",
    messages: {
      workspace: {
        a: "حفظ",
        b: "جديد",
        c: "العدد {limit, number}",
        d: "تغيير",
        e: "OK",
      },
    },
  }),
  published: async () =>
    pack(
      { workspace: { a: "حفظ", c: "العدد", d: "قديم", e: "OK" } },
      {
        "workspace.a": fingerprintWebUiEnglishLeaf("Save"),
        "workspace.d": fingerprintWebUiEnglishLeaf("Old source"),
      },
    ),
  activation: async () => null,
  measureCoverage: async () => coverage(),
  plpJobs: async () => ({ sampled: 0, pending: 0, running: 0, failed: 0 }),
  isFrozen: () => false,
  ...overrides,
});

describe("localization synchronization planner", () => {
  it("reports catalog ownership independently of a waiting parent and its content work", async () => {
    const request = { actorUserId: "admin", contentLanguageId: registry.languageId };
    const job = activation("waiting_for_data");
    const legacy = (await planLocalizationSynchronization(request, testReaders({
      activation: async () => job,
      writeMode: () => "legacy",
      writeAvailability: async () => assert.fail("Legacy catalog planning must not inspect ownership"),
    }))).languages[0]!;
    const guarded = (await planLocalizationSynchronization(request, testReaders({
      activation: async () => job,
      writeMode: () => "guarded",
      writeAvailability: async () => ({ state: "available", epoch: 0 }),
    }))).languages[0]!;
    assert.deepEqual(legacy.catalog.writeAvailability, { mode: "legacy", state: "activation_blocked" });
    assert.deepEqual(guarded.catalog.writeAvailability, { mode: "guarded", state: "available" });
    assert.deepEqual(guarded.activation, legacy.activation);
    assert.equal(guarded.activation.status, "waiting_for_data");
    assert.deepEqual(guarded.content, legacy.content);
    assert.deepEqual(guarded.catalog.counts, legacy.catalog.counts);
  });

  it("reports evidence-backed currentness without overwriting manual wording or running coverage on overview", async () => {
    const different = {
      workspace: { a: "إبقاء", b: "أضيف", c: "{limit, number}", d: "تغير", e: "OK", f: "مفقود" },
    };
    const current = Object.fromEntries(source.leaves.map((leaf) => [leaf.key, leaf.fingerprint]));
    const plan = await planLocalizationSynchronization(
      { actorUserId: "admin" },
      testReaders({
        published: async () => pack(different, current),
        listLanguages: async () => [
          registry,
          { ...registry, languageId: "off", locale: "de", enabled: false },
        ],
        measureCoverage: async () => assert.fail("Overview must not measure content"),
      }),
    );
    assert.equal(plan.health, "up_to_date");
    assert.equal(plan.parity.deployment, "unverified");
    assert.equal(plan.languages.length, 1);
    assert.equal(plan.languages[0]!.catalog.counts?.current, 6);
    assert.deepEqual(plan.languages[0]!.issues, []);
    assert.equal(plan.languages[0]!.content.status, "not_checked");
  });

  it("separates missing, selectable packaged additions, invalid, stale and unverified values", async () => {
    const plan = await planLocalizationSynchronization({ actorUserId: "admin" }, testReaders());
    const { catalog, issues } = plan.languages[0]!;
    assert.deepEqual(catalog.counts, {
      required: 6,
      current: 1,
      missing: 2,
      stale: 1,
      unverified: 1,
      invalid: 1,
      packagedCandidates: 1,
      readyToPublish: null,
    });
    const prepared = issues.find((issue) => issue.type === "prepared_unpublished");
    assert.deepEqual(prepared?.sampleKeys, ["workspace.b"]);
    assert.equal(prepared?.futureAutomationEligible, false);
    assert.equal(prepared?.requiresAdministrator, true);
    assert.equal(prepared?.translationGeneration, "unknown");
    assert.equal(prepared?.publishedRevision, 3);
    assert.equal(prepared?.sourceRevision, plan.source.revision);
    assert.deepEqual(issues.find((issue) => issue.type === "unverified_translations")?.sampleKeys, [
      "workspace.e",
    ]);
    assert.deepEqual(issues.find((issue) => issue.type === "stale_translations")?.sampleKeys, [
      "workspace.d",
    ]);
  });

  it("does not offer unreviewed English copies, protected paths, or structurally incompatible insertions", async () => {
    const legalPublic = { title: "Privacy" };
    const selectedSource = prepareCatalogSource(
      { ...english, legalPublic },
      "checkout_web_english",
    );
    assert.ok(selectedSource.leaves.some((leaf) => leaf.key === "legalPublic.title"));
    const plan = await planLocalizationSynchronization(
      { actorUserId: "admin" },
      testReaders({
        catalogInputs: () => ({
          source: selectedSource,
          parity: { ok: true, discrepancies: [] },
          englishPackage: { status: "available", messages: english },
        }),
        packaged: () => ({
          status: "available",
          messages: {
            workspace: {
              a: "Save",
              c: "عدد",
              d: "جديد",
              f: "Missing",
            },
            legalPublic: { title: "الخصوصية" },
          },
        }),
        published: async () => pack({ workspace: { d: "تصحيح" } }, { "workspace.d": "legacy" }),
      }),
    );
    assert.equal(plan.languages[0]!.catalog.counts?.readyToPublish, 0);
    assert.equal(plan.languages[0]!.catalog.counts?.unverified, 1);
  });

  it("requires a deployment for observed English package drift and blocks packaged insertion candidates", async () => {
    const plan = await planLocalizationSynchronization(
      { actorUserId: "admin" },
      testReaders({
        catalogInputs: () => ({
          ...testReaders().catalogInputs(),
          parity: {
            ok: false,
            discrepancies: [
              { locale: "en", path: "workspace.b", kind: "missing-key", detail: "fixture" },
            ],
          },
        }),
      }),
    );
    assert.equal(plan.parity.checkout, "mismatch");
    assert.equal(plan.languages[0]!.catalog.counts?.readyToPublish, 0);
    const issue = plan.languages[0]!.issues.find((item) => item.type === "catalog_parity_mismatch");
    assert.equal(issue?.operation, "synchronize_catalogs_and_deploy");
    assert.equal(issue?.requiresDeployment, true);
    assert.equal(issue?.keyCount, 1);
  });

  it("keeps failed publication reads, known missing packs and unavailable source distinct", async () => {
    for (const fail of [true, false]) {
      const plan = await planLocalizationSynchronization(
        { actorUserId: "admin" },
        testReaders({
          published: async () => {
            if (fail) throw new Error("backend failed");
            return null;
          },
        }),
      );
      const row = plan.languages[0]!;
      assert.equal(row.catalog.publication, fail ? "unavailable" : "missing");
      assert.equal(row.catalog.counts, null);
      assert.equal(
        row.issues[0]?.type,
        fail ? "published_catalog_unavailable" : "published_catalog_missing",
      );
    }
    const plan = await planLocalizationSynchronization(
      { actorUserId: "admin" },
      testReaders({
        catalogInputs: () => ({
          source: prepareCatalogSource(null, "unavailable"),
          parity: null,
          englishPackage: { status: "missing", messages: null },
        }),
      }),
    );
    assert.equal(plan.languages[0]!.catalog.counts, null);
    assert.ok(plan.languages[0]!.issues.some((issue) => issue.type === "source_unavailable"));
  });

  it("does not interpret a wrong-locale or malformed publication as missing translations", async () => {
    for (const record of [
      { ...pack({}), locale: "de" },
      { ...pack({}), messages: null },
    ]) {
      const plan = await planLocalizationSynchronization(
        { actorUserId: "admin" },
        testReaders({ published: async () => record as WebUiMessagePackRecord }),
      );
      assert.equal(plan.languages[0]?.catalog.publication, "unavailable");
      assert.equal(plan.languages[0]?.catalog.counts, null);
    }
  });

  it("uses only one requested locale and separates persisted activation, pending/failed work, and current coverage", async () => {
    const measured: string[] = [];
    const plan = await planLocalizationSynchronization(
      { actorUserId: "admin", contentLanguageId: registry.languageId },
      testReaders({
        listLanguages: async () => [registry, { ...registry, languageId: "test-de", locale: "de" }],
        activation: async () => activation("waiting_for_data"),
        measureCoverage: async ({ locale }) => {
          measured.push(locale);
          return coverage();
        },
        plpJobs: async () => ({ sampled: 4, pending: 1, running: 2, failed: 1 }),
      }),
    );
    assert.deepEqual(measured, ["ar"]);
    const row = plan.languages[0]!;
    assert.equal(row.activation.status, "waiting_for_data");
    assert.equal(row.content.status, "measured");
    assert.equal(row.content.coverage[0]?.counts?.current, 4);
    assert.equal(row.content.coverage[0]?.counts?.activeWork, 2);
    assert.equal(row.content.coverage[1]?.counts?.pending, 3);
    assert.equal(row.content.plpJobs?.running, 2);
    assert.deepEqual(
      row.issues.filter((issue) => issue.type === "content_failed").map((issue) => issue.resource),
      ["content_translation", "published_presentation"],
    );
    assert.deepEqual(
      row.issues
        .filter((issue) => issue.type === "content_pending")
        .map((issue) => issue.futureAutomationEligible),
      [false, false],
    );
    assert.ok(row.issues.some((issue) => issue.type === "activation_incomplete"));
  });

  it("does not measure while frozen or turn an incomplete projection into zero coverage", async () => {
    const query = { actorUserId: "admin", contentLanguageId: registry.languageId };
    const frozen = await planLocalizationSynchronization(
      query,
      testReaders({
        isFrozen: () => true,
        measureCoverage: async () => assert.fail("Frozen content must not be measured"),
      }),
    );
    assert.equal(frozen.languages[0]!.content.status, "frozen");
    const unavailable = await planLocalizationSynchronization(
      query,
      testReaders({
        measureCoverage: async () => {
          throw new Error("measurement unavailable");
        },
        plpJobs: async () => {
          throw new Error("queue unavailable");
        },
      }),
    );
    assert.deepEqual(unavailable.languages[0]!.content, {
      status: "unavailable",
      coverage: [],
      plpJobs: null,
    });
    assert.ok(
      unavailable.languages[0]!.issues.some((issue) => issue.type === "content_jobs_unavailable"),
    );
  });
});

function request<T = LocalizationSynchronizationPlan>(
  role?: "admin" | "member",
  query: Request["query"] = {},
  operation?: { readonly languageId: string; readonly body: unknown } | { readonly body: unknown },
) {
  const token =
    role &&
    createAccessToken({
      sub: role,
      memberId: `person-${role}`,
      role,
      displayName: role,
      email: `${role}@example.test`,
    });
  return new Promise<{
    status: number;
    data: T | null;
    cacheControl?: string;
  }>((resolve, reject) => {
    const url = operation
      ? "languageId" in operation
        ? `/localization-synchronization-plan/${operation.languageId}/publish-prepared`
        : "/localization-synchronization-plan/prepare-with-gemini"
      : "/localization-synchronization-plan";
    let status = 200;
    let cacheControl: string | undefined;
    const req = {
      method: operation ? "POST" : "GET",
      path: url,
      url,
      headers: token ? { authorization: `Bearer ${token}` } : {},
      query,
      body: operation?.body,
    } as Request;
    const res = {
      status(code: number) {
        status = code;
        return this;
      },
      set(_key: string, value: string) {
        cacheControl = value;
        return this;
      },
      json(body: { data: T | null }) {
        resolve({ status, data: body.data, cacheControl });
        return this;
      },
    } as Response;
    adminLanguagesRouter(req, res, (error?: unknown) =>
      reject(error ?? new Error("Route not handled")),
    );
  });
}

describe("Admin synchronization plan route", () => {
  beforeEach(() => {
    // Safe HTTP methods only need the lifecycle guard to observe no deletion record.
    setAuthUserLookupOverrideForTests(async () => null);
  });

  afterEach(() => {
    setAuthUserLookupOverrideForTests(null);
    resetLanguageRegistryStoreForTests();
    resetLanguageActivationJobStoreForTests();
    resetWebUiMessagePackStoreForTests();
    setLanguageRegistryForceMemoryForTests(false);
    setLanguageActivationJobForceMemoryForTests(false);
    setWebUiMessagePackForceMemoryForTests(false);
    setLanguageRegistryAdminAssertOverrideForTests(null);
    setWebUiMessagePackAdminAssertOverrideForTests(null);
  });

  it("enforces Administrator authorization, and observes an empty registry without seeding", async () => {
    setLanguageRegistryForceMemoryForTests(true);
    resetLanguageRegistryStoreForTests();
    setLanguageRegistryAdminAssertOverrideForTests(async (actor) => {
      if (actor === "member") throw new AdministrationForbiddenError();
      if (actor !== "admin") throw new AdministrationUnauthorizedError();
      return { userId: actor, participantId: "person-admin" };
    });
    assert.equal((await request()).status, 401);
    assert.equal((await request("member", { contentLanguageId: ["bad", "query"] })).status, 403);
    assert.equal((await request("admin", { contentLanguageId: ["bad", "query"] })).status, 400);
    const response = await request("admin");
    assert.equal(response.status, 200);
    assert.equal(response.cacheControl, "private, no-store");
    assert.deepEqual(response.data?.languages, []);
    assert.deepEqual(await listPersistedLanguageRegistry(), []);
  });

  it("rejects unauthorized and unoffered Gemini preparation before any provider or catalog work", async () => {
    setAuthUserLookupOverrideForTests(async (id) => ({
      userId: id, status: "active", role: id === "admin" ? "admin" : "member",
      memberId: `person-${id}`, email: `${id}@example.test`, displayName: id,
      passwordHash: "", emailVerificationStatus: "verified", createdAt: now, updatedAt: now,
    }));
    setWebUiMessagePackForceMemoryForTests(true);
    setWebUiMessagePackAdminAssertOverrideForTests(async (id) => {
      if (id !== "admin") throw new AdministrationForbiddenError();
      return { userId: id, participantId: "person-admin" };
    });
    const operation = { body: { token: "1".repeat(64) } };
    assert.equal((await request(undefined, {}, operation)).status, 401);
    assert.equal((await request("member", {}, operation)).status, 403);
    assert.equal((await request("admin", {}, { body: { ...operation.body, surprise: true } })).status, 400);
    assert.equal((await request("admin", {}, { body: { ...operation.body, acceptEstimatedAllowance: false } })).status, 400);
    assert.equal((await request("admin", {}, { body: { ...operation.body, acceptEstimatedAllowance: true } })).status, 409);
    assert.equal((await request("admin", {}, operation)).status, 409);
    assert.deepEqual(await listWebUiMessagePacks(), []);
  });

  it("authorizes sequential publication of only the eligible locales in a real overview", async (t) => {
    setAuthUserLookupOverrideForTests(async (id) => ({
      userId: id,
      status: "active",
      role: id === "admin" ? "admin" : "member",
      memberId: `person-${id}`,
      email: `${id}@example.test`,
      displayName: id,
      passwordHash: "",
      emailVerificationStatus: "verified",
      createdAt: now,
      updatedAt: now,
    }));
    setLanguageRegistryForceMemoryForTests(true);
    setLanguageActivationJobForceMemoryForTests(true);
    setWebUiMessagePackForceMemoryForTests(true);
    const authorize = async (id: string) => {
      if (id !== "admin") throw new AdministrationForbiddenError();
      return { userId: id, participantId: "person-admin" };
    };
    setLanguageRegistryAdminAssertOverrideForTests(authorize);
    setWebUiMessagePackAdminAssertOverrideForTests(authorize);
    await ensureLanguageRegistrySeeded();
    await createLanguageRegistryRecord({
      locale: "es",
      englishName: "Spanish",
      nativeName: "Español",
      textDirection: "ltr",
      fallbackLocale: "en",
      enabled: true,
    });
    const records = await listPersistedLanguageRegistry();
    const spanish = readPackagedCatalog("es").messages;
    assert.ok(spanish);
    const existing = new Map<string, WebUiMessagePackRecord>();
    const messagesByLocale: Record<string, WebUiMessageTree> = {
      ar: {
        workspace: { messages: "الرسائل" },
        notifications: { errors: { notFound: "تصحيح يدوي" } },
      },
      uk: { workspace: { messages: "Повідомлення" } },
      es: spanish,
      "zh-Hant": { workspace: { messages: "訊息" } },
    };
    for (const [locale, messages] of Object.entries(messagesByLocale)) {
      const record = records.find((item) => item.locale === locale);
      assert.ok(record, locale);
      if (!record.enabled) await updateLanguageRegistryRecord(record.languageId, { enabled: true });
      const pack = await upsertWebUiMessagePack({
        locale,
        messages,
        sourceFingerprintsByPath: { "workspace.messages": "existing-stamp" },
      });
      existing.set(locale, structuredClone(pack));
      if (locale === "zh-Hant") {
        await saveLanguageActivationJob({
          ...activation("waiting_for_data"),
          locale,
          languageId: record.languageId,
        });
      }
    }

    const network = t.mock.method(globalThis, "fetch", async () =>
      assert.fail("Prepared publication must not call a translation provider"),
    );
    const overview = await request("admin");
    assert.equal(overview.status, 200);
    assert.ok(overview.data);
    const { languages } = overview.data;
    const eligible = languages.filter((row) => row.catalog.preparedPublication?.planToken);
    assert.deepEqual(eligible.map(({ locale }) => locale).sort(), ["ar", "uk"]);
    const spanishPlan = languages.find(({ locale }) => locale === "es")?.catalog
      .preparedPublication;
    assert.equal(spanishPlan?.alreadyPublishedCount, 30);
    assert.equal(spanishPlan?.planToken, null);
    const active = await getActiveLanguageActivationJobByLocale("zh-hant");
    assert.equal(active?.locale, "zh-Hant");
    const blocked = languages.find(({ locale }) => locale === "zh-Hant");
    assert.equal(blocked?.activation.status, "waiting_for_data");
    assert.equal(blocked.catalog.preparedPublication?.planToken, null);
    assert.match(blocked.catalog.preparedPublication!.blockers.join("; "), /activation/i);

    const publications = eligible.map(({ locale, languageId, catalog }) => {
      const planToken = catalog.preparedPublication?.planToken;
      assert.ok(planToken);
      return { locale, languageId, body: { planToken } };
    });
    const arabic = publications.find(({ locale }) => locale === "ar")!;
    const ukrainian = publications.find(({ locale }) => locale === "uk")!;
    assert.equal((await request(undefined, {}, arabic)).status, 401);
    assert.equal((await request("member", {}, arabic)).status, 403);
    assert.equal((await request("admin", {}, { ...arabic, body: {} })).status, 400);
    assert.equal(
      (await request("admin", {}, { languageId: ukrainian.languageId, body: arabic.body })).status,
      409,
    );

    for (const publication of publications) {
      const { locale } = publication;
      const prior = existing.get(locale)!;
      const published = await request<LocalizationPreparedPublicationResult>(
        "admin",
        {},
        publication,
      );
      assert.equal(published.status, 200, locale);
      assert.equal(published.cacheControl, "private, no-store");
      assert.equal(published.data?.locale, locale);
      assert.equal(published.data.publishedKeyCount, locale === "ar" ? 29 : 30);
      assert.equal(published.data.previousRevision, prior.revision);
      assert.equal(published.data.publishedRevision, prior.revision + 1);
      assert.equal(published.data.translationProviderCalls, 0);
      const saved = await getPublishedWebUiMessagePackByLocale(locale);
      assert.equal(saved?.revision, prior.revision + 1);
      assert.equal(saved.sourceFingerprintsByPath?.["workspace.messages"], "existing-stamp");
      assert.equal(
        readWebUiMessagePath(saved.messages, "workspace.messages"),
        readWebUiMessagePath(prior.messages, "workspace.messages"),
      );
      if (locale === "ar") {
        assert.equal(
          readWebUiMessagePath(saved.messages, "notifications.errors.notFound"),
          "تصحيح يدوي",
        );
        assert.equal(saved.sourceFingerprintsByPath?.["notifications.errors.notFound"], undefined);
      }
    }
    assert.equal((await request("admin", {}, arabic)).status, 409);
    for (const locale of ["es", "zh-Hant"]) {
      assert.deepEqual(await getPublishedWebUiMessagePackByLocale(locale), existing.get(locale));
    }
    assert.equal(network.mock.callCount(), 0);
  });

  it("leaves persisted catalogs, activation, registry, and queues unchanged and makes no network or provider calls", async (t) => {
    const previousFreeze = process.env.CONTENT_TRANSLATION_FROZEN;
    process.env.CONTENT_TRANSLATION_FROZEN = "false";
    t.after(() => {
      if (previousFreeze == null) delete process.env.CONTENT_TRANSLATION_FROZEN;
      else process.env.CONTENT_TRANSLATION_FROZEN = previousFreeze;
    });
    setLanguageRegistryForceMemoryForTests(true);
    setLanguageActivationJobForceMemoryForTests(true);
    setWebUiMessagePackForceMemoryForTests(true);
    setLanguageRegistryAdminAssertOverrideForTests(async (actor) => ({
      userId: actor,
      participantId: "person-admin",
    }));
    await ensureLanguageRegistrySeeded();
    const seed = (await listPersistedLanguageRegistry()).find((item) => item.locale === "ar");
    assert.ok(seed);
    await updateLanguageRegistryRecord(seed.languageId, {
      enabled: true,
      contentTranslationEnabled: true,
    });
    await saveLanguageActivationJob({
      ...activation("waiting_for_data"),
      languageId: seed.languageId,
    });
    await upsertWebUiMessagePack({
      locale: "ar",
      status: "published",
      messages: { workspace: { messages: "الرسائل" } },
    });
    const snapshot = async () => ({
      registry: await listPersistedLanguageRegistry(),
      packs: await listWebUiMessagePacks(),
      jobs: await listLanguageActivationJobs(),
      outbox: listContentTranslationWarmMemoryPendingForTests(),
    });
    const before = structuredClone(await snapshot());
    const network = t.mock.method(globalThis, "fetch", async () =>
      assert.fail("No network calls from the planner"),
    );
    assert.equal((await request("admin")).status, 200);
    const detail = await request("admin", { contentLanguageId: seed.languageId });
    assert.equal(detail.status, 200);
    assert.equal(detail.data?.languages[0]?.activation.status, "waiting_for_data");
    assert.equal(network.mock.callCount(), 0);
    assert.deepEqual(await snapshot(), before);
  });
});
