import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import type { WebUiMessagePackRecord, WebUiMessageTree } from "@hu/types";

import {
  isLanguageNeutralReviewBatch,
  summarizeLocalizationBulkReview,
} from "../../../src/modules/web-ui-message-packs/localization-bulk-review.js";
import {
  discoverRuntimeTranslationReviews,
  mergeFrozenRuntimeReviews,
  runtimeDiscoveryHistory,
  WEB_UI_REVIEW_GROUP_LIMIT,
} from "../../../src/modules/web-ui-message-packs/runtime-translation-discovery.js";
import {
  observeLocaleTranslationReview,
  summarizeTranslationReviewBatches,
  type LocaleTranslationReviewInput,
} from "../../../src/modules/web-ui-message-packs/plan-translation-review.js";
import {
  freezeRuntimeTranslationReview,
  recordTranslationReviewApproval,
  resetTranslationReviewApprovalsForTests,
} from "../../../src/modules/web-ui-message-packs/translation-review-evidence.js";
import { prepareCatalogSource } from "../../../src/modules/web-ui-message-packs/observe-web-ui-synchronization.js";
import {
  planReviewedWebUiPublication,
  WEB_UI_PUBLICATION_BATCH_LIMIT,
} from "../../../src/modules/web-ui-message-packs/plan-reviewed-web-ui-publication.js";
import { assistantLocalizationSourceFingerprint } from "../../../src/modules/web-ui-message-packs/assistant-localization-scope.js";
import { fingerprintWebUiEnglishLeaf as hash } from "../../../src/modules/web-ui-message-packs/web-ui-draft-builder.js";
import { prepareTranslationReviewCandidate } from "../../../src/modules/web-ui-message-packs/discover-translation-candidates.js";
import type { WebUiDiscoveryBaselineVersion } from "../../../src/modules/web-ui-message-packs/web-ui-discovery-baseline.js";

const date = "2026-01-01T00:00:00Z";
const locales = ["uk", "ar", "he", "fr", "de", "es", "pt", "ka", "zh-Hant"] as const;
const noApprovals = { batches: [], approvals: new Map() };

function nest(values: Record<string, string>): WebUiMessageTree {
  const tree: Record<string, unknown> = {};
  for (const [path, value] of Object.entries(values)) {
    const parts = path.split(".");
    let node = tree;
    for (const part of parts.slice(0, -1)) {
      node = (node[part] ??= {}) as Record<string, unknown>;
    }
    node[parts.at(-1)!] = value;
  }
  return tree as WebUiMessageTree;
}

function snapshot(english: Record<string, string>, packaged: Record<string, string>, locale: string): WebUiDiscoveryBaselineVersion {
  return {
    catalogIdentity: "auto10",
    englishByPath: english,
    targetFingerprintsByLocale: {
      [locale]: Object.fromEntries(Object.entries(packaged).map(([path, value]) => [path, hash(value)])),
    },
  };
}

function history(locale: string, english: Record<string, string>, packaged: Record<string, string>) {
  const current = snapshot(english, packaged, locale);
  return runtimeDiscoveryHistory({
    status: "ready",
    catalogIdentity: current.catalogIdentity,
    currentVersion: current,
    initialAnchor: current,
    previousVersions: [current],
  });
}

function localeInput(
  locale: string,
  english: Record<string, string>,
  packaged: Record<string, string>,
  published: Record<string, string> = {},
  revision = 1,
  stamps: Record<string, string> = {},
): LocaleTranslationReviewInput & { published: WebUiMessagePackRecord; languageId: string } {
  const englishTree = nest(english);
  return {
    languageId: `${locale}-fixture`,
    locale,
    catalogs: {
      source: prepareCatalogSource(englishTree, "api_packaged_english"),
      parity: null,
      englishPackage: { status: "available", messages: englishTree },
    },
    packaged: nest(packaged),
    activation: null,
    published: {
      packId: `${locale}-pack`,
      locale,
      revision,
      status: "published",
      messages: nest(published),
      sourceFingerprintsByPath: stamps,
      createdAt: date,
      updatedAt: date,
      updatedByParticipantId: null,
      sourceNote: null,
    },
  };
}

