/**
 * HU-LOC-INT-05 — admin content translation check and recovery.
 * Uses the deterministic provider and does not call Gemini.
 */
process.env.CONTENT_TRANSLATION_PERSISTENCE = "memory";
process.env.TRANSLATION_PROVIDER = "deterministic";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, it } from "node:test";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type { BlogPost } from "@hu/types";

import { AdministrationForbiddenError } from "../../../src/modules/administration/administration.errors.js";
import {
  ADMIN_CONTENT_TRANSLATION_RECOVERY_BATCH,
  AdminContentTranslationRecoveryBusyError,
  checkAdminContentTranslations,
  getAdminContentTranslationRecoveryOptions,
  resetAdminContentTranslationRecoveryForTests,
  updateAdminContentTranslations,
} from "../../../src/modules/language/admin-content-translation-recovery.js";
import {
  enqueueContentTranslationWarmRequested,
  listContentTranslationWarmAttempts,
  markContentTranslationWarmMemoryFailedForTests,
  resetContentTranslationWarmMemoryForTests,
  setContentTranslationWarmForceMemoryForTests,
} from "../../../src/modules/language/content-translation-warm-enqueue.js";
import { loadTranslatableSource } from "../../../src/modules/language/content-translation.service.js";
import { resumeLocalizationReconciliationOnBoot } from "../../../src/modules/language/localization-reconciliation-driver.js";
import { setLanguageRegistryAdminAssertOverrideForTests } from "../../../src/modules/language/language-registry/language-registry.service.js";
import {
  ensureLanguageRegistrySeeded,
  resetLanguageRegistryStoreForTests,
  setLanguageRegistryForceMemoryForTests,
  updateLanguageRegistryRecord,
} from "../../../src/modules/language/language-registry/language-registry.repository.js";
import { upsertContentTranslation } from "../../../src/modules/language/persistence/content-translation.repository.js";
import {
  resetContentTranslationMemoryStoreForTests,
  snapshotContentTranslationMemory,
} from "../../../src/modules/language/persistence/content-translation.memory.store.js";
import { DeterministicTranslationProvider } from "../../../src/modules/language/providers/deterministic-translation-provider.js";
import {
  resetTranslationProviderForTests,
  setTranslationProviderForTests,
} from "../../../src/modules/language/resolve-translation-provider.js";
import {
  disableBlogMemoryPersistenceForTests,
  insertBlogPost,
  listBlogMemoryPostsForTests,
  resetBlogMemoryPersistenceForTests,
} from "../../../src/modules/blog/persistence/blog.repository.js";

const ACTOR = "admin-int05";
const apiRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

function publishedBlogList() {
  return {
    listPublishedBlogPostsForSearch: async () =>
      listBlogMemoryPostsForTests()
        .filter((post) => post.status === "published")
        .map((post) => ({ postId: post.postId })),
  };
}

function blogPost(postId: string, status: BlogPost["status"]): BlogPost {
  const now = "2026-06-01T00:00:00.000Z";
  return {
    postId,
    slug: postId,
    title: "River recovery",
    excerpt: "A public excerpt.",
    content: "<p>The river needs restoration.</p>",
    status,
    originalLanguage: "en",
    authorParticipantId: "author-int05",
    authorDisplayNameSnapshot: "Author",
    categoryId: "environment",
    tags: [],
    publishedVersion: 1,
    publishedAt: now,
    createdAt: now,
    updatedAt: now,
    coverMedia: null,
    editorialHistory: [],
    safetyOutcome: "accepted",
    review: { reviewStatus: "approved" },
  };
}

async function seedLocales(): Promise<void> {
  for (const languageId of ["lang-uk", "lang-ar"]) {
    await updateLanguageRegistryRecord(languageId, {
      enabled: true,
      contentTranslationEnabled: true,
    });
  }
}

const provider = new DeterministicTranslationProvider();
let frozenBefore: string | undefined;

