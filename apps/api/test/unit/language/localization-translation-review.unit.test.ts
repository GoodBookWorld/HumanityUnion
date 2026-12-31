import assert from "node:assert/strict";
import { afterEach, beforeEach, it, mock } from "node:test";

import type { WebUiMessageTree } from "@hu/types";

import {
  AdministrationForbiddenError,
  AdministrationUnauthorizedError,
} from "../../../src/modules/administration/administration.errors.js";
import {
  listContentTranslationWarmMemoryPendingForTests,
  resetContentTranslationWarmMemoryForTests,
  setContentTranslationWarmForceMemoryForTests,
} from "../../../src/modules/language/content-translation-warm-enqueue.js";
import {
  getLatestLanguageActivationJobByLocale,
  listLanguageActivationJobs,
  resetLanguageActivationJobStoreForTests,
  setLanguageActivationJobForceMemoryForTests,
} from "../../../src/modules/language/language-localization-activation/language-activation-job.repository.js";
import {
  createLanguageRegistryRecord,
  ensureLanguageRegistrySeeded,
  listPersistedLanguageRegistry,
  resetLanguageRegistryStoreForTests,
  setLanguageRegistryForceMemoryForTests,
  updateLanguageRegistryRecord,
} from "../../../src/modules/language/language-registry/language-registry.repository.js";
import {
  listAdminPersistedLanguagesForDiagnostics,
  setLanguageRegistryAdminAssertOverrideForTests,
} from "../../../src/modules/language/language-registry/language-registry.service.js";
import { planLocalizationSynchronization } from "../../../src/modules/language/localization-synchronization-plan.service.js";
import {
  listPlpAutoBuildWorkForTests,
  resetPlpAutoBuildWorkStoreForTests,
  setPlpAutoBuildWorkForceMemoryForTests,
} from "../../../src/modules/language/published-localized-presentation/universal/plp-auto-build-work.repository.js";
import {
  resetTranslationProviderForTests,
  setTranslationProviderForTests,
} from "../../../src/modules/language/resolve-translation-provider.js";
import { assistantLocalizationSourceFingerprint } from "../../../src/modules/web-ui-message-packs/assistant-localization-scope.js";
import {
  prepareCatalogSource,
  readCatalogInputs,
  readPackagedCatalog,
} from "../../../src/modules/web-ui-message-packs/observe-web-ui-synchronization.js";
import { hasCompatibleReviewStructure } from "../../../src/modules/web-ui-message-packs/plan-translation-review.js";
import { preparedWebUiPublicationEvidence } from "../../../src/modules/web-ui-message-packs/prepared-web-ui-publication-evidence.js";
import {
  parseTranslationReviewEvidence,
  readRuntimeTranslationReviewApprovals,
  readTranslationReviewApprovals,
  recordTranslationReviewApproval,
  resetTranslationReviewApprovalsForTests,
  type TranslationReviewCandidate,
} from "../../../src/modules/web-ui-message-packs/translation-review-evidence.js";
import {
  isWebUiLeafStructurallyReusable,
  readWebUiMessagePath,
} from "../../../src/modules/web-ui-message-packs/web-ui-leaf-reuse.js";
import { WebUiMessagePackRevisionConflictError } from "../../../src/modules/web-ui-message-packs/web-ui-message-pack.errors.js";
import {
  compareAndSetWebUiMessagePack,
  getPublishedWebUiMessagePackByLocale,
  resetWebUiMessagePackStoreForTests,
  setWebUiMessagePackForceMemoryForTests,
  upsertWebUiMessagePack,
} from "../../../src/modules/web-ui-message-packs/web-ui-message-pack.repository.js";
import {
  approveAdminTranslationReview,
  publishAdminPreparedWebUiTranslations,
  setWebUiMessagePackAdminAssertOverrideForTests,
} from "../../../src/modules/web-ui-message-packs/web-ui-message-pack.service.js";
import { fingerprintWebUiEnglishLeaf } from "../../../src/modules/web-ui-message-packs/web-ui-draft-builder.js";
import type { WebUiDiscoveryBaseline } from "../../../src/modules/web-ui-message-packs/web-ui-discovery-baseline.js";

const actor = { userId: "review-admin", participantId: "review-participant" };
const batchId = "future-review-test";
const insertPath = "navigation.siteMapPageIntro";
const confirmPath = "auth.loginSubtitle";
const replacePath = "preferences.language.preferredReadingHelp";
const unrelatedPath = "workspace.messages";
const numberPath = "workspace.messagesPage.conversation.tooLong";
const catalogs = readCatalogInputs();

