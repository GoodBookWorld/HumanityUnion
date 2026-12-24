import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type {
  LocalizationLanguagePlan,
  LocalizationPreparedPublicationPlan,
  LocalizationPreparedPublicationResult,
  LocalizationSynchronizationPlan,
  LocalizationTranslationReviewBatch,
} from "@hu/types";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import {
  approveAdminLocalizationReviewBatch,
  publishAdminPreparedLocalization,
} from "./admin-languages-api";
import {
  LocalizationCenter,
  LocalizationCenterReport,
  LocalizationRunReport,
  LocalizationRuntimeDiscovery,
} from "./components/LocalizationCenter";
import { LocalizationTranslationReview } from "./components/LocalizationTranslationReview";

const language: LocalizationLanguagePlan = {
  languageId: "lang-ar",
  locale: "ar",
  englishName: "Arabic",
  health: "attention",
  catalog: {
    publication: "published",
    packaged: "available",
    publishedRevision: 7,
    publishedUpdatedAt: "2026-03-01T10:00:00Z",
    counts: {
      required: 10,
      current: 4,
      missing: 2,
      stale: 1,
      unverified: 3,
      invalid: 0,
      packagedCandidates: 1,
      readyToPublish: null,
    },
  },
  activation: {
    status: "waiting_for_data",
    updatedAt: null,
    lastRecordedContentWork: { ct: { pending: 2, failed: 1 }, plp: { pending: 1, failed: 0 } },
  },
  searchEnabled: true,
  content: { status: "not_checked", coverage: [] },
  issues: [
    {
      type: "prepared_unpublished",
      locale: "ar",
      resource: "ui_catalog",
      reason: "Prepared workspace translation is not published.",
      operation: "publish_selected_keys",
      nextAction: "Use Preview selected translations.",
      keyCount: 1,
      sampleKeys: ["workspace.messages"],
      sourceRevision: "source-a",
      publishedRevision: 7,
      futureAutomationEligible: false,
      translationGeneration: "unknown",
      requiresAdministrator: true,
      requiresDeployment: false,
    },
  ],
};

const plan: LocalizationSynchronizationPlan = {
  checkedAt: "2026-03-01T10:30:00Z",
  health: "attention",
  source: { basis: "api_packaged_english", revision: "source-a", scope: "public_and_participant" },
  parity: { checkout: "unavailable", deployment: "unverified" },
  languages: [language],
};

const prepared: LocalizationPreparedPublicationPlan = {
  evidenceRevision: "evidence-7",
  eligibleCount: 1,
  reviewCount: 2,
  alreadyPublishedCount: 1,
  totalKeyCount: 4,
  blockers: [],
  planToken: "opaque-token",
  translationProviderCalls: 0,
};

