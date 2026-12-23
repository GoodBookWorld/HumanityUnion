import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { afterEach, beforeEach, it } from "node:test";

import {
  AdministrationForbiddenError,
  AdministrationUnauthorizedError,
} from "../../../src/modules/administration/administration.errors.js";
import {
  getLatestLanguageActivationJobByLocale,
  listLanguageActivationJobs,
  resetLanguageActivationJobStoreForTests,
  setLanguageActivationJobForceMemoryForTests,
} from "../../../src/modules/language/language-localization-activation/language-activation-job.repository.js";
import {
  ensureLanguageRegistrySeeded,
  listPersistedLanguageRegistry,
  resetLanguageRegistryStoreForTests,
  setLanguageRegistryForceMemoryForTests,
  updateLanguageRegistryRecord,
} from "../../../src/modules/language/language-registry/language-registry.repository.js";
import { setLanguageRegistryAdminAssertOverrideForTests } from "../../../src/modules/language/language-registry/language-registry.service.js";
import { planLocalizationSynchronization } from "../../../src/modules/language/localization-synchronization-plan.service.js";
import {
  readCatalogInputs,
  readPackagedCatalog,
} from "../../../src/modules/web-ui-message-packs/observe-web-ui-synchronization.js";
import { planPreparedWebUiPublication } from "../../../src/modules/web-ui-message-packs/plan-prepared-web-ui-publication.js";
import { preparedWebUiPublicationEvidence as evidence } from "../../../src/modules/web-ui-message-packs/prepared-web-ui-publication-evidence.js";
import { readWebUiMessagePath } from "../../../src/modules/web-ui-message-packs/web-ui-leaf-reuse.js";
import { WebUiMessagePackRevisionConflictError } from "../../../src/modules/web-ui-message-packs/web-ui-message-pack.errors.js";
import {
  compareAndSetWebUiMessagePack,
  getPublishedWebUiMessagePackByLocale,
  listWebUiMessagePacks,
  resetWebUiMessagePackStoreForTests,
  setWebUiMessagePackForceMemoryForTests,
  upsertWebUiMessagePack,
} from "../../../src/modules/web-ui-message-packs/web-ui-message-pack.repository.js";
import {
  publishAdminPreparedWebUiTranslations,
  setWebUiMessagePackAdminAssertOverrideForTests,
} from "../../../src/modules/web-ui-message-packs/web-ui-message-pack.service.js";
import { collectStringPaths } from "../../../src/modules/web-ui-message-packs/web-ui-message-pack.validate.js";

const locale = "ar";
const actor = { userId: "admin", participantId: "admin-participant" };
const manualPath = "notifications.errors.notFound";
const unchangedPath = "workspace.messages";

const deps = {
  listLanguages: listPersistedLanguageRegistry,
  catalogInputs: readCatalogInputs,
  packaged: readPackagedCatalog,
  published: getPublishedWebUiMessagePackByLocale,
  activation: getLatestLanguageActivationJobByLocale,
  persist: compareAndSetWebUiMessagePack,
};

beforeEach(() => {
  setLanguageRegistryForceMemoryForTests(true);
  setLanguageActivationJobForceMemoryForTests(true);
  setWebUiMessagePackForceMemoryForTests(true);
  const authorize = async (id: string) => {
    if (id === "member") throw new AdministrationForbiddenError();
    if (id !== actor.userId) throw new AdministrationUnauthorizedError();
    return actor;
  };
  setLanguageRegistryAdminAssertOverrideForTests(authorize);
  setWebUiMessagePackAdminAssertOverrideForTests(authorize);
});

afterEach(() => {
  resetLanguageRegistryStoreForTests();
  resetLanguageActivationJobStoreForTests();
  resetWebUiMessagePackStoreForTests();
  setLanguageRegistryForceMemoryForTests(false);
  setLanguageActivationJobForceMemoryForTests(false);
  setWebUiMessagePackForceMemoryForTests(false);
  setLanguageRegistryAdminAssertOverrideForTests(null);
  setWebUiMessagePackAdminAssertOverrideForTests(null);
});