beforeEach(async () => {
  frozenBefore = process.env.CONTENT_TRANSLATION_FROZEN;
  process.env.CONTENT_TRANSLATION_FROZEN = "false";
  resetAdminContentTranslationRecoveryForTests();
  resetContentTranslationMemoryStoreForTests();
  resetContentTranslationWarmMemoryForTests();
  setContentTranslationWarmForceMemoryForTests(true);
  resetTranslationProviderForTests();
  provider.clearLastRequestForTests();
  setTranslationProviderForTests(provider);
  setLanguageRegistryForceMemoryForTests(true);
  resetLanguageRegistryStoreForTests();
  await ensureLanguageRegistrySeeded();
  await seedLocales();
  resetBlogMemoryPersistenceForTests();
  await insertBlogPost(blogPost("published-blog", "published"));
  await insertBlogPost(blogPost("draft-blog", "draft"));
  setLanguageRegistryAdminAssertOverrideForTests(async (userId) => {
    if (userId !== ACTOR) {
      throw new AdministrationForbiddenError("Administrator access is required.");
    }
    return { userId, participantId: "member-admin-int05" };
  });
});

afterEach(() => {
  if (frozenBefore === undefined) {
    delete process.env.CONTENT_TRANSLATION_FROZEN;
  } else {
    process.env.CONTENT_TRANSLATION_FROZEN = frozenBefore;
  }
  resetAdminContentTranslationRecoveryForTests();
  setLanguageRegistryAdminAssertOverrideForTests(null);
  resetContentTranslationMemoryStoreForTests();
  resetContentTranslationWarmMemoryForTests();
  setContentTranslationWarmForceMemoryForTests(false);
  resetTranslationProviderForTests();
  resetLanguageRegistryStoreForTests();
  setLanguageRegistryForceMemoryForTests(false);
  disableBlogMemoryPersistenceForTests();
});