const unexpected = () => assert.fail("Unexpected side effect or unauthorized read");
const network = mock.fn(async () => unexpected());
const translate = mock.fn(async () => unexpected());

beforeEach(() => {
  setLanguageRegistryForceMemoryForTests(true);
  setLanguageActivationJobForceMemoryForTests(true);
  setWebUiMessagePackForceMemoryForTests(true);
  setContentTranslationWarmForceMemoryForTests(true);
  setPlpAutoBuildWorkForceMemoryForTests(true);
  const authorize = async (id: string) => {
    if (id === "member") throw new AdministrationForbiddenError();
    if (id !== actor.userId) throw new AdministrationUnauthorizedError();
    return actor;
  };
  setLanguageRegistryAdminAssertOverrideForTests(authorize);
  setWebUiMessagePackAdminAssertOverrideForTests(authorize);
  mock.method(globalThis, "fetch", network);
  setTranslationProviderForTests({ providerId: "deterministic", translate });
});

afterEach(async () => {
  const sideEffects = {
    fetches: network.mock.callCount(),
    translations: translate.mock.callCount(),
    activationJobs: await listLanguageActivationJobs(),
    contentWarmJobs: listContentTranslationWarmMemoryPendingForTests(),
    plpJobs: listPlpAutoBuildWorkForTests(),
  };
  mock.restoreAll();
  network.mock.resetCalls();
  translate.mock.resetCalls();
  resetTranslationProviderForTests();
  resetTranslationReviewApprovalsForTests();
  resetLanguageRegistryStoreForTests();
  resetLanguageActivationJobStoreForTests();
  resetWebUiMessagePackStoreForTests();
  resetContentTranslationWarmMemoryForTests();
  resetPlpAutoBuildWorkStoreForTests();
  setLanguageRegistryForceMemoryForTests(false);
  setLanguageActivationJobForceMemoryForTests(false);
  setWebUiMessagePackForceMemoryForTests(false);
  setContentTranslationWarmForceMemoryForTests(false);
  setPlpAutoBuildWorkForceMemoryForTests(false);
  setLanguageRegistryAdminAssertOverrideForTests(null);
  setWebUiMessagePackAdminAssertOverrideForTests(null);
  assert.deepEqual(sideEffects, {
    fetches: 0,
    translations: 0,
    activationJobs: [],
    contentWarmJobs: [],
    plpJobs: [],
  });
});

function candidate(
  locale: string,
  path: string,
  data: Pick<
    TranslationReviewCandidate,
    "operation" | "expectedTarget" | "target" | "previousSource"
  >,
): TranslationReviewCandidate {
  const source = readWebUiMessagePath(catalogs.englishPackage.messages, path);
  assert.ok(typeof source === "string", path);
  return { locale, path, source, ...data };
}

function insert(locale = "ar", target = "استعرض دليل الصفحات العامة في {siteName}.") {
  return candidate(locale, insertPath, { operation: "insert", expectedTarget: null, target });
}

type MutableTree = { [key: string]: string | MutableTree };

function putLeaf(tree: MutableTree, path: string, value: string) {
  const parts = path.split(".");
  let branch = tree;
  for (const part of parts.slice(0, -1)) {
    const child = (branch[part] ??= {});
    assert.ok(typeof child === "object", path);
    branch = child;
  }
  branch[parts.at(-1)!] = value;
}

async function seed(
  locale: "ar" | "es",
  entries: readonly TranslationReviewCandidate[],
  {
    omittedLegacyPath,
    preserve595 = false,
  }: { omittedLegacyPath?: string; preserve595?: boolean } = {},
) {
  await ensureLanguageRegistrySeeded();
  const record =
    locale === "es"
      ? await createLanguageRegistryRecord({
          locale,
          englishName: "Spanish",
          nativeName: "Español",
          textDirection: "ltr",
          fallbackLocale: "en",
          enabled: true,
        })
      : (await listPersistedLanguageRegistry()).find((row) => row.locale === locale);
  assert.ok(record, locale);
  if (!record.enabled) await updateLanguageRegistryRecord(record.languageId, { enabled: true });

  const messages: MutableTree = {};
  const packaged = readPackagedCatalog(locale).messages;
  const fingerprints: Record<string, string> = { [unrelatedPath]: "existing-manual-stamp" };
  putLeaf(messages, unrelatedPath, locale === "ar" ? "رسائل صُححت يدويًا" : "Mensajes corregidos");
  // Keep the retained 03B adapter from proposing unrelated insertions.
  const legacyPaths = new Set<string>(preparedWebUiPublicationEvidence.paths);
  for (const path of legacyPaths) {
    if (path === omittedLegacyPath) continue;
    const value = readWebUiMessagePath(packaged, path);
    assert.ok(typeof value === "string", path);
    putLeaf(messages, path, value);
  }
  if (preserve595) {
    const excluded = new Set([...legacyPaths, unrelatedPath, ...entries.map(({ path }) => path)]);
    const unstamped = catalogs.source.leaves
      .filter(
        ({ key, english }) =>
          !excluded.has(key) && isWebUiLeafStructurallyReusable(english, english),
      )
      .slice(0, 595);
    assert.equal(unstamped.length, 595);
    for (const { key, english } of unstamped) putLeaf(messages, key, english);
  }
  for (const { path, expectedTarget, previousSource } of entries) {
    if (expectedTarget != null) putLeaf(messages, path, expectedTarget);
    if (previousSource != null) {
      fingerprints[path] = assistantLocalizationSourceFingerprint(path, previousSource);
    }
  }
  const pack = await upsertWebUiMessagePack({
    locale,
    messages,
    status: "published",
    sourceNote: "manual fixture",
    sourceFingerprintsByPath: fingerprints,
  });
  return { record, pack };
}