async function setup(manualCorrection = false) {
  await ensureLanguageRegistrySeeded();
  const record = (await listPersistedLanguageRegistry()).find((row) => row.locale === locale);
  assert.ok(record);
  if (!record.enabled) await updateLanguageRegistryRecord(record.languageId, { enabled: true });
  const published = await upsertWebUiMessagePack({
    locale,
    status: "published",
    messages: {
      workspace: { messages: "رسائلي" },
      ...(manualCorrection ? { notifications: { errors: { notFound: "تصحيح يدوي" } } } : {}),
    },
    sourceFingerprintsByPath: { [unchangedPath]: "existing-stamp" },
    sourceNote: "existing publication",
  });
  const { languages } = await planLocalizationSynchronization({ actorUserId: actor.userId });
  const row = languages.find((row) => row.languageId === record.languageId)!;
  const plan = row.catalog.preparedPublication!;
  assert.ok(plan.planToken, plan.blockers.join("; "));
  return {
    record,
    published,
    row,
    plan,
    request: {
      actorUserId: actor.userId,
      languageId: record.languageId,
      body: { planToken: plan.planToken },
    },
  };
}

it("revalidates 30 exact entries in each of the nine locales with the WEB ICU parser", () => {
  const requireWeb = createRequire(new URL("../../../../web/package.json", import.meta.url));
  const requireNextIntl = createRequire(requireWeb.resolve("next-intl"));
  const requireUseIntl = createRequire(requireNextIntl.resolve("use-intl"));
  const requireFormat = createRequire(requireUseIntl.resolve("intl-messageformat"));
  const { parse } = requireFormat("@formatjs/icu-messageformat-parser") as {
    parse: (message: string) => unknown;
  };
  const catalogs = readCatalogInputs();
  assert.equal(evidence.paths.length, 30);
  const locales = Object.keys(evidence.digests).filter((value) => value !== "en");
  assert.equal(locales.length, 9);
  for (const locale of locales) {
    const prepared = planPreparedWebUiPublication({
      languageId: locale,
      locale,
      catalogs,
      packaged: readPackagedCatalog(locale).messages,
      published: {
        locale,
        status: "published",
        revision: 1,
        packId: locale,
        messages: {},
        createdAt: "now",
        updatedAt: "now",
      },
      activation: null,
    })!;
    assert.deepEqual(prepared.plan.blockers, [], locale);
    assert.equal(prepared.plan.eligibleCount, 30, locale);
    for (const { path, value } of prepared.insertions) {
      const english = readWebUiMessagePath(catalogs.englishPackage.messages, path);
      assert.equal(typeof english, "string", path);
      assert.doesNotThrow(() => parse(english as string), path);
      assert.doesNotThrow(() => parse(value), `${locale}: ${path}`);
      if ((english as string).includes("{limit, number}")) {
        assert.ok(value.includes("{limit, number}"), `${locale}: ${path}`);
      }
    }
  }
});