function largeCatalog() {
  const english: Record<string, string> = {
    "common.save": "Save",
    "workspace.messages": "Messages",
    "editorPanel.email": "Email",
    "workspace.administration.title": "Administration",
  };
  const packagedByLocale: Record<string, Record<string, string>> = {};
  for (const locale of locales) {
    const packaged: Record<string, string> = {
      "common.save": `${locale}-Save`,
      "workspace.messages": `${locale}-Messages`,
      "editorPanel.email": "Email",
      "workspace.administration.title": "Admin",
    };
    for (let index = 0; index < 256; index += 1) {
      const path = `editorPanel.k${String(index).padStart(3, "0")}`;
      english[path] = `Editor ${index}`;
      packaged[path] = `${locale}-Editor ${index}`;
    }
    packagedByLocale[locale] = packaged;
  }
  return { english, packagedByLocale };
}

afterEach(() => resetTranslationReviewApprovalsForTests());

test("identical packaged wording stays out of ordinary candidate preparation unless language-neutral review is allowed", () => {
  const denied = prepareTranslationReviewCandidate({
    locale: "uk",
    path: "editorPanel.email",
    source: "Email",
    published: {},
    target: "Email",
  });
  assert.equal(denied.candidate, null);
  const allowed = prepareTranslationReviewCandidate({
    locale: "uk",
    path: "editorPanel.email",
    source: "Email",
    published: {},
    target: "Email",
    allowLanguageNeutral: true,
  });
  assert.equal(allowed.candidate?.languageNeutral, true);
  assert.equal(allowed.candidate?.operation, "insert");
});

test("discovers more than 2300 missing keys across nine languages and keeps review groups bounded", () => {
  const { english, packagedByLocale } = largeCatalog();
  let missing = 0;
  let packaged = 0;
  let languageNeutral = 0;
  const batches = [];
  for (const locale of locales) {
    const current = localeInput(locale, english, packagedByLocale[locale]!);
    const discovered = discoverRuntimeTranslationReviews(current, history(locale, english, packagedByLocale[locale]!), []);
    missing += discovered.counts.packaged + discovered.counts.languageNeutral + discovered.counts.needsPreparation;
    packaged += discovered.counts.packaged;
    languageNeutral += discovered.counts.languageNeutral;
    assert.equal(discovered.counts.needsPreparation, 0);
    assert.ok(discovered.batches.every((batch) => batch.entries.length <= WEB_UI_REVIEW_GROUP_LIMIT));
    assert.ok(discovered.batches.some((batch) => batch.entries.length === WEB_UI_REVIEW_GROUP_LIMIT));
    assert.equal(
      discovered.batches.flatMap((batch) => batch.entries).some((entry) => entry.path.startsWith("workspace.administration")),
      false,
    );
    batches.push(...discovered.batches);
  }
  assert.ok(missing > 2300, `discovered ${missing}`);
  assert.equal(languageNeutral, locales.length);
  assert.ok(packaged > 2280);
  const presented = summarizeTranslationReviewBatches(
    { batches, approvals: new Map() },
    locales.flatMap((locale) => {
      const current = localeInput(locale, english, packagedByLocale[locale]!);
      const discovered = discoverRuntimeTranslationReviews(current, history(locale, english, packagedByLocale[locale]!), []);
      return observeLocaleTranslationReview({ batches: discovered.batches, approvals: new Map() }, current);
    }),
  );
  const bulk = summarizeLocalizationBulkReview({ batches: presented });
  assert.equal(bulk.translationProviderCalls, 0);
  assert.ok(bulk.reviewToken);
  assert.equal(bulk.languageNeutralConfirmationRequired, true);
  assert.equal(bulk.totals.languageNeutral, locales.length);
  assert.ok(bulk.totals.eligibleInsert > 2300);
});