function workflow(entries: readonly TranslationReviewCandidate[], currentCatalogs = catalogs) {
  const batches = parseTranslationReviewEvidence({
    schemaVersion: 1,
    batches: [{ id: batchId, title: "Future synthetic review", entries }],
  });
  const evidenceDigest = batches[0]!.evidenceDigest;
  const reviewContext = async () => ({
    batches,
    approvals: await readTranslationReviewApprovals([evidenceDigest]),
  });
  const publishDeps = {
    listLanguages: listPersistedLanguageRegistry,
    catalogInputs: () => currentCatalogs,
    packaged: readPackagedCatalog,
    published: getPublishedWebUiMessagePackByLocale,
    activation: getLatestLanguageActivationJobByLocale,
    reviewContext,
    persist: compareAndSetWebUiMessagePack,
  };
  const overviewDeps = {
    ...publishDeps,
    listLanguages: listAdminPersistedLanguagesForDiagnostics,
    measureCoverage: async () => unexpected(),
    plpJobs: async () => unexpected(),
    isFrozen: () => false,
  };
  const overview = () =>
    planLocalizationSynchronization({ actorUserId: actor.userId }, overviewDeps);
  const approvalDeps = { readPlan: overview, recordApproval: recordTranslationReviewApproval };
  const approve = async (reviewToken: string | null) =>
    approveAdminTranslationReview(
      { actorUserId: actor.userId, batchId, body: { reviewToken } },
      approvalDeps,
    );
  return { overview, overviewDeps, approve, approvalDeps, publishDeps, evidenceDigest };
}

type Overview = Awaited<ReturnType<typeof planLocalizationSynchronization>>;

function review(overview: Overview) {
  const batch = overview.reviewBatches?.find(({ id }) => id === batchId);
  assert.ok(batch);
  return batch;
}

function publication(overview: Overview, locale: string) {
  const row = overview.languages.find((language) => language.locale === locale);
  assert.ok(row, locale);
  const plan = row.catalog.preparedPublication;
  assert.ok(plan, locale);
  return { languageId: row.languageId, plan };
}

function publishRequest(overview: Overview, locale: string) {
  const { languageId, plan } = publication(overview, locale);
  assert.ok(plan.planToken, plan.blockers.join("; "));
  return { actorUserId: actor.userId, languageId, body: { planToken: plan.planToken } };
}