it("publishes 30 keys atomically for one locale and verifies values, stamps and report without provider calls", async (t) => {
  const { request, published, row } = await setup();
  await upsertWebUiMessagePack({ locale: "es", messages: { workspace: { messages: "Mensajes" } } });
  const before = {
    other: await getPublishedWebUiMessagePackByLocale("es"),
    languages: await listPersistedLanguageRegistry(),
    activation: await listLanguageActivationJobs(),
  };
  const network = t.mock.method(globalThis, "fetch", async () =>
    assert.fail("Unexpected network or provider call"),
  );
  assert.equal(row.catalog.counts?.readyToPublish, 30);
  assert.equal(
    row.issues.find((issue) => issue.type === "verified_prepared_unpublished")?.keyCount,
    30,
  );
  const result = await publishAdminPreparedWebUiTranslations(request);
  const next = (await getPublishedWebUiMessagePackByLocale(locale))!;
  assert.deepEqual(result, {
    locale,
    publishedKeyCount: 30,
    previousRevision: 1,
    publishedRevision: 2,
    publishedAt: next.updatedAt,
    reviewCount: 0,
    translationProviderCalls: 0,
  });
  assert.equal(next.updatedByParticipantId, actor.participantId);
  assert.equal(next.sourceNote, published.sourceNote);
  assert.equal(next.sourceFingerprintsByPath?.[unchangedPath], "existing-stamp");
  assert.equal(readWebUiMessagePath(next.messages, unchangedPath), "رسائلي");
  assert.deepEqual(
    collectStringPaths(next.messages).sort(),
    [...evidence.paths, unchangedPath].sort(),
  );
  const source = new Map(
    readCatalogInputs().source.leaves.map((leaf) => [leaf.key, leaf.fingerprint]),
  );
  for (const path of evidence.paths) {
    assert.equal(
      readWebUiMessagePath(next.messages, path),
      readWebUiMessagePath(readPackagedCatalog(locale).messages, path),
    );
    assert.equal(next.sourceFingerprintsByPath?.[path], source.get(path));
  }
  const updated = (
    await planLocalizationSynchronization({ actorUserId: actor.userId })
  ).languages.find((language) => language.locale === locale)!;
  assert.equal(updated.catalog.preparedPublication?.alreadyPublishedCount, 30);
  assert.equal(updated.catalog.preparedPublication?.planToken, null);
  await assert.rejects(
    () => publishAdminPreparedWebUiTranslations(request),
    WebUiMessagePackRevisionConflictError,
  );
  assert.deepEqual(await getPublishedWebUiMessagePackByLocale("es"), before.other);
  assert.deepEqual(await listPersistedLanguageRegistry(), before.languages);
  assert.deepEqual(await listLanguageActivationJobs(), before.activation);
  assert.equal(network.mock.callCount(), 0);
});

it("does not replace or stamp a manual correction, even when it is on a verified release path", async () => {
  const { request, plan } = await setup(true);
  assert.equal(plan.eligibleCount, 29);
  assert.equal(plan.reviewCount, 1);
  const result = await publishAdminPreparedWebUiTranslations(request);
  const saved = (await getPublishedWebUiMessagePackByLocale(locale))!;
  assert.equal(result.publishedKeyCount, 29);
  assert.equal(result.reviewCount, 1);
  assert.equal(readWebUiMessagePath(saved.messages, manualPath), "تصحيح يدوي");
  assert.equal(saved.sourceFingerprintsByPath?.[manualPath], undefined);
});

it("blocks unavailable or ongoing activation and avoids inserting through an occupied parent", async () => {
  const { record, published } = await setup();
  const input = {
    languageId: record.languageId,
    locale,
    catalogs: readCatalogInputs(),
    packaged: readPackagedCatalog(locale).messages,
    published: { ...published, messages: { notifications: "Existing branch" } },
  };
  for (const activation of [
    "queued",
    "running",
    "waiting_for_data",
    "failed",
    "unavailable",
  ] as const) {
    const planned = planPreparedWebUiPublication({ ...input, activation })!;
    assert.equal(planned.plan.planToken, null);
    assert.match(planned.plan.blockers.join(), /activation/i);
  }
  assert.equal(
    planPreparedWebUiPublication({ ...input, published: null, activation: null })?.plan.planToken,
    null,
  );
  const planned = planPreparedWebUiPublication({ ...input, activation: "completed" })!;
  assert.ok(planned.plan.planToken);
  assert.equal(
    planned.plan.reviewCount,
    evidence.paths.filter((path) => path.startsWith("notifications.")).length,
  );
  assert.ok(planned.insertions.every(({ path }) => !path.startsWith("notifications.")));
});

