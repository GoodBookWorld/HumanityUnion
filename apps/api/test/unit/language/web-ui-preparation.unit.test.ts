import assert from "node:assert/strict";
import { test } from "node:test";

import type { LanguageRegistryRecord, LocalizationTranslationReviewBatch, WebUiMessagePackRecord } from "@hu/types";

import { inspectLocalizationSynchronization } from "../../../src/modules/language/localization-synchronization-plan.service.js";
import type { TranslationProviderRequest } from "../../../src/modules/language/translation-provider.js";
import { prepareCatalogSource } from "../../../src/modules/web-ui-message-packs/observe-web-ui-synchronization.js";
import { planReviewedWebUiPublication } from "../../../src/modules/web-ui-message-packs/plan-reviewed-web-ui-publication.js";
import { observeLocaleTranslationReview } from "../../../src/modules/web-ui-message-packs/plan-translation-review.js";
import { mergeFrozenRuntimeReviews } from "../../../src/modules/web-ui-message-packs/runtime-translation-discovery.js";
import { freezeRuntimeTranslationReview } from "../../../src/modules/web-ui-message-packs/translation-review-evidence.js";
import { fingerprintWebUiEnglishLeaf } from "../../../src/modules/web-ui-message-packs/web-ui-draft-builder.js";
import { WebUiMessagePackRevisionConflictError } from "../../../src/modules/web-ui-message-packs/web-ui-message-pack.errors.js";
import type { WebUiPreparationLedger, WebUiPreparedOutput } from "../../../src/modules/web-ui-message-packs/web-ui-preparation-contract.js";
import {
  executeWebUiPreparation,
  inspectWebUiPreparation,
  reportWebUiPreparation,
  type WebUiPreparationDependencies,
  type WebUiPreparationScope,
} from "../../../src/modules/web-ui-message-packs/web-ui-preparation.js";
import type { WebUiPreparedProviderRequest } from "../../../src/modules/web-ui-message-packs/web-ui-preparation-provider.js";

const start = Date.parse("2026-03-01T10:00:00.000Z");
const stamp = new Date(start).toISOString();
const actor = { actorUserId: "test-admin" };
const plain = "navigation.pilotPlain";
const placeholder = "navigation.pilotPlaceholder";
const plural = "navigation.pilotPlural";
const english = {
  pilotPlain: "Open list",
  pilotPlaceholder: "Open {page}",
  pilotPlural: "{count, plural, one {One result} other {# results}}",
  manual: "Unrelated label",
};
const arabicPlural = "{count, plural, one {نتيجة واحدة} other {# نتائج}}";

type Provider = NonNullable<Awaited<ReturnType<WebUiPreparationDependencies["provider"]>>>;
const policy: Provider["policy"] = {
  model: "fixture-gemini",
  priceBasis: "fixed fixture pricing",
  priceExpiresAt: start + 24 * 60 * 60_000,
  inputAccountingVersion: "fixture-local-bound",
  countRequestsPerAttempt: 0,
  inputTokenLimit: 256,
  outputTokenLimit: 128,
  thinkingTokenLimit: 32,
  maxAttemptCostMicros: 10_000,
  estimatedAttemptCostMicros: 1_000,
};
const usage = { inputTokens: 25, outputTokens: 15, thinkingTokens: 2 };
const estimatedPolicy = {
  ...policy, costMode: "estimated-allowance", countRequestsPerAttempt: 1,
  inputTokenLimit: 8_000, outputTokenLimit: 2_048, thinkingTokenLimit: 2_048,
  maxAttemptCostMicros: 7_520, estimatedAttemptCostMicros: null,
} as const;

function providerResult(translations: Record<string, readonly string[]>): Awaited<ReturnType<WebUiPreparedProviderRequest["generate"]>> {
  return {
    result: { providerId: "gemini", translatedText: JSON.stringify(translations), isPlaceholder: false },
    usage,
  };
}