it("discovers, explicitly approves, and atomically applies runtime reviews through the same planner and executor", async () => {
  const insertion = insert();
  const unchanged = "ادخل إلى مساحة عمل {siteName}.";
  const confirmation = candidate("ar", confirmPath, {
    operation: "confirm", expectedTarget: unchanged, target: unchanged,
    previousSource: "Go to your workspace on the platform.",
  });
  const replacement = candidate("ar", replacePath, {
    operation: "replace", expectedTarget: "اختر لغة القراءة.", target: "اختر لغة الواجهة.",
    previousSource: "Choose your preferred reading language.",
  });
  const entries = [insertion, confirmation, replacement];
  const { pack } = await seed("ar", entries, { preserve595: true });
  const english: MutableTree = {};
  const packaged: MutableTree = {};
  for (const { path, source, target } of entries) {
    putLeaf(english, path, source);
    putLeaf(packaged, path, target);
  }
  const catalogInputs = () => ({
    source: prepareCatalogSource(english, "api_packaged_english"),
    parity: null,
    englishPackage: { status: "available" as const, messages: english },
  });
  const versions = [false, true].map((historical) => ({
    catalogIdentity: historical ? "old" : "current",
    englishByPath: Object.fromEntries(entries
      .filter(({ operation }) => !historical || operation !== "insert")
      .map(({ path, source, previousSource }) => [path, historical ? previousSource ?? source : source])),
    targetFingerprintsByLocale: { ar: Object.fromEntries(entries
      .filter(({ operation }) => !historical || operation !== "insert")
      .map(({ path, expectedTarget, target }) =>
        [path, fingerprintWebUiEnglishLeaf(historical ? expectedTarget! : target)])) },
  }));
  let baselineStatus: WebUiDiscoveryBaseline["status"] = "ready";
  const runtimeBaseline = async (): Promise<WebUiDiscoveryBaseline> => ({
    status: baselineStatus, catalogIdentity: "current",
    currentVersion: versions[0]!, initialAnchor: versions[1]!, previousVersions: [versions[1]!],
  });
  const publishDeps = {
    listLanguages: listPersistedLanguageRegistry,
    catalogInputs,
    packaged: () => ({ status: "available" as const, messages: packaged }),
    published: getPublishedWebUiMessagePackByLocale,
    activation: getLatestLanguageActivationJobByLocale,
    reviewContext: async () => ({ batches: [], approvals: new Map() }),
    persist: compareAndSetWebUiMessagePack,
    runtimeBaseline,
  };
  const overview = () => planLocalizationSynchronization({ actorUserId: actor.userId }, {
    ...publishDeps,
    listLanguages: async () => (await listPersistedLanguageRegistry()).filter(({ locale }) => locale === "ar"),
    measureCoverage: async () => unexpected(),
    plpJobs: async () => unexpected(),
    isFrozen: () => false,
  });
  const initial = await overview();
  assert.deepEqual(initial.runtimeDiscovery?.languages, [{
    locale: "ar", counts: { ready: 0, confirm: 1, replace: 1, packaged: 1, languageNeutral: 0, needsPreparation: 0, blocked: 0, historical: 0 },
  }]);
  assert.equal(await readRuntimeTranslationReviewApprovals(pack).then((rows) => rows.length), 0);
  const groups = initial.reviewBatches?.filter(({ origin }) => origin === "discovered") ?? [];
  assert.equal(groups.length, 3);
  assert.ok(groups.every(({ state }) => state === "review"));
  for (const batch of groups) {
    await approveAdminTranslationReview({
      actorUserId: actor.userId, batchId: batch.id, body: { reviewToken: batch.reviewToken },
    }, { readPlan: overview, recordApproval: recordTranslationReviewApproval });
  }
  assert.deepEqual(await getPublishedWebUiMessagePackByLocale("ar"), pack);
  const approved = await overview();
  const request = publishRequest(approved, "ar");
  assert.equal(approved.runtimeDiscovery?.languages[0]?.counts.ready, 3);
  baselineStatus = "mismatch";
  await assert.rejects(() => publishAdminPreparedWebUiTranslations(request, publishDeps), WebUiMessagePackRevisionConflictError);
  baselineStatus = "ready";
  const result = await publishAdminPreparedWebUiTranslations(request, publishDeps);
  assert.deepEqual(result.operationCounts, { inserted: 1, confirmed: 1, replaced: 1 });
  assert.equal(result.translationProviderCalls, 0);
  assert.equal(result.publishedRevision, pack.revision + 1);
  const saved = await getPublishedWebUiMessagePackByLocale("ar");
  const expectedMessages = structuredClone(pack.messages) as MutableTree;
  for (const row of entries) putLeaf(expectedMessages, row.path, row.target);
  assert.deepEqual(saved?.messages, expectedMessages);
  assert.equal(saved?.appliedTranslationReviewKeys?.length, 3);
  assert.ok((await overview()).reviewBatches?.every(({ state }) => state === "completed"));
  await assert.rejects(() => publishAdminPreparedWebUiTranslations(request, publishDeps), WebUiMessagePackRevisionConflictError);
});

