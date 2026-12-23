import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { LocalizationLanguagePlan, LocalizationSynchronizationPlan } from "@hu/types";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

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

describe("Localization Center local rendering", () => {
  it("only offers diagnostic actions and renders evidence and the existing next action", () => {
    const loading = renderToStaticMarkup(createElement(LocalizationCenter));
    assert.match(loading, /Localization Center/);
    assert.match(loading, /Checking synchronization status/);
    assert.doesNotMatch(loading, /Synchronize all languages/);
    const html = renderToStaticMarkup(
      createElement(LocalizationCenterReport, { plan, onCheckContent: () => {} }),
    );
    assert.match(html, /<bdi>ar<\/bdi>/);
    assert.match(html, /2 missing, 1 stale, 3 unverified, 1 packaged for preview/);
    assert.match(html, /Ready-to-publish count unavailable/);
    assert.match(html, /Deployed WEB\/API parity cannot be verified/);
    assert.match(html, /Revision 7/);
    assert.match(html, /Preview selected translations/);
    assert.match(html, /<bdi><code>workspace\.messages<\/code><\/bdi>/);
    assert.match(html, /Last activation snapshot, not current queue totals/);
    assert.match(html, /Check civic content coverage/);
    assert.doesNotMatch(html, /<button[^>]*>Publish|<button[^>]*>Activate/);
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
        plan,
        checkedLanguages: { [row.languageId]: row },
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