it("rejects a changed English fingerprint, changed packaged value, and validation failure without writing", async () => {
  const { request, published } = await setup();
  const original = readCatalogInputs();
  const invalidCases = [
    {
      ...deps,
      catalogInputs: () => ({
        ...original,
        source: {
          ...original.source,
          leaves: original.source.leaves.map((leaf) =>
            leaf.key === manualPath ? { ...leaf, english: "Changed source" } : leaf,
          ),
        },
      }),
    },
    {
      ...deps,
      packaged: () => {
        const catalog = structuredClone(readPackagedCatalog(locale));
        (catalog.messages!.notifications as { errors: { notFound: string } }).errors.notFound =
          "تغيير {bad, number}";
        return catalog;
      },
    },
  ];
  for (const current of invalidCases) {
    await assert.rejects(
      () =>
        publishAdminPreparedWebUiTranslations(request, {
          ...current,
          persist: async () => assert.fail("Validation must precede persistence"),
        }),
      WebUiMessagePackRevisionConflictError,
    );
    assert.deepEqual(await getPublishedWebUiMessagePackByLocale(locale), published);
  }
});

it("preserves the prior pack on a failed write, then publishes exactly once when requests race", async () => {
  const { request, published } = await setup();
  await assert.rejects(
    () =>
      publishAdminPreparedWebUiTranslations(request, {
        ...deps,
        persist: async () => {
          throw new Error("Write failed before commit");
        },
      }),
    /Write failed before commit/,
  );
  assert.deepEqual(await getPublishedWebUiMessagePackByLocale(locale), published);
  const results = await Promise.allSettled([
    publishAdminPreparedWebUiTranslations(request),
    publishAdminPreparedWebUiTranslations(request),
  ]);
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
  const rejected = results.find((result) => result.status === "rejected")!;
  assert.ok(rejected.reason instanceof WebUiMessagePackRevisionConflictError);
  assert.equal((await getPublishedWebUiMessagePackByLocale(locale))?.revision, 2);
});

it("rejects a concurrent unrelated edit between validation and persistence", async () => {
  const { request, published } = await setup();
  await assert.rejects(
    () =>
      publishAdminPreparedWebUiTranslations(request, {
        ...deps,
        persist: async (input) => {
          await compareAndSetWebUiMessagePack({
            locale,
            expectedRevision: published.revision,
            messages: { workspace: { messages: "جديد" } },
          });
          return compareAndSetWebUiMessagePack(input);
        },
      }),
    WebUiMessagePackRevisionConflictError,
  );
  assert.deepEqual((await getPublishedWebUiMessagePackByLocale(locale))?.messages, {
    workspace: { messages: "جديد" },
  });
});

it("does not replay a successful write if verification of its response is unavailable", async () => {
  const { request } = await setup();
  await assert.rejects(
    () =>
      publishAdminPreparedWebUiTranslations(request, {
        ...deps,
        persist: async (input) => {
          const saved = await compareAndSetWebUiMessagePack(input);
          return { ...saved, sourceFingerprintsByPath: null };
        },
      }),
    /Could not verify the prepared publication post-image/,
  );
  await assert.rejects(
    () => publishAdminPreparedWebUiTranslations(request),
    WebUiMessagePackRevisionConflictError,
  );
  const status = (
    await planLocalizationSynchronization({ actorUserId: actor.userId })
  ).languages.find((language) => language.locale === locale)!;
  assert.equal(status.catalog.preparedPublication?.alreadyPublishedCount, 30);
  assert.equal(status.catalog.publishedRevision, 2);
});

it("authorizes before reading the plan, and rejects caller-supplied publication values", async () => {
  const { request, published } = await setup();
  for (const [actorUserId, error] of [
    ["member", AdministrationForbiddenError],
    ["", AdministrationUnauthorizedError],
  ] as const) {
    await assert.rejects(
      () =>
        publishAdminPreparedWebUiTranslations(
          { ...request, actorUserId },
          {
            ...deps,
            listLanguages: async () => assert.fail("Unauthorized catalog read"),
          },
        ),
      error,
    );
  }
  await assert.rejects(
    () =>
      publishAdminPreparedWebUiTranslations({
        ...request,
        body: { ...request.body, paths: [manualPath] },
      }),
    /valid synchronization plan token/,
  );
  assert.deepEqual(await listWebUiMessagePacks(), [published]);
});
