import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type {
  LocalizationLanguagePlan,
  LocalizationPreparedPublicationPlan,
  LocalizationPreparedPublicationResult,
  LocalizationSynchronizationPlan,
} from "@hu/types";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { publishAdminPreparedLocalization } from "./admin-languages-api";
import { LocalizationCenter, LocalizationCenterReport } from "./components/LocalizationCenter";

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