it("rejects stale guarded approval and publication offers without invalidating the evidence receipt", async () => {
  const entry = insert();
  await seed("ar", [entry]);
  const test = workflow([entry]);
  let epoch = 5;
  const epochsAtPersist: number[] = [];
  const guarded = {
    writeMode: () => "guarded" as const,
    writeAvailability: async () => ({ state: "available" as const, epoch }),
    withExpectedEpoch: <T>(expected: number, work: () => Promise<T>): Promise<T> => {
      epochsAtPersist.push(expected);
      return work();
    },
  };
  const overview = () => planLocalizationSynchronization(
    { actorUserId: actor.userId }, { ...test.overviewDeps, ...guarded },
  );
  const approve = (reviewToken: string | null) => approveAdminTranslationReview(
    { actorUserId: actor.userId, batchId, body: { reviewToken } },
    { readPlan: overview, recordApproval: recordTranslationReviewApproval },
  );
  const staleReview = review(await overview()).reviewToken;
  assert.ok(staleReview);
  epoch++;
  await assert.rejects(() => approve(staleReview), WebUiMessagePackRevisionConflictError);
  await approve(review(await overview()).reviewToken);
  const legacy = publishRequest(await test.overview(), "ar");
  const publishDeps = { ...test.publishDeps, ...guarded };
  const first = publishRequest(await overview(), "ar");
  assert.notEqual(first.body.planToken, legacy.body.planToken);
  epoch++;
  await assert.rejects(() => publishAdminPreparedWebUiTranslations(first, publishDeps), WebUiMessagePackRevisionConflictError);
  assert.deepEqual(epochsAtPersist, []);
  const refreshed = await overview();
  assert.equal(refreshed.reviewBatches?.find(({ id }) => id === batchId)?.state, "approved");
  const result = await publishAdminPreparedWebUiTranslations(publishRequest(refreshed, "ar"), publishDeps);
  assert.equal(result.publishedKeyCount, 1);
  assert.deepEqual(epochsAtPersist, [7]);
  assert.equal((await overview()).reviewBatches?.find(({ id }) => id === batchId)?.state, "completed");
});

it("records approval separately, then inserts, confirms, and replaces only the approved leaves", async () => {
  const unchanged = "ادخل إلى مساحة عمل {siteName}.";
  const entries = [
    insert(),
    candidate("ar", confirmPath, {
      operation: "confirm",
      expectedTarget: unchanged,
      target: unchanged,
      previousSource: "Go to your workspace on the platform.",
    }),
    candidate("ar", replacePath, {
      operation: "replace",
      expectedTarget: "اختر لغة القراءة.",
      target: "اختر لغة الواجهة.",
      previousSource: "Choose your preferred reading language.",
    }),
  ];
  assert.notEqual(
    readWebUiMessagePath(readPackagedCatalog("ar").messages, insertPath),
    entries[0]!.target,
  );
  const { pack } = await seed("ar", entries, { preserve595: true });
  const test = workflow(entries);
  const initial = await test.overview();
  const batch = review(initial);
  assert.equal(batch.state, "review");
  assert.ok(batch.reviewToken);
  assert.ok(
    batch.entries.every(({ state, validation }) => state === "review" && validation === "passed"),
  );
  assert.equal(publication(initial, "ar").plan.planToken, null);
  assert.equal((await readTranslationReviewApprovals([test.evidenceDigest])).size, 0);

  const approval = await test.approve(batch.reviewToken);
  assert.deepEqual(approval, { batchId, approvedAt: approval.approvedAt });
  assert.ok(Number.isFinite(Date.parse(approval.approvedAt)));
  assert.deepEqual(
    (await readTranslationReviewApprovals([test.evidenceDigest])).get(test.evidenceDigest),
    {
      evidenceDigest: test.evidenceDigest,
      approvedAt: approval.approvedAt,
      approvedByParticipantId: actor.participantId,
    },
  );
  await assert.rejects(
    () => test.approve(batch.reviewToken),
    WebUiMessagePackRevisionConflictError,
  );
  assert.deepEqual(await getPublishedWebUiMessagePackByLocale("ar"), pack);

  const approved = await test.overview();
  assert.equal(review(approved).state, "approved");
  assert.equal(review(approved).reviewToken, null);
  const counts = { inserted: 1, confirmed: 1, replaced: 1 };
  assert.deepEqual(publication(approved, "ar").plan.operationCounts, counts);
  assert.equal(publication(approved, "ar").plan.translationProviderCalls, 0);
  const request = publishRequest(approved, "ar");
  const result = await publishAdminPreparedWebUiTranslations(request, test.publishDeps);
  const saved = await getPublishedWebUiMessagePackByLocale("ar");
  assert.ok(saved);
  assert.equal(saved.revision, pack.revision + 1);
  assert.equal(saved.updatedByParticipantId, actor.participantId);
  assert.equal(saved.sourceNote, pack.sourceNote);
  assert.equal(result.publishedKeyCount, 3);
  assert.equal(result.previousRevision, pack.revision);
  assert.equal(result.publishedRevision, saved.revision);
  assert.equal(result.translationProviderCalls, 0);
  assert.deepEqual(result.operationCounts, counts);

  const expectedMessages = structuredClone(pack.messages) as MutableTree;
  putLeaf(expectedMessages, insertPath, entries[0]!.target);
  putLeaf(expectedMessages, replacePath, entries[2]!.target);
  // No write to the confirmed text, the manual leaf, or the 595 unstamped legacy leaves.
  assert.deepEqual(saved.messages, expectedMessages);
  assert.deepEqual(saved.sourceFingerprintsByPath, {
    ...pack.sourceFingerprintsByPath,
    ...Object.fromEntries(
      entries.map(({ path, source }) => [
        path,
        assistantLocalizationSourceFingerprint(path, source),
      ]),
    ),
  });
  const completed = await test.overview();
  assert.equal(review(completed).state, "completed");
  assert.equal(publication(completed, "ar").plan.planToken, null);
  await assert.rejects(
    () =>
      publishAdminPreparedWebUiTranslations(request, {
        ...test.publishDeps,
        persist: async () => unexpected(),
      }),
    WebUiMessagePackRevisionConflictError,
  );
  assert.deepEqual(await getPublishedWebUiMessagePackByLocale("ar"), saved);
});