test("one bulk approval covers only the exact reviewed set and language-neutral confirmation stays explicit", async () => {
  const english = {
    "common.save": "Save",
    "editorPanel.email": "Email",
    "editorPanel.title": "Editor Panel",
  };
  const packaged = {
    "common.save": "Зберегти",
    "editorPanel.email": "Email",
    "editorPanel.title": "Панель редактора",
  };
  const current = localeInput("uk", english, packaged);
  const discovered = discoverRuntimeTranslationReviews(current, history("uk", english, packaged), []);
  const unsigned = { batches: discovered.batches, approvals: new Map() };
  const presented = summarizeTranslationReviewBatches(unsigned, observeLocaleTranslationReview(unsigned, current));
  const bulk = summarizeLocalizationBulkReview({ batches: presented });
  assert.equal(bulk.languageNeutralConfirmationRequired, true);
  const ordinary = presented.filter((batch) => !isLanguageNeutralReviewBatch(batch) && batch.state === "review");
  const neutral = presented.filter((batch) => isLanguageNeutralReviewBatch(batch));
  assert.equal(ordinary.length, 1);
  assert.equal(neutral.length, 1);
  for (const batch of ordinary) {
    const frozen = freezeRuntimeTranslationReview(batch);
    await recordTranslationReviewApproval({
      evidenceDigest: frozen!.evidenceDigest,
      approvedAt: date,
      approvedByParticipantId: "reviewer",
    }, frozen);
  }
  const partial = await mergeFrozenRuntimeReviews(noApprovals, current, []);
  const partialObserved = observeLocaleTranslationReview(partial, current);
  assert.equal(planReviewedWebUiPublication(current, partial, partialObserved)?.plan.eligibleCount, 2);
  const remainingNeutral = discoverRuntimeTranslationReviews(
    current,
    history("uk", english, packaged),
    partialObserved,
  );
  assert.equal(remainingNeutral.counts.languageNeutral, 1);
  assert.ok(remainingNeutral.batches.some((batch) => batch.entries.every((entry) => entry.languageNeutral)));

  const frozenNeutral = freezeRuntimeTranslationReview(neutral[0]!);
  await recordTranslationReviewApproval({
    evidenceDigest: frozenNeutral!.evidenceDigest,
    approvedAt: date,
    approvedByParticipantId: "reviewer",
  }, frozenNeutral);
  const approved = await mergeFrozenRuntimeReviews(noApprovals, current, []);
  const observed = observeLocaleTranslationReview(approved, current);
  assert.equal(planReviewedWebUiPublication(current, approved, observed)?.plan.eligibleCount, 3);

  const changed = {
    ...current,
    packaged: nest({ ...packaged, "editorPanel.title": "Інша панель" }),
  };
  const stale = observeLocaleTranslationReview(approved, changed);
  assert.equal(stale.find(({ entry }) => entry.path === "editorPanel.title")?.entry.state, "blocked");
  const stalePlan = planReviewedWebUiPublication(changed, approved, stale);
  assert.equal(stalePlan?.operations.some((operation) => operation.path === "editorPanel.title"), false);
});