function localProvider(input: {
  policy: Provider["policy"];
  translate: (request: TranslationProviderRequest) => ReturnType<WebUiPreparedProviderRequest["generate"]>;
  validateRequest?: (request: TranslationProviderRequest) => void;
  count?: (request: TranslationProviderRequest) => ReturnType<NonNullable<WebUiPreparedProviderRequest["countInput"]>>;
}): Provider {
  return {
    policy: input.policy,
    prepare(request) {
      input.validateRequest?.(request);
      return {
        digest: JSON.stringify([request.targetLanguage, request.text]),
        ...(input.count && { countInput: async (guard: () => Promise<void>) => {
          await guard();
          return input.count!(request);
        } }),
        async generate(guard) {
          await guard();
          return input.translate(request);
        },
      };
    },
  };
}

function memory(provider: Provider) {
  let ledger: WebUiPreparationLedger | null = null;
  let now = start;
  const deps: WebUiPreparationDependencies = {
    provider: () => provider,
    now: () => now,
    read: async () => structuredClone(ledger),
    cas: async (expected, next) => {
      if (expected !== (ledger?.revision ?? null)) return false;
      ledger = structuredClone({ ...next, revision: (expected ?? 0) + 1 });
      return true;
    },
  };
  return { deps, setNow: (value: number) => { now = value; } };
}

function bilingualFixture(preparation: WebUiPreparationDependencies) {
  const locales = ["es", "ar"] as const;
  const registry = locales.map((locale): LanguageRegistryRecord => ({
    languageId: `${locale}-pilot`,
    locale,
    languageCode: locale,
    englishName: locale === "es" ? "Spanish" : "Arabic",
    nativeName: locale === "es" ? "Español" : "العربية",
    textDirection: locale === "es" ? "ltr" : "rtl",
    fallbackLocale: "en",
    enabled: true,
    uiTranslationStatus: "partial",
    contentTranslationEnabled: true,
    searchEnabled: true,
    seoIndexingEnabled: false,
    pwaPersistedReadingEnabled: false,
    aliases: [],
    providerMappings: {},
    createdAt: stamp,
    updatedAt: stamp,
  }));
  const packaged = {
    ar: { navigation: { pilotPlain: "افتح القائمة", pilotPlaceholder: "افتح {page}", manual: "صياغة الحزمة" } },
    es: { navigation: { pilotPlural: "{count, plural, one {Un resultado} other {# resultados}}", manual: "Texto empaquetado" } },
  };
  const packs = {
    ar: { navigation: { ...packaged.ar.navigation, manual: "تعديل يدوي" } },
    es: { navigation: { ...packaged.es.navigation, manual: "Corrección manual" } },
  };
  const published = Object.fromEntries(locales.map((locale) => [locale, {
    packId: `${locale}-pilot-pack`,
    revision: 3,
    locale,
    status: "published",
    messages: packs[locale],
    createdAt: stamp,
    updatedAt: stamp,
  } satisfies WebUiMessagePackRecord]));
  let messages = { navigation: english };
  const catalogInputs = () => ({
    source: prepareCatalogSource(messages, "api_packaged_english"),
    parity: null,
    englishPackage: { status: "available" as const, messages },
  });
  const version = () => {
    const source = catalogInputs().source;
    return {
      catalogIdentity: source.revision!,
      englishByPath: Object.fromEntries(source.leaves.map(({ key, english }) => [key, english])),
      targetFingerprintsByLocale: Object.fromEntries(locales.map((locale) => [locale,
        Object.fromEntries(Object.entries(packaged[locale].navigation)
          .map(([key, target]) => [`navigation.${key}`, fingerprintWebUiEnglishLeaf(target)])),
      ])),
    };
  };
  const anchor = version();
  const deps: NonNullable<Parameters<typeof inspectLocalizationSynchronization>[1]> = {
    preparation,
    listLanguages: async () => registry,
    catalogInputs,
    packaged: (locale) => ({ status: "available", messages: packaged[locale as typeof locales[number]] }),
    published: async (locale) => published[locale] ?? null,
    activation: async () => null,
    measureCoverage: async () => assert.fail("Preparation must not measure content coverage"),
    plpJobs: async () => assert.fail("Preparation must not read PLP jobs"),
    isFrozen: () => false,
    runtimeBaseline: async () => {
      const currentVersion = version();
      return {
        status: "ready", catalogIdentity: currentVersion.catalogIdentity, currentVersion,
        initialAnchor: anchor, previousVersions: [],
      };
    },
    reviewContext: async () => ({ batches: [], approvals: new Map() }),
    mergeRuntime: (context, input, owners) => mergeFrozenRuntimeReviews(context, input, owners, async () => []),
    glossary: async () => [],
  };
  return {
    published,
    inspect: (overrides: Partial<typeof deps> = {}) => inspectLocalizationSynchronization(actor, { ...deps, ...overrides }),
    changeEnglish: (changes: Partial<typeof english>) => {
      messages = { navigation: { ...messages.navigation, ...changes } };
    },
    publicationInput: (locale: typeof locales[number]) => ({
      locale, languageId: `${locale}-pilot`, catalogs: catalogInputs(),
      published: published[locale]!, packaged: packaged[locale], activation: null,
    }),
  };
}