describe("Localization Center local rendering", () => {
  it("summarizes automatic discoveries and keeps per-language counts and identity collapsed", () => {
    const html = renderToStaticMarkup(
      createElement(LocalizationRuntimeDiscovery, {
        languages: [language],
        hasDiscoveredReviews: true,
        report: {
          baseline: "ready",
          catalogIdentity: "catalog-identity",
          languages: [
            {
              locale: "ar",
              counts: {
                ready: 1,
                confirm: 2,
                replace: 3,
                packaged: 4,
                needsPreparation: 5,
                blocked: 6,
                historical: 7,
              },
            },
            {
              locale: "fr",
              counts: {
                ready: 2,
                confirm: 0,
                replace: 0,
                packaged: 0,
                needsPreparation: 0,
                blocked: 0,
                historical: 0,
              },
            },
          ],
        },
      }),
    );
    assert.match(html, /The discovery baseline is ready/);
    assert.match(
      html,
      /3 ready to synchronize · 2 to review for confirmation · 3 to review for replacement · 4 packaged candidates · 5 need preparation · 6 blocked · 7 historical \(unchanged\)/,
    );
    assert.match(html, /<details><summary>Discovery counts by language<\/summary>/);
    assert.match(html, /Arabic:<\/strong> 1 ready to synchronize/);
    assert.match(html, /<bdi>fr<\/bdi>:<\/strong> 2 ready to synchronize/);
    assert.match(
      html,
      /<details><summary>Technical evidence<\/summary>.*<code>catalog-identity<\/code>.*<\/details>/,
    );
    assert.match(
      html,
      /Discovery does not change translations or call a translation provider\. Approving an automatically discovered group below saves the reviewed entries for synchronization/,
    );
    assert.doesNotMatch(html, /<button|<details[^>]*\bopen(?:=|\s|>)/);
  });

  it("distinguishes an empty ready report from unavailable discovery and omits the panel for older reports", () => {
    const renderDiscovery = (report?: LocalizationSynchronizationPlan["runtimeDiscovery"]) =>
      renderToStaticMarkup(
        createElement(LocalizationRuntimeDiscovery, {
          report,
          languages: [],
          hasDiscoveredReviews: false,
        }),
      );
    assert.equal(renderDiscovery(), "");
    assert.match(
      renderDiscovery({ baseline: "ready", catalogIdentity: null, languages: [] }),
      /No automatic discoveries to report/,
    );
    for (const [baseline, label] of [
      ["unregistered", /isn’t registered yet\. The API registers it automatically at startup/],
      ["unavailable", /The discovery baseline is unavailable/],
      ["mismatch", /The running catalog does not match the registered discovery baseline/],
    ] as const) {
      const html = renderDiscovery({ baseline, catalogIdentity: null, languages: [] });
      assert.match(html, label);
      assert.doesNotMatch(html, /No automatic discoveries|ready to synchronize|Technical evidence|<button/);
    }
  });

  it("without a prepared plan, keeps diagnostics and the existing next action", () => {
    const loading = renderToStaticMarkup(createElement(LocalizationCenter));
    assert.match(loading, /Localization Center/);
    assert.match(loading, /Checking synchronization status/);
    assert.doesNotMatch(loading, /Synchronize all languages/);
    const html = renderToStaticMarkup(
      createElement(LocalizationCenterReport, { plan, onCheckContent: () => {} }),
    );
    assert.match(html, /<bdi>ar<\/bdi>/);
    assert.match(html, /2 missing, 1 stale, 3 unverified · Unverified packaged candidates: 1/);
    assert.match(html, /Verified ready to publish: not available/);
    assert.match(html, /Deployed WEB\/API parity cannot be verified/);
    assert.match(html, /Language details and diagnostics/);
    assert.match(html, /Source revision:.*source-a/);
    assert.match(html, /Revision 7/);
    assert.match(html, /Preview selected translations/);
    assert.match(html, /<bdi><code>workspace\.messages<\/code><\/bdi>/);
    assert.match(html, /Last activation snapshot, not current queue totals/);
    assert.match(html, /Check civic content coverage/);
    assert.doesNotMatch(html, /<button[^>]*>Publish|<button[^>]*>Activate/);
  });

  it("keeps the existing single-locale action under diagnostics and never offers it for blocked rows", () => {
    const pilot = {
      ...language,
      catalog: {
        ...language.catalog,
        counts: { ...language.catalog.counts!, readyToPublish: 1 },
        preparedPublication: prepared,
      },
    };
    const blocked = {
      ...pilot,
      languageId: "lang-fr",
      locale: "fr",
      englishName: "French",
      catalog: {
        ...pilot.catalog,
        preparedPublication: {
          ...prepared,
          planToken: null,
          blockers: ["A published catalog is required."],
        },
      },
    };
    const html = renderToStaticMarkup(
      createElement(LocalizationCenterReport, {
        plan: { ...plan, languages: [pilot, blocked] },
        onCheckContent: () => {},
        onPublishPrepared: () => {},
      }),
    );
    assert.match(html, /2 missing, 1 stale, 3 unverified/);
    assert.match(
      html,
      /Prepared translations \(4 keys\): 1 eligible to publish, 2 need review, 1 already published/,
    );
    assert.match(html, /Verified ready to publish: 1/);
    assert.match(html, /Publication is blocked:.*A published catalog is required/);
    assert.equal(html.match(/<button[^>]*>Publish prepared translations for/g)?.length, 1);
    assert.match(html, /<button[^>]*>Publish prepared translations for Arabic/);
    assert.doesNotMatch(
      html,
      /opaque-token|<button[^>]*>[^<]*(?:Preview|Synchronize all|Generate)/,
    );
  });

  it("shows failed reads as unavailable without zero counts and renders content measurements independently", () => {
    const row: LocalizationLanguagePlan = {
      ...language,
      catalog: { ...language.catalog, publication: "unavailable", counts: null },
      content: {
        status: "partial",
        coverage: [
          {
            owner: "content_translation",
            kind: "initiative",
            counts: { current: 4, pending: 1, failed: 2, missing: 1, stale: 0, invalid: 0 },
          },
          {
            owner: "published_presentation",
            kind: "civic_media_editorial",
            counts: null,
          },
        ],
      },
    };
    const html = renderToStaticMarkup(
      createElement(LocalizationCenterReport, {
        plan: { ...plan, languages: [{ ...language, catalog: row.catalog }] },
        checkedLanguages: { [row.languageId]: { ...row, catalog: language.catalog } },
        onCheckContent: () => {},
      }),
    );
    assert.match(html, /Publication status unavailable/);
    assert.doesNotMatch(html, /2 missing, 1 stale, 3 unverified/);
    assert.match(html, /Partially measured/);
    assert.match(html, /4 current, 1 pending, 2 failed/);
    assert.match(html, /Published Localized Presentation · civic media editorial:.*not measured/);
    assert.doesNotMatch(html, /Last activation snapshot/);
  });

  it("shows collapsed evidence and requires an explicit attestation for the whole eligible group", () => {
    const batch: LocalizationTranslationReviewBatch = {
      id: "ui-review",
      title: "Workspace labels",
      evidenceDigest: "digest",
      state: "review",
      reviewToken: "opaque-review",
      approvedAt: null,
      entries: [
        {
          locale: "ar",
          path: "workspace.messages",
          operation: "confirm",
          source: "Messages",
          expectedTarget: "الرسائل",
          target: "الرسائل",
          sourceFingerprint: "source-id",
          targetFingerprint: "target-id",
          validation: "passed",
          state: "review",
          reason: null,
        },
      ],
    };
    const entry = batch.entries[0]!;
    const html = renderToStaticMarkup(
      createElement(LocalizationTranslationReview, {
        batches: [
          { ...batch, entries: [entry, { ...entry, path: "workspace.inbox", state: "completed" }] },
          {
            ...batch,
            id: "blocked-review",
            title: "Blocked labels",
            state: "blocked",
            reviewToken: null,
            entries: [
              { ...entry, validation: "failed", state: "blocked", reason: "Placeholders differ." },
            ],
          },
        ],
        busy: false,
        onApprove: () => assert.fail("Rendering must not send an approval."),
      }),
    );
    assert.match(html, /only to the listed public and participant UI strings/);
    assert.match(html, /Approval does not publish anything/);
    assert.doesNotMatch(html, /<details[^>]*\bopen(?:=|\s|>)/);
    assert.match(html, /<dd dir="auto" lang="en">Messages<\/dd>/);
    assert.match(html, /<dd dir="auto" lang="ar">الرسائل<\/dd>/);
    assert.match(html, /Previous English text unavailable/);
    assert.match(html, /Confirm existing translation without changing its text/);
    assert.match(html, /Validation failed.*Placeholders differ/);
    assert.match(html, /source-id.*target-id/);
    assert.match(html, /I reviewed every listed translation against its English source/);
    assert.equal(html.match(/Approve entire review group/g)?.length, 1);
    assert.match(html, /<button[^>]*disabled=""[^>]*>Approve entire review group/);
    assert.doesNotMatch(html, /opaque-review|<button[^>]*>Publish/);
  });

  it("explains unavailable review evidence without offering an approval", () => {
    const html = renderToStaticMarkup(
      createElement(LocalizationTranslationReview, {
        unavailable: "Translation review evidence or approvals could not be read.",
        busy: false,
        onApprove: () => assert.fail("Unavailable evidence must not be approved."),
      }),
    );
    assert.match(html, /Translation review evidence or approvals could not be read/);
    assert.doesNotMatch(html, /<button/);
  });

  it("separates planned counts, actual counts, and non-publication outcomes", () => {
    const operationCounts = { inserted: 1, confirmed: 2, replaced: 1 };
    const pilot = {
      ...language,
      catalog: {
        ...language.catalog,
        preparedPublication: { ...prepared, eligibleCount: 4, operationCounts },
      },
    };
    const planHtml = renderToStaticMarkup(
      createElement(LocalizationCenterReport, {
        plan: { ...plan, languages: [pilot] },
        onCheckContent: () => {},
      }),
    );
    assert.match(planHtml, /Planned: 1 to insert · 2 to confirm · 1 to replace/);
    const runHtml = renderToStaticMarkup(
      createElement(LocalizationRunReport, {
        run: {
          phase: "finished",
          refreshed: true,
          needsFollowUp: true,
          rows: [
            {
              languageId: "lang-ar",
              locale: "ar",
              englishName: "Arabic",
              state: "published",
              publication: {
                locale: "ar",
                publishedKeyCount: 4,
                previousRevision: 7,
                publishedRevision: 8,
                publishedAt: plan.checkedAt,
                reviewCount: 0,
                translationProviderCalls: 0,
                operationCounts,
              },
            },
            { languageId: "lang-fr", locale: "fr", englishName: "French", state: "skipped", reasons: [] },
            { languageId: "lang-it", locale: "it", englishName: "Italian", state: "blocked", reasons: [] },
            { languageId: "lang-de", locale: "de", englishName: "German", state: "failed", reasons: [] },
          ],
        },
      }),
    );
    assert.match(runHtml, /1 language published · 4 translation operations/);
    assert.match(runHtml, /4 · Revision 7 → 8 · 1 inserted · 2 confirmed · 1 replaced/);
    assert.match(runHtml, /Languages: 1 skipped · 1 blocked · 1 failed/);
  });
});