test("synchronization publishes the approved set in bounded batches and continues after revision changes", async () => {
  const english: Record<string, string> = {};
  const packaged: Record<string, string> = {};
  for (let index = 0; index < 90; index += 1) {
    english[`editorPanel.k${index}`] = `Editor ${index}`;
    packaged[`editorPanel.k${index}`] = `Панель ${index}`;
  }
  let current = localeInput("uk", english, packaged);
  const discovered = discoverRuntimeTranslationReviews(current, history("uk", english, packaged), []);
  assert.equal(discovered.batches.length, 3);
  const presented = summarizeTranslationReviewBatches(
    { batches: discovered.batches, approvals: new Map() },
    observeLocaleTranslationReview({ batches: discovered.batches, approvals: new Map() }, current),
  );
  for (const batch of presented) {
    const frozen = freezeRuntimeTranslationReview(batch);
    await recordTranslationReviewApproval({
      evidenceDigest: frozen!.evidenceDigest,
      approvedAt: date,
      approvedByParticipantId: "reviewer",
    }, frozen);
  }

  const published: Record<string, string> = {};
  const stamps: Record<string, string> = {};
  let revision = 1;
  let remaining = 90;
  const tokens = new Set<string>();
  while (remaining > 0) {
    current = localeInput("uk", english, packaged, published, revision, stamps);
    current.published.updatedAt = `2026-01-01T00:00:0${revision}Z`;
    const context = await mergeFrozenRuntimeReviews(noApprovals, current, []);
    const observed = observeLocaleTranslationReview(context, current);
    const plan = planReviewedWebUiPublication(current, context, observed);
    assert.ok(plan?.plan.planToken);
    assert.ok((plan?.operations.length ?? 0) <= WEB_UI_PUBLICATION_BATCH_LIMIT);
    assert.equal(plan?.plan.remainingApprovedCount, Math.max(0, remaining - (plan?.operations.length ?? 0)));
    tokens.add(plan!.plan.planToken!);
    for (const operation of plan!.operations) {
      published[operation.path] = operation.value;
      stamps[operation.path] = assistantLocalizationSourceFingerprint(operation.path, english[operation.path]!);
    }
    remaining -= plan!.operations.length;
    revision += 1;
  }
  assert.equal(Object.keys(published).length, 90);
  assert.equal(tokens.size, 3);

  const replay = localeInput("uk", english, packaged, published, revision, stamps);
  const replayContext = await mergeFrozenRuntimeReviews(noApprovals, replay, []);
  const replayObserved = observeLocaleTranslationReview(replayContext, replay);
  assert.equal(planReviewedWebUiPublication(replay, replayContext, replayObserved)?.plan.planToken, null);
});

test("unapproved or subsequently changed keys are not published and protected wording stays unchanged", async () => {
  const english = {
    "common.save": "Save",
    "editorPanel.title": "Editor Panel",
    "legalPublic.privacy": "Privacy",
  };
  const packaged = {
    "common.save": "حفظ",
    "editorPanel.title": "لوحة المحرر",
    "legalPublic.privacy": "الخصوصية",
  };
  const current = localeInput("ar", english, packaged, { "common.save": "حفظ يدوي" });
  const discovered = discoverRuntimeTranslationReviews(current, history("ar", english, packaged), []);
  assert.equal(discovered.batches.flatMap((batch) => batch.entries).some((entry) => entry.path === "common.save"), false);
  const unsigned = observeLocaleTranslationReview({ batches: discovered.batches, approvals: new Map() }, current);
  assert.equal(planReviewedWebUiPublication(current, { batches: discovered.batches, approvals: new Map() }, unsigned)?.plan.eligibleCount, 0);

  const presented = summarizeTranslationReviewBatches(
    { batches: discovered.batches, approvals: new Map() },
    unsigned,
  );
  for (const batch of presented) {
    const frozen = freezeRuntimeTranslationReview(batch);
    await recordTranslationReviewApproval({
      evidenceDigest: frozen!.evidenceDigest,
      approvedAt: date,
      approvedByParticipantId: "reviewer",
    }, frozen);
  }
  const approved = await mergeFrozenRuntimeReviews(noApprovals, current, []);
  const observed = observeLocaleTranslationReview(approved, current);
  const plan = planReviewedWebUiPublication(current, approved, observed);
  assert.ok(plan?.operations.every((operation) => operation.path !== "common.save"));
  assert.equal(plan?.operations.some((operation) => operation.path === "legalPublic.privacy"), false);
});