describe("admin content translation recovery", () => {
  it("rejects a non-administrator and an unknown content type", async () => {
    await assert.rejects(
      () => checkAdminContentTranslations({ actorUserId: "member", sourceKind: "blog_post" }),
      AdministrationForbiddenError,
    );
    await assert.rejects(
      () =>
        checkAdminContentTranslations({
          actorUserId: ACTOR,
          locale: "uk",
          sourceKind: "private_note",
        }),
      /registered public content type/,
    );
  });

  it("checks the selected scope without calling the provider or queueing work", async () => {
    const checked = await checkAdminContentTranslations({
      actorUserId: ACTOR,
      locale: "uk",
      sourceKind: "blog_post",
      deps: publishedBlogList(),
    });
    assert.equal(provider.getLastRequestForTests(), null);
    assert.equal(checked.frozen, false);
    assert.deepEqual(checked.scope.locales, ["uk"]);
    assert.deepEqual(checked.scope.sourceKinds, ["blog_post"]);
    assert.equal(checked.checkedRecords, 1);
    assert.equal(checked.classification.missing, 1);
    assert.equal(checked.eligibleRecoveryRecords, 1);
    assert.equal("totals" in checked, false);
    const attempts = await listContentTranslationWarmAttempts({
      sourceKind: "blog_post",
      sourceRecordId: "published-blog",
    });
    assert.equal(attempts.length, 0);
    const draft = await checkAdminContentTranslations({
      actorUserId: ACTOR,
      locale: "uk",
      sourceKind: "blog_post",
      deps: publishedBlogList(),
    });
    assert.equal(
      draft.classification.missing,
      1,
      "the draft stays out of the published discovery list",
    );
    const initiative = await checkAdminContentTranslations({
      actorUserId: ACTOR,
      locale: "uk",
      sourceKind: "initiative",
      deps: { listInitiatives: () => [] },
    });
    assert.equal(initiative.checkedRecords, 0);
    const both = await checkAdminContentTranslations({
      actorUserId: ACTOR,
      locale: "all",
      sourceKind: "blog_post",
      deps: publishedBlogList(),
    });
    assert.deepEqual([...both.scope.locales], ["ar", "uk"]);
    assert.equal(both.classification.missing, 2);
  });

  it("queues a missing row through the existing warm and leaves current rows alone", async () => {
    const missing = await updateAdminContentTranslations({
      actorUserId: ACTOR,
      locale: "uk",
      sourceKind: "blog_post",
      deps: publishedBlogList(),
    });
    assert.equal(provider.getLastRequestForTests(), null);
    assert.equal(missing.completed, 0);
    assert.ok(missing.queued >= 1);
    const attempts = await listContentTranslationWarmAttempts({
      sourceKind: "blog_post",
      sourceRecordId: "published-blog",
    });
    assert.equal(attempts[0]?.status, "pending");
    assert.equal(attempts[0]?.reason, "operator_backfill");
    resetContentTranslationWarmMemoryForTests();

    const source = await loadTranslatableSource({
      sourceKind: "blog_post",
      sourceRecordId: "published-blog",
    });
    assert.ok(source);
    await upsertContentTranslation({
      translationId: "current-uk",
      sourceKind: "blog_post",
      sourceRecordId: "published-blog",
      sourceVersion: source.sourceVersion,
      sourceLanguage: "en",
      targetLanguage: "uk",
      translatedContent: {
        title: "Відновлення річки",
        excerpt: "Публічний уривок",
        content: "Річці потрібне відновлення.",
      },
      translationProvider: "gemini",
      translationKind: "machine",
      createdAt: "2026-06-02T00:00:00.000Z",
      updatedAt: "2026-06-02T00:00:00.000Z",
      stale: false,
      freshness: "current",
    });
    const current = await checkAdminContentTranslations({
      actorUserId: ACTOR,
      locale: "uk",
      sourceKind: "blog_post",
      deps: publishedBlogList(),
    });
    assert.equal(current.classification.current, 1);
    assert.equal(current.eligibleRecoveryRecords, 0);
    const skipped = await updateAdminContentTranslations({
      actorUserId: ACTOR,
      locale: "uk",
      sourceKind: "blog_post",
      deps: publishedBlogList(),
    });
    assert.equal(skipped.queued, 0);
    assert.equal(skipped.completed, 0);
    assert.equal(provider.getLastRequestForTests(), null);
  });

  it("queues a stale row and preserves an approved translation", async () => {
    const source = await loadTranslatableSource({
      sourceKind: "blog_post",
      sourceRecordId: "published-blog",
    });
    assert.ok(source);
    await upsertContentTranslation({
      translationId: "stale-uk",
      sourceKind: "blog_post",
      sourceRecordId: "published-blog",
      sourceVersion: "previous-blog-version",
      sourceLanguage: "en",
      targetLanguage: "uk",
      translatedContent: {
        title: "Старий переклад",
        excerpt: "Старий уривок",
        content: "Старий текст.",
      },
      translationProvider: "gemini",
      translationKind: "machine",
      createdAt: "2026-05-01T00:00:00.000Z",
      updatedAt: "2026-05-01T00:00:00.000Z",
      stale: false,
      freshness: "current",
    });
    const stale = await checkAdminContentTranslations({
      actorUserId: ACTOR,
      locale: "uk",
      sourceKind: "blog_post",
      deps: publishedBlogList(),
    });
    assert.equal(stale.classification.stale, 1);
    assert.equal(stale.eligibleRecoveryRecords, 1);
    const queued = await updateAdminContentTranslations({
      actorUserId: ACTOR,
      locale: "uk",
      sourceKind: "blog_post",
      deps: publishedBlogList(),
    });
    assert.ok(queued.queued >= 1);
    assert.equal(queued.completed, 0);
    assert.equal(provider.getLastRequestForTests(), null);
    resetContentTranslationMemoryStoreForTests();
    resetContentTranslationWarmMemoryForTests();

    await upsertContentTranslation({
      translationId: "human-uk",
      sourceKind: "blog_post",
      sourceRecordId: "published-blog",
      sourceVersion: source.sourceVersion,
      sourceLanguage: "en",
      targetLanguage: "uk",
      translatedContent: {
        title: "Затверджений переклад",
        excerpt: "Затверджений уривок",
        content: "Затверджений текст.",
      },
      translationProvider: "human",
      translationKind: "human",
      createdAt: "2026-06-02T00:00:00.000Z",
      updatedAt: "2026-06-02T00:00:00.000Z",
      stale: false,
      freshness: "current",
    });
    const approved = await updateAdminContentTranslations({
      actorUserId: ACTOR,
      locale: "uk",
      sourceKind: "blog_post",
      deps: publishedBlogList(),
    });
    assert.equal(approved.eligibleRecoveryRecords, 0);
    assert.equal(approved.queued, 0);
    const stored = snapshotContentTranslationMemory().find(
      (row) => row.translationId === "human-uk",
    );
    assert.equal(
      (stored?.translatedContent as { title?: string }).title,
      "Затверджений переклад",
    );

    resetContentTranslationMemoryStoreForTests();
    await upsertContentTranslation({
      translationId: "invalid-uk",
      sourceKind: "blog_post",
      sourceRecordId: "published-blog",
      sourceVersion: source.sourceVersion,
      sourceLanguage: "en",
      targetLanguage: "uk",
      translatedContent: {
        title: "T",
        excerpt: "T",
        content: "T",
      },
      translationProvider: "deterministic",
      translationKind: "machine",
      createdAt: "2026-06-02T00:00:00.000Z",
      updatedAt: "2026-06-02T00:00:00.000Z",
      stale: false,
      freshness: "current",
    });
    const invalid = await updateAdminContentTranslations({
      actorUserId: ACTOR,
      locale: "uk",
      sourceKind: "blog_post",
      deps: publishedBlogList(),
    });
    assert.equal(invalid.classification.invalid, 1);
    assert.ok(invalid.queued >= 1);
    assert.equal(invalid.completed, 0);
    assert.equal(provider.getLastRequestForTests(), null);
    const placeholder = snapshotContentTranslationMemory().find(
      (row) => row.translationId === "invalid-uk",
    );
    assert.equal((placeholder?.translatedContent as { title?: string }).title, "T");
  });

  it("reports a bounded partial check and does not enqueue past the batch", async () => {
    const ids = Array.from({ length: 30 }, (_value, index) =>
      `post-${String(index).padStart(2, "0")}`,
    );
    const deps = {
      listPublishedBlogPostsForSearch: async () => ids.map((postId) => ({ postId })),
    };
    const checked = await checkAdminContentTranslations({
      actorUserId: ACTOR,
      locale: "uk",
      sourceKind: "blog_post",
      deps,
    });
    assert.equal(checked.countsArePartial, true);
    assert.equal(checked.workRemains, true);
    assert.equal(checked.discoveredRecords, 30);
    assert.equal(checked.checkedRecords, ADMIN_CONTENT_TRANSLATION_RECOVERY_BATCH);
    assert.equal(checked.eligibleRecoveryRecords, ADMIN_CONTENT_TRANSLATION_RECOVERY_BATCH);
    assert.equal(checked.coverage.countsArePartial, true);
    assert.equal(checked.coverage.checkedSources, ADMIN_CONTENT_TRANSLATION_RECOVERY_BATCH);
    assert.equal(checked.coverage.discoveredSources, 30);
    assert.equal(checked.eligibility.eligibleSources, ADMIN_CONTENT_TRANSLATION_RECOVERY_BATCH);
    assert.equal("totals" in checked, false);
    const updated = await updateAdminContentTranslations({
      actorUserId: ACTOR,
      locale: "uk",
      sourceKind: "blog_post",
      deps,
    });
    assert.equal(updated.completed, 0);
    assert.equal(updated.workRemains, false);
    assert.ok(updated.passes >= 2);
    assert.ok(updated.queued >= 30);
    const first = await listContentTranslationWarmAttempts({
      sourceKind: "blog_post",
      sourceRecordId: "post-00",
    });
    const later = await listContentTranslationWarmAttempts({
      sourceKind: "blog_post",
      sourceRecordId: "post-25",
    });
    assert.ok(first.length >= 1);
    assert.ok(later.length >= 1);
    const again = await updateAdminContentTranslations({
      actorUserId: ACTOR,
      locale: "uk",
      sourceKind: "blog_post",
      deps,
    });
    assert.equal(again.queued, 0);
    assert.equal(again.passes, 0);
  });

  it("refuses an overlapping update and does not start provider work while frozen", async () => {
    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let calls = 0;
    const deps = {
      listPublishedBlogPostsForSearch: async () => {
        calls += 1;
        if (calls === 1) {
          await gate;
        }
        return [{ postId: "published-blog" }];
      },
    };
    const first = updateAdminContentTranslations({
      actorUserId: ACTOR,
      locale: "uk",
      sourceKind: "blog_post",
      deps,
    });
    for (let attempt = 0; attempt < 50 && calls < 1; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    await assert.rejects(
      () =>
        updateAdminContentTranslations({
          actorUserId: ACTOR,
          locale: "uk",
          sourceKind: "blog_post",
          deps,
        }),
      AdminContentTranslationRecoveryBusyError,
    );
    const otherKind = await updateAdminContentTranslations({
      actorUserId: ACTOR,
      locale: "uk",
      sourceKind: "initiative",
      deps: { listInitiatives: () => [] },
    });
    assert.equal(otherKind.queued, 0);
    release();
    await first;

    process.env.CONTENT_TRANSLATION_FROZEN = "true";
    provider.clearLastRequestForTests();
    resetContentTranslationWarmMemoryForTests();
    const frozen = await updateAdminContentTranslations({
      actorUserId: ACTOR,
      locale: "uk",
      sourceKind: "blog_post",
      deps: publishedBlogList(),
    });
    assert.equal(frozen.frozen, true);
    assert.equal(frozen.queued, 0);
    assert.equal(frozen.completed, 0);
    assert.equal(provider.getLastRequestForTests(), null);
    const attempts = await listContentTranslationWarmAttempts({
      sourceKind: "blog_post",
      sourceRecordId: "published-blog",
    });
    assert.equal(attempts.length, 0);
  });

  it("keeps recovery off the automatic paths and leaves the operator CLI restriction in place", async () => {
    const options = await getAdminContentTranslationRecoveryOptions({ actorUserId: ACTOR });
    assert.equal(options.frozen, false);
    for (const kind of [
      "blog_post",
      "initiative",
      "official_response",
      "public_impact",
      "civic_archive",
    ]) {
      assert.ok(options.availableSourceKinds.includes(kind));
    }
    assert.equal(options.availableLocales.includes("en"), false);
    const boot = await resumeLocalizationReconciliationOnBoot();
    assert.equal(boot.scheduled, 0);

    const read = (path: string) => readFileSync(resolve(apiRoot, path), "utf8");
    const recovery = read("src/modules/language/admin-content-translation-recovery.ts");
    assert.equal(recovery.includes("reconcile-public-localization"), false);
    assert.match(recovery, /runPublicLocalizationReconciliation/);
    assert.match(recovery, /runPublicLocalizationResidualRetry/);
    const changed = read("src/modules/language/public-presentation-changed.ts");
    assert.equal(changed.includes("admin-content-translation-recovery"), false);
    assert.equal(changed.includes("scheduleLocalizationReconciliationForAutomaticLocales"), false);
    const driver = read("src/modules/language/localization-reconciliation-driver.ts");
    assert.equal(driver.includes("admin-content-translation-recovery"), false);
    const bootSource = read("src/index.ts");
    assert.equal(bootSource.includes("admin-content-translation-recovery"), false);
    const routes = read("src/modules/language/language-registry/admin-languages.routes.ts");
    assert.match(routes, /activate-localization/);
    assert.match(routes, /content-translations\/check/);
    const heavy = read("src/scripts/reconcile-public-localization-heavy.ts");
    assert.match(heavy, /ALLOW_STAGING_PUBLIC_LOCALIZATION_RECONCILIATION/);
    assert.match(heavy, /production/);

    const source = await loadTranslatableSource({
      sourceKind: "blog_post",
      sourceRecordId: "published-blog",
    });
    assert.ok(source);
    await upsertContentTranslation({
      translationId: "invalid-pending",
      sourceKind: "blog_post",
      sourceRecordId: "published-blog",
      sourceVersion: source.sourceVersion,
      sourceLanguage: "en",
      targetLanguage: "uk",
      translatedContent: { title: "T", excerpt: "T", content: "T" },
      translationProvider: "deterministic",
      translationKind: "machine",
      createdAt: "2026-06-02T00:00:00.000Z",
      updatedAt: "2026-06-02T00:00:00.000Z",
      stale: false,
      freshness: "current",
    });
    await enqueueContentTranslationWarmRequested({
      sourceKind: "blog_post",
      sourceRecordId: "published-blog",
      reason: "operator_backfill",
      targetLocales: ["uk"],
      requestedAt: "2026-06-03T00:00:00.000Z",
    });
    const pendingInvalid = await checkAdminContentTranslations({
      actorUserId: ACTOR,
      locale: "uk",
      sourceKind: "blog_post",
      deps: publishedBlogList(),
    });
    assert.equal(pendingInvalid.classification.invalid, 1);
    assert.equal(pendingInvalid.classification.pending, 0);
    assert.equal(pendingInvalid.execution.pending, 1);
    assert.equal(pendingInvalid.eligibility.excludedPendingSources, 1);
    assert.equal(pendingInvalid.eligibleRecoveryRecords, 0);
    assert.equal(pendingInvalid.coverage.identityCount, 1);
    assert.ok(pendingInvalid.coverage.invalidityReasonCodes.some((row) => row.code === "deterministic_placeholder"));
    assert.equal(pendingInvalid.execution.attempts[0]?.pendingAgeMs != null, true);
    assert.equal(JSON.stringify(pendingInvalid).includes("lastError"), false);

    resetContentTranslationWarmMemoryForTests();
    const failedEnqueue = await enqueueContentTranslationWarmRequested({
      sourceKind: "blog_post",
      sourceRecordId: "published-blog",
      reason: "operator_backfill",
      targetLocales: ["uk"],
    });
    markContentTranslationWarmMemoryFailedForTests(
      failedEnqueue.eventId ?? "",
      "terminal warm failure",
    );
    const failedInvalid = await checkAdminContentTranslations({
      actorUserId: ACTOR,
      locale: "uk",
      sourceKind: "blog_post",
      deps: publishedBlogList(),
    });
    assert.equal(failedInvalid.classification.invalid, 1);
    assert.equal(failedInvalid.classification.failed, 0);
    assert.equal(failedInvalid.execution.failed, 1);
    assert.equal(failedInvalid.eligibleRecoveryRecords, 1);
    assert.equal(JSON.stringify(failedInvalid).includes("terminal warm failure"), false);
    assert.equal(JSON.stringify(failedInvalid).includes("lastError"), false);

    resetContentTranslationMemoryStoreForTests();
    resetContentTranslationWarmMemoryForTests();
    await enqueueContentTranslationWarmRequested({
      sourceKind: "blog_post",
      sourceRecordId: "published-blog",
      reason: "operator_backfill",
      targetLocales: ["ar"],
    });
    const outside = await checkAdminContentTranslations({
      actorUserId: ACTOR,
      locale: "uk",
      sourceKind: "blog_post",
      deps: publishedBlogList(),
    });
    assert.equal(outside.checkedRecords, 1);
    assert.equal(outside.classification.pending, 1);
    assert.equal(outside.classification.missing, 0);
    assert.equal(outside.coverage.identityCount, 1);
    assert.equal(outside.execution.outsideScope, 1);
    assert.equal(outside.execution.pending, 0);
    assert.equal(outside.eligibility.excludedPendingSources, 1);
    assert.equal(outside.eligibleRecoveryRecords, 0);

    resetContentTranslationWarmMemoryForTests();
    const both = await checkAdminContentTranslations({
      actorUserId: ACTOR,
      locale: "all",
      sourceKind: "blog_post",
      deps: publishedBlogList(),
    });
    assert.equal(both.checkedRecords, 1);
    assert.equal(both.classification.missing, 2);
    assert.equal(both.coverage.identityCount, 2);
    assert.equal(both.execution.noAttempt, 1);
    assert.equal(both.eligibility.eligibleSources, 1);

    const empty = await checkAdminContentTranslations({
      actorUserId: ACTOR,
      locale: "uk",
      sourceKind: "initiative",
      deps: { listInitiatives: () => [] },
    });
    assert.equal(empty.coverage.coveragePercent, null);
    assert.deepEqual(empty.coverage.invalidityReasonCodes, []);
    assert.equal(empty.execution.noAttempt, 0);
    assert.equal(empty.execution.attempts.length, 0);
    const web = readFileSync(
      resolve(apiRoot, "../web/src/features/administration/admin-languages-api.ts"),
      "utf8",
    );
    assert.match(web, /applyAdminAddMissingWebUiFromPackaged/);
    assert.match(web, /applyAdminUpdateSelectedWebUiFromPackaged/);
  });
});