it("posts only the token to the selected language and returns the publication result", async (t) => {
  const result: LocalizationPreparedPublicationResult = {
    locale: "ar",
    publishedKeyCount: 1,
    previousRevision: 7,
    publishedRevision: 8,
    publishedAt: "2026-03-01T10:35:00Z",
    reviewCount: 2,
    translationProviderCalls: 0,
  };
  const fetch = t.mock.method(globalThis, "fetch", async (input: string, init?: RequestInit) => {
    assert.equal(
      new URL(input).pathname,
      "/api/v1/admin/languages/localization-synchronization-plan/language%2Far/publish-prepared",
    );
    assert.equal(init?.method, "POST");
    assert.equal(new Headers(init?.headers).get("Content-Type"), "application/json");
    assert.deepEqual(JSON.parse(String(init?.body)), { planToken: "opaque-token" });
    return Response.json({ success: true, data: result });
  });
  assert.deepEqual(await publishAdminPreparedLocalization("language/ar", "opaque-token"), result);
  assert.equal(fetch.mock.callCount(), 1);
});

it("posts only the token to the selected review group and accepts an empty approval response", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async (input: string, init?: RequestInit) => {
    assert.equal(
      new URL(input).pathname,
      "/api/v1/admin/languages/localization-synchronization-plan/translation-review/ui%2Freview/approve",
    );
    assert.equal(init?.method, "POST");
    assert.equal(new Headers(init?.headers).get("Content-Type"), "application/json");
    assert.deepEqual(JSON.parse(String(init?.body)), { reviewToken: "opaque-review" });
    return new Response(null, { status: 204 });
  });
  await approveAdminLocalizationReviewBatch("ui/review", "opaque-review");
  assert.equal(fetch.mock.callCount(), 1);
});