async function offerFor(scope: WebUiPreparationScope, deps: WebUiPreparationDependencies) {
  const { ledger, provider } = await inspectWebUiPreparation(deps);
  const offer = reportWebUiPreparation(scope, ledger, provider, deps.now())?.offer;
  assert.ok(offer);
  return offer;
}

test("guarded preparation omits owned locales and checks the offered epoch before dispatch", async (t) => {
  let epoch = 0;
  const translate = t.mock.fn(async () => assert.fail("A changed epoch may not dispatch a provider request"));
  const { deps } = memory(localProvider({
    policy,
    translate,
    validateRequest: () => { epoch++; },
  }));
  const fixture = bilingualFixture(deps);
  const inspect = () => fixture.inspect({
    writeMode: () => "guarded",
    writeAvailability: async (locale) => locale === "ar"
      ? { state: "activation_owned" }
      : { state: "available", epoch },
  });
  const first = (await inspect()).plan.geminiPreparation?.offer;
  assert.ok(first);
  assert.deepEqual(first.languages, [{ locale: "es", count: 2 }]);
  const frozen = await fixture.inspect({ writeMode: () => "frozen" });
  assert.equal(frozen.plan.geminiPreparation?.offer, undefined);
  assert.deepEqual(frozen.scope?.batches, []);

  epoch++;
  const refreshed = (await inspect()).plan.geminiPreparation?.offer;
  assert.ok(refreshed && refreshed.token !== first.token);
  const execute = (token: string) => executeWebUiPreparation({
    token, approvedBy: "admin-participant", readScope: async () => (await inspect()).scope,
  }, deps);
  await assert.rejects(() => execute(first.token), /expired or changed/);
  assert.equal(await deps.read(), null);
  const result = await execute(refreshed.token);
  assert.notEqual(result.status, "complete");
  assert.equal(translate.mock.callCount(), 0);
  assert.deepEqual((await deps.read())?.outputs, []);
});