it("does not replay a consumed replacement after a manual edit restores the original wording", async () => {
  const entry = candidate("ar", replacePath, {
    operation: "replace",
    expectedTarget: "اختر لغة القراءة.",
    target: "اختر لغة الواجهة.",
  });
  const { pack } = await seed("ar", [entry]);
  const test = workflow([entry]);
  await test.approve(review(await test.overview()).reviewToken);
  const request = publishRequest(await test.overview(), "ar");
  await publishAdminPreparedWebUiTranslations(request, test.publishDeps);
  const saved = await getPublishedWebUiMessagePackByLocale("ar");
  assert.ok(saved);
  assert.equal(saved.appliedTranslationReviewKeys?.length, 1);
  const manual = await compareAndSetWebUiMessagePack({
    locale: "ar",
    messages: pack.messages,
    expectedRevision: saved.revision,
    sourceFingerprintsByPath: pack.sourceFingerprintsByPath,
  });
  assert.deepEqual(manual.appliedTranslationReviewKeys, saved.appliedTranslationReviewKeys);
  const after = await test.overview();
  assert.equal(publication(after, "ar").plan.planToken, null);
  assert.match(review(after).entries[0]?.reason ?? "", /already applied/i);
  await assert.rejects(
    () => publishAdminPreparedWebUiTranslations(request, test.publishDeps),
    WebUiMessagePackRevisionConflictError,
  );
  assert.deepEqual(await getPublishedWebUiMessagePackByLocale("ar"), manual);
});

it("does not bypass missing approval through the retained 03B adapter or a caller-supplied token", async () => {
  const path = "notifications.errors.notFound";
  const target = readWebUiMessagePath(readPackagedCatalog("ar").messages, path);
  assert.ok(typeof target === "string");
  const entries = [candidate("ar", path, { operation: "insert", expectedTarget: null, target })];
  const { pack } = await seed("ar", entries, { omittedLegacyPath: path });
  const test = workflow(entries);
  const legacyOverview = await planLocalizationSynchronization(
    { actorUserId: actor.userId },
    {
      ...test.overviewDeps,
      reviewContext: async () => ({ batches: [], approvals: new Map() }),
    },
  );
  const legacyRequest = publishRequest(legacyOverview, "ar");
  const unapproved = await test.overview();
  assert.equal(review(unapproved).state, "review");
  assert.equal(publication(unapproved, "ar").plan.eligibleCount, 0);
  assert.equal(publication(unapproved, "ar").plan.planToken, null);
  await assert.rejects(
    () =>
      publishAdminPreparedWebUiTranslations(legacyRequest, {
        ...test.publishDeps,
        persist: async () => unexpected(),
      }),
    WebUiMessagePackRevisionConflictError,
  );
  assert.deepEqual(await getPublishedWebUiMessagePackByLocale("ar"), pack);
});

