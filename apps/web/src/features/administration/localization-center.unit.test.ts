import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type {
  LocalizationGeminiPreparation,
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
  prepareAdminLocalizationWithGemini,
  publishAdminPreparedLocalization,
} from "./admin-languages-api";
import {
  LocalizationCenter,
  LocalizationCenterReport,
  LocalizationRunReport,
  LocalizationRuntimeDiscovery,
} from "./components/LocalizationCenter";
import { LocalizationGeminiPreparationPanel } from "./components/LocalizationGeminiPreparationPanel";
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

function renderGeminiPreparation(preparation?: LocalizationGeminiPreparation) {
  return renderToStaticMarkup(
    createElement(LocalizationGeminiPreparationPanel, {
      preparation,
      busy: false,
      preparing: false,
      onPrepare: () => assert.fail("Rendering must not send a provider request."),
    }),
  );
}

describe("Localization Center local rendering", () => {
  it("omits preparation on older plans and never offers a provider call without a server offer", () => {
    assert.equal(renderGeminiPreparation(), "");
    for (const [status, message] of [
      ["unavailable", /Gemini preparation is unavailable/],
      ["idle", /No Gemini preparation is running/],
      ["running", /Gemini preparation is running/],
      ["complete", /Gemini preparation completed/],
      ["failed", /Gemini preparation failed/],
      ["uncertain", /The outcome of Gemini preparation is uncertain/],
    ] as const) {
      const html = renderGeminiPreparation({ status });
      assert.match(html, message);
      assert.doesNotMatch(html, /<button|type="checkbox"/);
    }
  });

  it("shows consolidated offer terms and requires consent before preparing unsigned drafts", () => {
    const html = renderGeminiPreparation({
      status: "idle",
      offer: {
        token: "opaque-preparation-token",
        languages: [{ locale: "ar", count: 2 }, { locale: "fr", count: 1 }],
        model: "test-gemini",
        inputTokenLimit: 80,
        outputTokenLimit: 60,
        thinkingTokenLimit: 0,
        maxAttempts: 3,
        maxCountRequests: 3,
        maxCostMicros: 125_001,
        estimatedCostMicros: 0,
        priceBasis: "test price basis",
        expiresAt: plan.checkedAt,
      },
    });
    assert.match(html, /These UI strings are missing translations and have no usable packaged or prepared wording/);
    assert.match(html, /3 UI strings across 2 locale batches/);
    assert.match(html, /<bdi>ar<\/bdi>: 2 strings/);
    assert.match(html, /<bdi>fr<\/bdi>: 1 string/);
    assert.match(html, /Model: <bdi>test-gemini<\/bdi>. Maximum generation attempts: 3. Up to 3 unbilled token counts before generation/);
    assert.match(html, /Spending limit: \$0\.125001 USD. Estimated cost: \$0\.00 USD/);
    assert.match(html, /<details[^>]*><summary>Token limits and pricing<\/summary><p>Per attempt: 80 input tokens · 60 combined output and thinking tokens/);
    assert.match(html, /Pricing basis: <bdi>test price basis<\/bdi>/);
    assert.match(html, /<time dateTime="2026-03-01T10:30:00Z">/i);
    assert.match(html, /I consent to send the English source UI text for all listed locale batches to Gemini for token counting and generation/);
    assert.match(html, /Preparation does not approve or publish anything/);
    assert.equal(html.match(/type="checkbox"/g)?.length, 1);
    assert.match(html, /<button[^>]*hu-button--secondary[^>]*disabled=""[^>]*>Prepare with Gemini/);
    assert.doesNotMatch(html, /opaque-preparation-token/);
  });

  it("distinguishes reserved budget, unknown billing, and explicit zero reported cost", () => {
    const result = {
      completed: 1,
      attempts: 2,
      countRequestsReserved: 3,
      reservedMicros: 120_000,
      reportedUsage: null,
      actualCostMicros: null,
    };
    const uncertain = renderGeminiPreparation({ status: "uncertain", result });
    assert.match(uncertain, /UI strings prepared: 1. Generation attempts reserved: 2. Token counts reserved: 3/);
    assert.match(uncertain, /<details[^>]*><summary>Preparation accounting<\/summary><p>Budget reserved: \$0\.12 USD/);
    assert.match(uncertain, /Actual cost: unknown. Provider-reported token usage: unknown/);
    const complete = renderGeminiPreparation({
      status: "complete",
      result: {
        ...result,
        actualCostMicros: 0,
        reportedUsage: { inputTokens: 3, outputTokens: 2, thinkingTokens: 0 },
      },
    });
    assert.match(complete, /Actual cost: \$0\.00 USD. Provider-reported token usage: 3 input · 2 output · 0 thinking/);
    assert.match(renderGeminiPreparation({
      status: "complete",
      result: { ...result, costMode: "estimated-allowance", reportedUsage: { inputTokens: 3, outputTokens: 2, thinkingTokens: null } },
    }), /Estimated allowance reserved: \$0\.12 USD. Actual cost: unknown. Provider-reported token usage: 3 input · 2 output · unknown thinking/);
  });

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

  it("shows catalog gaps, ownership, activation, and CT/PLP as separate signals", () => {
    const available: LocalizationLanguagePlan = {
      ...language,
      catalog: {
        ...language.catalog,
        preparedPublication: prepared,
        writeAvailability: { mode: "guarded", state: "available" },
      },
      activation: { ...language.activation, status: "waiting_for_data" },
    };
    const owned: LocalizationLanguagePlan = {
      ...available,
      languageId: "lang-fr",
      locale: "fr",
      englishName: "French",
      catalog: {
        ...available.catalog,
        counts: { ...available.catalog.counts!, missing: 0, invalid: 0 },
        writeAvailability: { mode: "guarded", state: "activation_owned" },
      },
      activation: { ...available.activation, status: "completed" },
    };
    const html = renderToStaticMarkup(createElement(LocalizationCenterReport, {
      plan: { ...plan, languages: [available, owned] },
      onCheckContent: () => {},
      onPublishPrepared: () => {},
    }));
    assert.match(html, /UI catalog: coverage gaps · Catalog writes: .*available.*Activation: .*waiting for data/);
    assert.match(html, /UI catalog: source review needed · Catalog writes: .*owned by activation.*Activation: .*completed/);
    assert.match(html, /Content Translation \/ Published Localized Presentation/);
    assert.match(html, /<details[^>]*><summary>Language details and diagnostics/);
    assert.match(html, /<button[^>]*>Publish prepared translations for Arabic/);
    assert.doesNotMatch(html, /<button[^>]*>Publish prepared translations for French/);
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

it("posts separate estimated consent only when given and leaves the outcome to the plan refresh", async (t) => {
  const signal = new AbortController().signal;
  const bodies: unknown[] = [];
  const fetch = t.mock.method(globalThis, "fetch", async (input: string, init?: RequestInit) => {
    assert.equal(
      new URL(input).pathname,
      "/api/v1/admin/languages/localization-synchronization-plan/prepare-with-gemini",
    );
    assert.equal(init?.method, "POST");
    assert.equal(new Headers(init?.headers).get("Content-Type"), "application/json");
    assert.equal(init?.signal, signal);
    bodies.push(JSON.parse(String(init?.body)));
    return Response.json({ success: true, data: { state: "complete" } });
  });
  assert.equal(await prepareAdminLocalizationWithGemini("opaque-preparation-token", signal), undefined);
  assert.equal(await prepareAdminLocalizationWithGemini("opaque-estimated-token", signal, true), undefined);
  assert.equal(fetch.mock.callCount(), 2);
  assert.deepEqual(bodies, [
    { token: "opaque-preparation-token" },
    { token: "opaque-estimated-token", acceptEstimatedAllowance: true },
  ]);
});