test("estimated consent prepares three keys sequentially with recovery and preserves unsigned review", { timeout: 5_000 }, async (t) => {
  const responses = [
    { locale: "ar", payload: { [plural]: ["One result", " results"] }, targets: { [plural]: ["نتيجة واحدة", " نتائج"] } },
    { locale: "es", payload: { [placeholder]: ["Open "], [plain]: ["Open list"] }, targets: { [plain]: ["Abrir lista"], "navigation.manual": ["DO NOT PUBLISH"] } },
    { locale: "es", payload: { [placeholder]: ["Open "] }, targets: { [placeholder]: ["Abrir "] } },
  ] as const;
  let inFlight = 0;
  let dispatches = 0;
  const providerAssertionErrors: unknown[] = [];
  const count = t.mock.fn(async (request: TranslationProviderRequest) => {
    const current = (await deps.read())?.active?.attempts.at(-1);
    assert.equal(current?.status, "counting");
    assert.equal(current.count, null);
    assert.equal(current.requestDigest, JSON.stringify([request.targetLanguage, request.text]));
    assert.equal(current.reservedMicros, estimatedPolicy.maxAttemptCostMicros);
    return { countedTokens: 25, uncountedTokenUpperBound: null };
  });
  const translate = t.mock.fn(async (request: TranslationProviderRequest) => {
    const index = dispatches++;
    ++inFlight;
    try {
      const response = responses[index];
      assert.ok(response, "No unplanned simulated provider attempt");
      assert.equal(inFlight, 1);
      const current = await deps.read();
      assert.equal(current?.active?.attempts.at(-1)?.status, "reserved");
      assert.equal(current?.active?.attempts.at(-1)?.reservedMicros, estimatedPolicy.maxAttemptCostMicros);
      assert.deepEqual(current?.active?.attempts.at(-1)?.count, { countedTokens: 25, uncountedTokenUpperBound: null });
      assert.equal(current?.active?.attempts.length, index + 1);
      assert.equal(request.targetLanguage, response.locale);
      assert.equal(request.sourceLanguage, "en");
      assert.equal(request.contentType, "structured_json");
      assert.equal(request.safetyCleared, true);
      assert.deepEqual(JSON.parse(request.text), response.payload);
      assert.match(request.terminologyContext ?? "", new RegExp(`Target locale: ${response.locale}\\.`));
      const during = (await fixture.inspect()).plan.geminiPreparation;
      assert.equal(during?.status, "running");
      assert.equal(during.offer, undefined);
      return { ...providerResult(response.targets), usage: { ...usage, thinkingTokens: null } };
    } catch (error) {
      providerAssertionErrors.push(error);
      throw error;
    } finally {
      --inFlight;
    }
  });
  const { deps } = memory(localProvider({ policy: estimatedPolicy, translate, count }));
  const fixture = bilingualFixture(deps);
  const before = structuredClone(fixture.published);
  const initial = await fixture.inspect();
  const offer = initial.plan.geminiPreparation?.offer;
  assert.ok(offer);
  assert.deepEqual(offer.languages, [{ locale: "ar", count: 1 }, { locale: "es", count: 2 }]);
  assert.equal(offer.maxAttempts, 4);
  assert.equal(offer.maxCountRequests, 4);
  assert.equal(offer.costMode, "estimated-allowance");
  assert.equal(offer.maxCostMicros, 50_000);
  assert.equal(offer.modeledMaxCostMicros, 30_080);
  assert.equal(offer.estimatedCostMicros, null);
  assert.equal(offer.thinkingTokenLimit, 2_048);
  assert.equal((await fixture.inspect()).plan.geminiPreparation?.offer?.token, offer.token);
  assert.equal(translate.mock.callCount(), 0);
  assert.equal(await deps.read(), null);
  const scopeRequest = { token: offer.token, readScope: async () => (await fixture.inspect()).scope };
  await assert.rejects(() => executeWebUiPreparation({ ...scopeRequest, approvedBy: "old-client" }, deps),
    WebUiMessagePackRevisionConflictError);
  const strictDeps = {
    ...deps, provider: () => localProvider({ policy: { ...estimatedPolicy, costMode: undefined }, translate, count }),
  };
  assert.notEqual((await offerFor(initial.scope!, strictDeps)).token, offer.token);
  assert.equal(await deps.read(), null);
  assert.equal(count.mock.callCount(), 0);

  // Both approvals must reach the initial CAS at the same revision.
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const startRevisions: Array<number | null> = [];
  const racingDeps: WebUiPreparationDependencies = {
    ...deps,
    cas: async (expected, next) => {
      if (expected === null) {
        startRevisions.push(expected);
        if (startRevisions.length === 2) release();
        await gate;
      }
      return deps.cas(expected, next);
    },
  };
  const request = { ...scopeRequest, acceptEstimatedAllowance: true } as const;
  const attempts = await Promise.allSettled(["approver-one", "approver-two"].map((approvedBy) =>
    executeWebUiPreparation({ ...request, approvedBy }, racingDeps).finally(release)));
  assert.ifError(providerAssertionErrors[0]);
  assert.deepEqual(startRevisions, [null, null]);
  const winner = attempts.findIndex(({ status }) => status === "fulfilled");
  assert.notEqual(winner, -1);
  assert.deepEqual(attempts[winner], { status: "fulfilled", value: { status: "complete" } });
  const loser = attempts[1 - winner];
  assert.equal(loser?.status, "rejected");
  assert.ok(loser.reason instanceof WebUiMessagePackRevisionConflictError);
  assert.equal(translate.mock.callCount(), 3);
  assert.equal(count.mock.callCount(), 3);

  const completed = await fixture.inspect();
  assert.deepEqual(completed.plan.geminiPreparation, {
    status: "complete",
    result: {
      completed: 3, attempts: 3, countRequestsReserved: 3, reservedMicros: 22_560, actualCostMicros: null,
      costMode: "estimated-allowance",
      reportedUsage: { inputTokens: 75, outputTokens: 45, thinkingTokens: null },
    },
  });
  const ledger = await deps.read();
  assert.ok(ledger?.active);
  assert.equal(ledger.active.approvedBy, winner === 0 ? "approver-one" : "approver-two");
  assert.equal(ledger.history.length, 0);
  assert.deepEqual(ledger.outputs.map(({ locale, path, target }) => ({ locale, path, target })), [
    { locale: "ar", path: plural, target: arabicPlural },
    { locale: "es", path: placeholder, target: "Abrir {page}" },
    { locale: "es", path: plain, target: "Abrir lista" },
  ]);
  const [, spanishAttempt, recovery] = ledger.active.attempts;
  assert.deepEqual(recovery?.items, [ledger.outputs[1]!.key]);
  assert.ok(spanishAttempt?.items.includes(recovery!.items[0]!));
  assert.deepEqual(reportWebUiPreparation(initial.scope!, ledger, await deps.provider(), deps.now())?.offer, undefined);
  const unavailable = await inspectWebUiPreparation({
    ...deps, provider: async () => { throw new Error("Pricing store unavailable"); },
  });
  assert.equal(unavailable.provider, null);
  assert.deepEqual(unavailable.ledger?.outputs, ledger.outputs);
  await assert.rejects(() => executeWebUiPreparation({ ...request, approvedBy: "replay" }, deps), WebUiMessagePackRevisionConflictError);

  const review = completed.plan.reviewBatches;
  assert.ok(review);
  assert.equal(review.length, 2);
  for (const locale of ["ar", "es"] as const) {
    const catalog = completed.plan.languages.find((row) => row.locale === locale)?.catalog;
    assert.equal(catalog?.preparedPublication?.planToken ?? null, null);
    const batch: LocalizationTranslationReviewBatch | undefined =
      review.find(({ entries }) => entries[0]?.locale === locale);
    assert.ok(batch);
    assert.equal(batch.state, "review");
    assert.match(batch.title, /Gemini preparation/);
    const frozen = freezeRuntimeTranslationReview(batch);
    assert.ok(frozen);
    const unsigned = { batches: [frozen], approvals: new Map() };
    const input = fixture.publicationInput(locale);
    const observed = observeLocaleTranslationReview(unsigned, input);
    const expected: readonly WebUiPreparedOutput[] = ledger.outputs.filter((row) => row.locale === locale);
    assert.deepEqual(observed.map(({ entry }) => [entry.path, entry.state, entry.operation, entry.expectedTarget]),
      expected.map(({ path }) => [path, "review", "insert", null]));
    assert.deepEqual(planReviewedWebUiPublication(input, unsigned, observed)?.operations, []);
    const approved = {
      ...unsigned,
      approvals: new Map([[frozen.evidenceDigest, {
        evidenceDigest: frozen.evidenceDigest, approvedAt: stamp, approvedByParticipantId: "separate-reviewer",
      }]]),
    };
    const publication = planReviewedWebUiPublication(input, approved, observeLocaleTranslationReview(approved, input));
    assert.ok(publication?.plan.planToken);
    assert.equal(publication.plan.translationProviderCalls, 0);
    assert.deepEqual(publication.operations.map(({ path, value }) => [path, value]),
      expected.map(({ path, target }) => [path, target]));
  }
  assert.deepEqual(fixture.published, before);

  fixture.changeEnglish({ pilotPlaceholder: "Reopen {page}" });
  const changed = await fixture.inspect();
  assert.equal(changed.plan.reviewBatches?.flatMap(({ entries }) => entries)
    .some(({ locale, path }) => locale === "es" && path === placeholder), false);
  assert.deepEqual(changed.plan.geminiPreparation?.offer?.languages, [{ locale: "es", count: 1 }]);
  assert.deepEqual(changed.scope?.batches.flatMap(({ items }) => items.map(({ source }) => source)), ["Reopen {page}"]);
  assert.deepEqual(fixture.published, before);
  assert.equal(translate.mock.callCount(), 3);
  assert.equal(count.mock.callCount(), 3);
});