it("rejects stale approvals and publication plans when source, target evidence, or live wording changes", async () => {
  const entry = candidate("ar", replacePath, {
    operation: "replace",
    expectedTarget: "اختر لغة القراءة.",
    target: "اختر لغة الواجهة.",
  });
  const { pack } = await seed("ar", [entry]);
  const test = workflow([entry]);
  const beforeApproval = review(await test.overview());
  const revised = workflow([{ ...entry, target: "حدد لغة الواجهة." }]);
  assert.notEqual(revised.evidenceDigest, test.evidenceDigest);
  await assert.rejects(
    () => revised.approve(beforeApproval.reviewToken),
    WebUiMessagePackRevisionConflictError,
  );
  await test.approve(beforeApproval.reviewToken);
  const request = publishRequest(await test.overview(), "ar");
  assert.equal(review(await revised.overview()).state, "review");

  const newEnglish: WebUiMessageTree = structuredClone(catalogs.englishPackage.messages!);
  putLeaf(newEnglish as MutableTree, entry.path, "Select a different interface language.");
  const changedSource = workflow([entry], {
    ...catalogs,
    source: prepareCatalogSource(newEnglish, catalogs.source.basis),
    englishPackage: { ...catalogs.englishPackage, messages: newEnglish },
  });
  const staleSource = review(await changedSource.overview()).entries[0]!;
  assert.equal(staleSource.state, "blocked");
  assert.match(staleSource.reason ?? "", /English source no longer matches/i);
  for (const variant of [changedSource, revised]) {
    await assert.rejects(
      () =>
        publishAdminPreparedWebUiTranslations(request, {
          ...variant.publishDeps,
          persist: async () => unexpected(),
        }),
      WebUiMessagePackRevisionConflictError,
    );
    assert.deepEqual(await getPublishedWebUiMessagePackByLocale("ar"), pack);
  }

  const messages = structuredClone(pack.messages) as MutableTree;
  putLeaf(messages, entry.path, "صياغة يدوية أحدث.");
  const manual = await compareAndSetWebUiMessagePack({
    locale: "ar",
    messages,
    expectedRevision: pack.revision,
  });
  const staleTarget = review(await test.overview()).entries[0]!;
  assert.equal(staleTarget.state, "blocked");
  assert.match(staleTarget.reason ?? "", /published wording changed/i);
  await assert.rejects(
    () =>
      publishAdminPreparedWebUiTranslations(request, {
        ...test.publishDeps,
        persist: async () => unexpected(),
      }),
    WebUiMessagePackRevisionConflictError,
  );
  assert.deepEqual(await getPublishedWebUiMessagePackByLocale("ar"), manual);
});

it("keeps a concurrent manual CAS winner, then omits completed locales from a fresh retry", async () => {
  const entries = [insert(), insert("es", "Explora las páginas públicas de {siteName}.")];
  const { pack: spanish } = await seed(
    "es",
    entries.filter(({ locale }) => locale === "es"),
  );
  await seed(
    "ar",
    entries.filter(({ locale }) => locale === "ar"),
  );
  const test = workflow(entries);
  await test.approve(review(await test.overview()).reviewToken);
  const approved = await test.overview();
  await publishAdminPreparedWebUiTranslations(publishRequest(approved, "ar"), test.publishDeps);
  const arabicSaved = await getPublishedWebUiMessagePackByLocale("ar");
  const oldSpanish = publishRequest(approved, "es");

  const messages = structuredClone(spanish.messages) as MutableTree;
  putLeaf(messages, unrelatedPath, "Mensajes editados durante la publicación");
  let raced = 0;
  await assert.rejects(
    () =>
      publishAdminPreparedWebUiTranslations(oldSpanish, {
        ...test.publishDeps,
        persist: async (input) => {
          raced++;
          assert.equal(input.expectedRevision, spanish.revision);
          await compareAndSetWebUiMessagePack({
            locale: "es",
            messages,
            expectedRevision: spanish.revision,
            sourceFingerprintsByPath: spanish.sourceFingerprintsByPath,
          });
          return compareAndSetWebUiMessagePack(input);
        },
      }),
    WebUiMessagePackRevisionConflictError,
  );
  assert.equal(raced, 1);
  const manual = await getPublishedWebUiMessagePackByLocale("es");
  assert.equal(manual?.revision, spanish.revision + 1);
  assert.deepEqual(manual?.messages, messages);
  assert.deepEqual(manual?.sourceFingerprintsByPath, spanish.sourceFingerprintsByPath);

  const refreshed = await test.overview();
  assert.deepEqual(
    refreshed.languages
      .filter(({ catalog }) => catalog.preparedPublication?.planToken)
      .map(({ locale }) => locale),
    ["es"],
  );
  const retry = publishRequest(refreshed, "es");
  assert.notEqual(retry.body.planToken, oldSpanish.body.planToken);
  await assert.rejects(
    () =>
      publishAdminPreparedWebUiTranslations(oldSpanish, {
        ...test.publishDeps,
        persist: async () => unexpected(),
      }),
    WebUiMessagePackRevisionConflictError,
  );
  const result = await publishAdminPreparedWebUiTranslations(retry, test.publishDeps);
  assert.deepEqual(result.operationCounts, { inserted: 1, confirmed: 0, replaced: 0 });
  const saved = await getPublishedWebUiMessagePackByLocale("es");
  assert.equal(
    readWebUiMessagePath(saved?.messages, unrelatedPath),
    readWebUiMessagePath(messages, unrelatedPath),
  );
  assert.equal(readWebUiMessagePath(saved?.messages, insertPath), entries[1]!.target);
  assert.deepEqual(await getPublishedWebUiMessagePackByLocale("ar"), arabicSaved);
  assert.equal(review(await test.overview()).state, "completed");
});