test("rejects a structurally invalid response without offering another send for that source", async (t) => {
  const translate = t.mock.fn(async (_: TranslationProviderRequest) =>
    providerResult({ [plural]: ["Only one span instead of two"] }));
  const { deps } = memory(localProvider({ policy, translate }));
  const { scope } = await bilingualFixture(deps).inspect();
  assert.ok(scope);
  const arabic = { ...scope, batches: scope.batches.filter(({ locale }) => locale === "ar") };
  const offer = await offerFor(arabic, deps);
  assert.deepEqual(await executeWebUiPreparation({
    token: offer.token, approvedBy: "test-admin", readScope: async () => arabic,
  }, deps), { status: "failed" });
  assert.equal(translate.mock.callCount(), 1);
  const ledger = await deps.read();
  assert.ok(ledger?.active);
  assert.deepEqual(ledger.outputs, []);
  assert.deepEqual(ledger.active.attempts.map(({ status }) => status), ["responded"]);
  assert.equal(reportWebUiPreparation(arabic, ledger, await deps.provider(), deps.now())?.offer, undefined);
});

test("budget and approval expiry reject locally before acquiring a run or attempting transport", async (t) => {
  const translate = t.mock.fn(async () => assert.fail("Unexpected simulated provider attempt"));
  const { deps, setNow } = memory(localProvider({ policy, translate }));
  const { scope } = await bilingualFixture(deps).inspect();
  assert.ok(scope);
  const offer = await offerFor(scope, deps);
  const request = { token: offer.token, approvedBy: "test-admin", readScope: async () => scope };
  await assert.rejects(() => executeWebUiPreparation({ ...request, acceptEstimatedAllowance: true }, deps),
    WebUiMessagePackRevisionConflictError);
  assert.equal((await offerFor(scope, {
    ...deps, provider: () => localProvider({ policy: { ...policy, maxAttemptCostMicros: 12_500 }, translate }),
  })).maxCostMicros, 50_000);
  const overBudget: WebUiPreparationDependencies = {
    ...deps, provider: () => localProvider({ policy: { ...policy, maxAttemptCostMicros: 12_501 }, translate }),
  };
  const { ledger, provider } = await inspectWebUiPreparation(overBudget);
  assert.equal(reportWebUiPreparation(scope, ledger, provider, deps.now())?.offer, undefined);
  await assert.rejects(() => executeWebUiPreparation(request, overBudget), WebUiMessagePackRevisionConflictError);
  const higherEstimatedPricing = localProvider({ policy: {
    ...estimatedPolicy, maxAttemptCostMicros: 12_501, priceRevision: "new-higher-rates",
  }, translate });
  assert.equal(reportWebUiPreparation(scope, ledger, higherEstimatedPricing, deps.now())?.offer, undefined);
  const newPricing: WebUiPreparationDependencies = {
    ...deps, provider: () => localProvider({ policy: { ...policy, priceBasis: "new rates", maxAttemptCostMicros: 10_001 }, translate }),
  };
  assert.notEqual((await offerFor(scope, newPricing)).token, offer.token);
  await assert.rejects(() => executeWebUiPreparation(request, newPricing), WebUiMessagePackRevisionConflictError);

  setNow(Date.parse(offer.expiresAt));
  const renewed = await offerFor(scope, deps);
  assert.notEqual(renewed.token, offer.token);
  await assert.rejects(() => executeWebUiPreparation(request, deps), WebUiMessagePackRevisionConflictError);
  assert.equal(await deps.read(), null);

  const expiresInPreflight: WebUiPreparationDependencies = {
    ...deps, provider: () => localProvider({ policy, translate, validateRequest: () => setNow(Date.parse(renewed.expiresAt)) }),
  };
  assert.deepEqual(await executeWebUiPreparation({ ...request, token: renewed.token }, expiresInPreflight), { status: "failed" });
  assert.deepEqual((await deps.read())?.active?.attempts, []);
  assert.equal(translate.mock.callCount(), 0);
});

test("estimated count evidence is durable; oversize, changed pricing or expiry prevents generation", async (t) => {
  for (const reason of ["oversize", "pricing revision", "price expiry", "mode disabled"] as const) {
    const countPolicy = { ...estimatedPolicy, priceExpiresAt: start + 1_000, priceRevision: "first" };
    let activePolicy: Provider["policy"] | null = countPolicy;
    const translate = t.mock.fn(async () => assert.fail("Unexpected generation"));
    const count = t.mock.fn(async () => {
      if (reason === "pricing revision") activePolicy = { ...countPolicy, priceRevision: "second" };
      if (reason === "price expiry") setNow(countPolicy.priceExpiresAt);
      if (reason === "mode disabled") activePolicy = null;
      return { countedTokens: reason === "oversize" ? 8_001 : 8_000, uncountedTokenUpperBound: null };
    });
    const { deps, setNow } = memory(localProvider({ policy: countPolicy, translate, count }));
    deps.provider = async () => activePolicy && localProvider({ policy: activePolicy, translate, count });
    const { scope } = await bilingualFixture(deps).inspect();
    assert.ok(scope);
    const single = { ...scope, batches: scope.batches.slice(0, 1) };
    const offer = await offerFor(single, deps);
    assert.equal(Date.parse(offer.expiresAt), countPolicy.priceExpiresAt);
    if (reason === "pricing revision") {
      activePolicy = { ...countPolicy, priceRevision: "new revision with identical prices" };
      await assert.rejects(() => executeWebUiPreparation({
        token: offer.token, acceptEstimatedAllowance: true, approvedBy: "test-admin", readScope: async () => single,
      }, deps), WebUiMessagePackRevisionConflictError);
      assert.equal(await deps.read(), null);
      activePolicy = countPolicy;
    }
    assert.deepEqual(await executeWebUiPreparation({
      token: offer.token, acceptEstimatedAllowance: true, approvedBy: "test-admin", readScope: async () => single,
    }, deps), { status: "failed" });
    const ledger = await deps.read();
    assert.equal(ledger?.active?.attempts[0]?.status, "counted");
    assert.deepEqual(ledger.active.attempts[0].count, {
      countedTokens: reason === "oversize" ? 8_001 : 8_000, uncountedTokenUpperBound: null,
    });
    assert.equal(reportWebUiPreparation(single, ledger, await deps.provider(), deps.now())?.result?.attempts, 0);
    assert.equal(translate.mock.callCount(), 0);
    assert.equal(count.mock.callCount(), 1);
  }
});