it("accepts structurally valid RTL and LTR ICU messages and blocks invalid options before approval", async () => {
  const source = "<strong>{count, plural, =0 {None} one {# result} other {# results}}</strong>";
  assert.ok(
    hasCompatibleReviewStructure(
      source,
      "<strong>{count, plural, =0 {لا نتائج} one {نتيجة واحدة} two {نتيجتان} other {# نتائج}}</strong>",
    ),
  );
  assert.ok(
    hasCompatibleReviewStructure(
      source,
      "<strong>{count, plural, =0 {Sin resultados} one {# resultado} other {# resultados}}</strong>",
    ),
  );
  assert.equal(
    hasCompatibleReviewStructure(
      source,
      "<strong>{count, plural, =1 {Sin resultados} one {# resultado} other {# resultados}}</strong>",
    ),
    false,
  );
  assert.equal(
    hasCompatibleReviewStructure(
      source,
      "{count, plural, =0 {Sin resultados} one {# resultado} other {# resultados}}",
    ),
    false,
  );

  const entries = [
    candidate("ar", numberPath, {
      operation: "insert",
      expectedTarget: null,
      target: "اختصر رسالتك إلى {limit, date} حرفًا.",
    }),
    candidate("es", numberPath, {
      operation: "insert",
      expectedTarget: null,
      target: "Acorta el mensaje a {limit, number caracteres.",
    }),
  ];
  const { pack: arabic } = await seed("ar", [entries[0]!], { omittedLegacyPath: numberPath });
  const { pack: spanish } = await seed("es", [entries[1]!], { omittedLegacyPath: numberPath });
  const test = workflow(entries);
  const overview = await test.overview();
  const batch = review(overview);
  assert.equal(batch.state, "blocked");
  assert.equal(batch.reviewToken, null);
  for (const entry of batch.entries) {
    assert.equal(entry.validation, "failed");
    assert.match(entry.reason ?? "", /ICU/i);
    assert.equal(publication(overview, entry.locale).plan.planToken, null);
  }
  await assert.rejects(() => test.approve("a".repeat(64)), WebUiMessagePackRevisionConflictError);
  assert.equal((await readTranslationReviewApprovals([test.evidenceDigest])).size, 0);
  assert.deepEqual(await getPublishedWebUiMessagePackByLocale("ar"), arabic);
  assert.deepEqual(await getPublishedWebUiMessagePackByLocale("es"), spanish);
});

it("authorizes administrators before reading evidence or persisting approval or publication", async () => {
  const entries = [insert()];
  const { pack, record } = await seed("ar", entries);
  const test = workflow(entries);
  const token = "a".repeat(64);
  for (const [actorUserId, error] of [
    ["member", AdministrationForbiddenError],
    ["", AdministrationUnauthorizedError],
  ] as const) {
    await assert.rejects(
      () =>
        planLocalizationSynchronization(
          { actorUserId },
          {
            ...test.overviewDeps,
            catalogInputs: unexpected,
            reviewContext: async () => unexpected(),
          },
        ),
      error,
    );
    await assert.rejects(
      () =>
        approveAdminTranslationReview(
          {
            actorUserId,
            batchId,
            body: { reviewToken: token },
          },
          { readPlan: async () => unexpected(), recordApproval: async () => unexpected() },
        ),
      error,
    );
    await assert.rejects(
      () =>
        publishAdminPreparedWebUiTranslations(
          {
            actorUserId,
            languageId: record.languageId,
            body: { planToken: token },
          },
          {
            ...test.publishDeps,
            listLanguages: async () => unexpected(),
            persist: async () => unexpected(),
          },
        ),
      error,
    );
  }
  assert.equal((await readTranslationReviewApprovals([test.evidenceDigest])).size, 0);
  assert.deepEqual(await getPublishedWebUiMessagePackByLocale("ar"), pack);
});