test("uncertain estimated generation after a successful count is not resent and billing stays unknown", async (t) => {
  const count = t.mock.fn(async () => ({ countedTokens: 250, uncountedTokenUpperBound: null }));
  const translate = t.mock.fn(async () => { throw new Error("Missing generation response"); });
  const { deps } = memory(localProvider({ policy: estimatedPolicy, translate, count }));
  const { scope } = await bilingualFixture(deps).inspect();
  assert.ok(scope);
  const single = { ...scope, batches: scope.batches.slice(0, 1) };
  const offer = await offerFor(single, deps);
  const input = { token: offer.token, acceptEstimatedAllowance: true, approvedBy: "test-admin", readScope: async () => single } as const;
  assert.deepEqual(await executeWebUiPreparation(input, deps), { status: "uncertain" });
  const ledger = await deps.read();
  assert.ok(ledger?.active);
  assert.equal(ledger.active.attempts[0]?.status, "reserved");
  assert.equal(ledger.active.attempts[0]?.count?.countedTokens, 250);
  assert.deepEqual(reportWebUiPreparation(single, ledger, await deps.provider(), deps.now()), {
    status: "uncertain",
    result: {
      completed: 0, attempts: 1, countRequestsReserved: 1, costMode: "estimated-allowance",
      reservedMicros: 7_520, reportedUsage: null, actualCostMicros: null,
    },
  });
  await assert.rejects(() => executeWebUiPreparation(input, deps), WebUiMessagePackRevisionConflictError);
  assert.equal(count.mock.callCount(), 1);
  assert.equal(translate.mock.callCount(), 1);
});

test("estimated execution stops on excessive usage or identical recovery and never signs the result", async (t) => {
  for (const reason of ["output and thinking over cap", "observed input over threshold", "identical recovery"] as const) {
    const count = t.mock.fn(async () => ({ countedTokens: 8_000, uncountedTokenUpperBound: null }));
    const translate = t.mock.fn(async () => reason === "identical recovery" ? providerResult({}) : ({
      ...providerResult({ [plural]: ["نتيجة واحدة", " نتائج"] }),
      usage: reason === "output and thinking over cap"
        ? { inputTokens: 8_000, outputTokens: 1_024, thinkingTokens: 1_025 }
        : { ...usage, inputTokens: 8_001 },
    }));
    const { deps } = memory(localProvider({ policy: estimatedPolicy, translate, count }));
    const { scope } = await bilingualFixture(deps).inspect();
    assert.ok(scope);
    const offer = await offerFor(scope, deps);
    assert.deepEqual(await executeWebUiPreparation({
      token: offer.token, acceptEstimatedAllowance: true, approvedBy: "test-admin", readScope: async () => scope,
    }, deps), { status: "failed" });
    const ledger = await deps.read();
    assert.deepEqual(ledger?.outputs, []);
    assert.deepEqual(ledger?.active?.attempts.map(({ status }) => status), ["responded"]);
    assert.equal(count.mock.callCount(), 1);
    assert.equal(translate.mock.callCount(), 1);
  }
});

test("an interrupted durable reservation is quarantined; a fresh run only offers unattempted keys", async (t) => {
  const translate = t.mock.fn(async () => assert.fail("Unexpected simulated provider attempt"));
  const validateRequest = t.mock.fn((request: TranslationProviderRequest) => {
    if (request.targetLanguage === "es") throw new Error("Fixture preflight blocks the fresh run");
  });
  const { deps, setNow } = memory(localProvider({ policy, translate, validateRequest }));
  const { scope } = await bilingualFixture(deps).inspect();
  assert.ok(scope);
  const before = await offerFor(scope, deps);
  const request = { token: before.token, approvedBy: "test-admin", readScope: async () => scope };
  const interrupted: WebUiPreparationDependencies = {
    ...deps,
    cas: async (expected, next) => {
      const saved = await deps.cas(expected, next);
      if (saved && next.active?.attempts.at(-1)?.status === "reserved") {
        throw new Error("Reservation committed but acknowledgement was lost");
      }
      return saved;
    },
  };
  await assert.rejects(() => executeWebUiPreparation(request, interrupted), WebUiMessagePackRevisionConflictError);
  const recovered = await deps.read();
  assert.ok(recovered?.active);
  assert.equal(recovered.active.status, "running");
  assert.deepEqual(recovered.active.attempts.map(({ status }) => status), ["reserved"]);
  assert.equal(reportWebUiPreparation(scope, recovered, await deps.provider(), deps.now())?.offer, undefined);

  setNow(recovered.active.leaseUntil);
  const expired = reportWebUiPreparation(scope, recovered, await deps.provider(), deps.now());
  assert.equal(expired?.status, "uncertain");
  assert.deepEqual(expired.result, {
    completed: 0, attempts: 1, reservedMicros: 10_000, actualCostMicros: null, reportedUsage: null,
  });
  const fresh = expired.offer;
  assert.ok(fresh);
  assert.deepEqual(fresh.languages, [{ locale: "es", count: 2 }]);
  assert.equal(fresh.maxAttempts, 2);
  assert.equal(fresh.maxCostMicros, 20_000);
  await assert.rejects(() => executeWebUiPreparation(request, deps), WebUiMessagePackRevisionConflictError);

  assert.deepEqual(await executeWebUiPreparation({ ...request, token: fresh.token }, deps), { status: "failed" });
  const after = await deps.read();
  assert.ok(after?.active);
  assert.deepEqual(after.active.attempts, []);
  assert.deepEqual(after.history, [{ ...recovered.active, status: "uncertain" }]);
  assert.deepEqual(after.outputs, []);
  assert.deepEqual(validateRequest.mock.calls.map(({ arguments: [call] }) => call.targetLanguage), ["ar", "es"]);
  assert.equal(translate.mock.callCount(), 0);
});
