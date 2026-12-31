import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type {
  LocalizationActivationReconciliation,
  LocalizationContentStatus,
  LocalizationGeminiPreparation,
  LocalizationLanguagePlan,
  LocalizationPreparedPublicationPlan,
  LocalizationPreparedPublicationResult,
  LocalizationRecoveryIdentity,
  LocalizationRecoveryPreview,
  LocalizationRecoveryRun,
  LocalizationSynchronizationPlan,
  LocalizationTranslationReviewBatch,
} from "@hu/types";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import {
  approveAdminLocalizationBulkReview,
  approveAdminLocalizationReviewBatch,
  checkAdminLanguageActivationReconciliation,
  fetchAdminLanguageContentLocalizationStatus,
  fetchAdminLanguageLocalizationRecovery,
  fetchAdminLanguageLocalizationRecoveryActivity,
  buildAdminGroupedLocalizationRecoveryPlan,
  fetchAdminGroupedLocalizationRecoveryPlan,
  fetchCurrentAdminGroupedLocalizationRecoveryPlan,
  approveAdminGroupedLocalizationRecoveryPlan,
  stopAdminGroupedLocalizationRecoveryPlan,
  prepareAdminLocalizationWithGemini,
  previewAdminLanguageLocalizationRecovery,
  publishAdminPreparedLocalization,
  reconcileAdminLanguageActivationStatus,
  startAdminLanguageLocalizationRecovery,
} from "./admin-languages-api";
import {
  LocalizationCenter,
  LocalizationCenterReport,
  LocalizationRunReport,
  LocalizationRuntimeDiscovery,
} from "./components/LocalizationCenter";
import { exactRecoveryIdentity } from "./components/LocalizationContentRecovery";
import { LocalizationGeminiPreparationPanel } from "./components/LocalizationGeminiPreparationPanel";
import { LocalizationGroupedRecovery } from "./components/LocalizationGroupedRecovery";
import { LocalizationBulkReview } from "./components/LocalizationBulkReview";
import { LocalizationTranslationReview } from "./components/LocalizationTranslationReview";
import {
  contentCheckIsStale,
  reconcileContentChecks,
  type ContentCheck,
} from "./localization-content-check";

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

const civicPage: LocalizationContentStatus = {
  locale: "ar",
  checkedAt: "2026-03-01T10:35:00Z",
  expiresAt: "2099-03-01T10:35:00Z",
  nextCursor: "opaque-cursor",
  activation: {
    status: "waiting_for_data",
    updatedAt: null,
    reconciliation: "requires_more_evidence",
  },
  owners: [
    {
      owner: "ct", measurement: "partial", checked: 5, current: 4, gaps: 1,
      potential: 2, ineligible: 3, unknown: 4, pending: 5, running: 6,
      historicalFailures: 7, satisfied: 8, obsolete: 9, unmeasured: ["policy_scope"],
    },
    {
      owner: "plp", measurement: "unavailable", checked: 0, current: 0, gaps: 0,
      potential: 0, ineligible: 0, unknown: 0, pending: 0, running: 0,
      historicalFailures: 0, satisfied: 0, obsolete: 0, unmeasured: ["civic_media_editorial"],
    },
  ],
  entries: [{
    owner: "ct", kind: "initiative_record", sourceId: "مبادرة/<id>", locale: "ar",
    version: "version:v5/a", schemaVersion: "policy/v3", state: "gap",
    reason: "missing_current_artifact", recoveryCandidate: true,
  }],
};

const civicCheck: ContentCheck = { locale: "ar", page: { number: 2, report: civicPage } };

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
                languageNeutral: 0,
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
                languageNeutral: 0,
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
      /3 ready to synchronize · 2 to review for confirmation · 3 to review for replacement · 4 packaged candidates · 0 language-neutral candidates · 5 need preparation · 6 blocked · 7 historical \(unchanged\)/,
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
    assert.doesNotMatch(loading, /Civic Content Recovery/);
    const html = renderToStaticMarkup(
      createElement(LocalizationCenterReport, { plan, onCheckContent: () => {} }),
    );
    assert.match(html, /<bdi>ar<\/bdi>/);
    assert.match(html, /2 missing, 1 outdated, 0 invalid · 3 historical unverified translations preserved · Unverified packaged candidates: 1/);
    assert.match(html, /Verified ready to publish: not available/);
    assert.match(html, /Deployed WEB\/API parity cannot be verified/);
    assert.match(html, /Language details and diagnostics/);
    assert.match(html, /Source revision:.*source-a/);
    assert.match(html, /Revision 7/);
    assert.match(html, /Preview selected translations/);
    assert.match(html, /<bdi><code>workspace\.messages<\/code><\/bdi>/);
    assert.match(html, /Last recorded activation: waiting for data/);
    assert.doesNotMatch(html, /Last activation snapshot|2 pending/);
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
    assert.match(html, /2 missing, 1 outdated, 0 invalid · 3 historical unverified translations preserved/);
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

  it("shows a measured page independently of the catalog, with exact read-only recovery evidence", () => {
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
        plan: { ...plan, languages: [row] },
        contentChecks: { [row.languageId]: civicCheck },
        onCheckContent: () => {},
      }),
    );
    assert.match(html, /Publication status unavailable/);
    assert.doesNotMatch(html, /2 missing, 1 outdated, 0 invalid · 3 historical unverified translations preserved/);
    assert.match(html, /Checked page 2/);
    assert.match(html, /These counts describe this checked page only and are not the complete source inventory\. More pages are available/);
    assert.match(html, /partially measured · Source identities inspected: 5 · Current among inspected sources: 4 · Confirmed gaps reported: 1/);
    assert.match(html, /Measurement incomplete/);
    assert.match(html, /additional defects found from historical evidence/);
    assert.match(html, /Published Localized Presentation:<\/strong> measurement unavailable/);
    assert.doesNotMatch(html, /0 checked|1 pending, 2 failed|Last activation snapshot/);
    assert.match(html, /<details[^>]*><summary>CT\/PLP evidence and exact recovery details/);
    assert.match(html, /7 historical failures/);
    assert.match(html, /Reconciliation screening: requires more evidence/);
    for (const exact of [
      "ct", "initiative_record", "مبادرة/&lt;id&gt;", "ar", "version:v5/a", "policy/v3",
      "gap", "missing_current_artifact", "civic_media_editorial",
    ]) {
      assert.ok(html.includes(`<bdi><code>${exact}</code></bdi>`), `Missing exact value: ${exact}`);
    }
    assert.match(html, /Recovery candidate/);
    assert.match(html, /confirmed current gap with no active work for that identity/);
    assert.match(html, /candidate status is not authorization to preview or approve/);
    assert.equal(html.match(/<button/g)?.length, 2);
    assert.match(html, /Recheck civic content coverage/);
    assert.match(html, /Next civic content page/);
    assert.doesNotMatch(html, /opaque-cursor/);
  });

  it("retains expired or failed pages as stale evidence without offering their cursor", () => {
    for (const check of [
      { ...civicCheck, failed: true } as const,
      { ...civicCheck, page: { number: 2, report: { ...civicPage, expiresAt: civicPage.checkedAt } } },
    ]) {
      const html = renderToStaticMarkup(createElement(LocalizationCenterReport, {
        plan,
        contentChecks: { [language.languageId]: check },
        onCheckContent: () => {},
      }));
      assert.match(html, /Stale — last checked page 2/);
      assert.match(html, /Source identities inspected: 5 · Current among inspected sources: 4 · Confirmed gaps reported: 1/);
      assert.match(html, /Recheck civic content coverage/);
      assert.doesNotMatch(html, /Next civic content page|More pages are available/);
    }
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
    assert.match(html, /UI catalog: missing or invalid translations · Last recorded activation: waiting for data/);
    assert.match(html, /UI catalog: outdated translations · Last recorded activation: completed/);
    assert.match(html, /Catalog writes: available/);
    assert.match(html, /Catalog writes: owned by activation/);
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
    assert.match(html, /public, participant, and Editor UI strings/);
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
          completedKeys: 4,
          remainingApproved: 0,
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

it("keeps independent content evidence across overview refreshes and invalidates unsafe reuse", () => {
  const checks = { [language.languageId]: civicCheck };
  const justBeforeExpiry = Date.parse(civicPage.expiresAt) - 1;
  const refreshed = {
    ...plan,
    checkedAt: "2026-03-01T10:40:00Z",
    source: { ...plan.source, revision: "source-b" },
  };
  assert.equal(reconcileContentChecks(checks, refreshed)[language.languageId], civicCheck);
  assert.equal(contentCheckIsStale(civicCheck, justBeforeExpiry), false);
  assert.equal(contentCheckIsStale(civicCheck, justBeforeExpiry + 1), true);

  const changedActivation: LocalizationLanguagePlan = {
    ...language,
    activation: { ...language.activation, status: "completed", updatedAt: refreshed.checkedAt },
  };
  const disabled: LocalizationLanguagePlan = {
    ...language,
    content: { status: "disabled", coverage: [] },
  };
  for (const row of [changedActivation, disabled]) {
    const invalidated = reconcileContentChecks(checks, { ...refreshed, languages: [row] });
    assert.equal(contentCheckIsStale(invalidated[language.languageId]!, justBeforeExpiry), true);
    assert.equal(reconcileContentChecks(invalidated, refreshed)[language.languageId]?.invalidated, true);
  }
  assert.deepEqual(reconcileContentChecks(checks, { ...refreshed, languages: [] }), {});
  assert.deepEqual(reconcileContentChecks(checks, {
    ...refreshed, languages: [{ ...language, locale: "fr" }],
  }), {});
});

it("gets only the requested civic content page and encodes the language, cursor, and explicit refresh", async (t) => {
  const requests: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    requests.push(url.pathname + url.search);
    assert.equal(init?.method, "GET");
    assert.equal(init?.body, undefined);
    return Response.json({ success: true, data: civicPage });
  });
  const path = "/api/v1/admin/languages/language%2Far/content-localization-status";
  assert.deepEqual(await fetchAdminLanguageContentLocalizationStatus("language/ar"), civicPage);
  await fetchAdminLanguageContentLocalizationStatus("language/ar", { cursor: "key/ar +=&" });
  await fetchAdminLanguageContentLocalizationStatus("language/ar", { refresh: true });
  assert.deepEqual(requests, [path, `${path}?cursor=key%2Far+%2B%3D%26`, `${path}?refresh=1`]);
});

it("selects only exact confirmed versioned gaps, with no evidence fields in the recovery identity", () => {
  const entry = civicPage.entries[0]!;
  assert.deepEqual(exactRecoveryIdentity(entry, "ar"), {
    owner: "ct", kind: "initiative_record", sourceId: "مبادرة/<id>", locale: "ar",
    version: "version:v5/a", schemaVersion: "policy/v3",
  });
  for (const other of [
    { ...entry, state: "potential" },
    { ...entry, state: "historical_failure" },
    { ...entry, recoveryCandidate: undefined },
    { ...entry, version: null },
    { ...entry, version: "" },
    { ...entry, locale: "fr" },
  ] as const) {
    assert.equal(exactRecoveryIdentity(other, "ar"), null);
  }
});

it("uses the locale-scoped recovery endpoints with only identity or token in the POST bodies", async (t) => {
  const identity: LocalizationRecoveryIdentity = {
    owner: "plp", locale: "ar", kind: "civic_media_editorial", sourceId: "news/ar", version: "2",
    schemaVersion: "schema/v5",
  };
  const preview: LocalizationRecoveryPreview = { identity, state: "ready", reason: "Exact gap.", token: "opaque/=token" };
  const run: LocalizationRecoveryRun = {
    identity, state: "queued", reason: "Queued", id: "run/ar +1",
    requests: 0, maxRequests: 1, inputTokens: null, generatedTokens: null, estimatedUsdMicros: 4,
    observedUsdMicros: null, updatedAt: civicPage.checkedAt,
  };
  const path = "/api/v1/admin/languages/language%2Far/localization-recovery";
  const signal = new AbortController().signal;
  const calls: unknown[] = [];
  t.mock.method(globalThis, "fetch", async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    assert.equal(init?.signal, signal);
    assert.equal(init?.cache, "no-store");
    const body = init?.body == null ? undefined : JSON.parse(String(init.body));
    calls.push([init?.method, url.pathname + url.search, body]);
    if (init?.method === "POST") {
      assert.equal(new Headers(init.headers).get("Content-Type"), "application/json");
    }
    return Response.json({
      success: true,
      data: url.pathname.endsWith("/preview") ? preview :
        url.pathname === path && init?.method === "GET" ? [run] : run,
    });
  });
  assert.deepEqual(await previewAdminLanguageLocalizationRecovery("language/ar", identity, signal), preview);
  assert.deepEqual(await startAdminLanguageLocalizationRecovery("language/ar", "opaque/=token", signal), run);
  assert.deepEqual(await fetchAdminLanguageLocalizationRecovery("language/ar", run.id, signal), run);
  assert.deepEqual(await fetchAdminLanguageLocalizationRecoveryActivity("language/ar", signal), [run]);
  assert.deepEqual(calls, [
    ["POST", `${path}/preview`, identity],
    ["POST", path, { token: "opaque/=token" }],
    ["GET", `${path}/run%2Far%20%2B1`, undefined],
    ["GET", path, undefined],
  ]);
});

it("preflights activation without a body and posts only the token to the same locale endpoint", async (t) => {
  const ready: LocalizationActivationReconciliation = {
    locale: "ar",
    state: "ready",
    reason: "Current coverage is sufficient.",
    checkedAt: "2026-03-01T10:35:00Z",
    token: "opaque/=token",
  };
  const completed: LocalizationActivationReconciliation = {
    locale: "ar",
    state: "completed",
    reason: "Recorded as complete.",
    checkedAt: "2026-03-01T10:36:00Z",
  };
  const path = "/api/v1/admin/languages/language%2Far/activation-status-reconciliation";
  const signal = new AbortController().signal;
  const fetch = t.mock.method(globalThis, "fetch", async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    assert.equal(url.pathname + url.search, path);
    assert.equal(init?.cache, "no-store");
    assert.equal(init?.signal, signal);
    if (init?.method === "GET") {
      assert.equal(init.body, undefined);
      return Response.json({ success: true, data: ready });
    }
    assert.equal(init?.method, "POST");
    assert.equal(new Headers(init?.headers).get("Content-Type"), "application/json");
    assert.deepEqual(JSON.parse(String(init?.body)), { token: ready.token });
    return Response.json({ success: true, data: completed });
  });
  assert.deepEqual(await checkAdminLanguageActivationReconciliation("language/ar", signal), ready);
  assert.deepEqual(
    await reconcileAdminLanguageActivationStatus("language/ar", "opaque/=token", signal),
    completed,
  );
  assert.equal(fetch.mock.callCount(), 2);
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

it("renders one bulk approval for the reviewed eligible set and keeps detailed groups collapsed", () => {
  const html = renderToStaticMarkup(
    createElement(LocalizationBulkReview, {
      plan: {
        reviewToken: "a".repeat(64),
        languageNeutralConfirmationRequired: true,
        languages: [
          {
            locale: "uk",
            eligibleInsert: 256,
            eligibleReplace: 0,
            eligibleConfirm: 0,
            languageNeutral: 1,
            needsPreparation: 2,
            blocked: 0,
            validationFailures: 0,
            conflicts: 0,
          },
        ],
        totals: {
          locale: "all",
          eligibleInsert: 256,
          eligibleReplace: 0,
          eligibleConfirm: 0,
          languageNeutral: 1,
          needsPreparation: 2,
          blocked: 0,
          validationFailures: 0,
          conflicts: 0,
        },
        translationProviderCalls: 0,
      },
      batches: [],
      busy: false,
      onApprove: () => assert.fail("Rendering must not approve."),
      onApproveGroup: () => assert.fail("Rendering must not approve a group."),
    }),
  );
  assert.match(html, /Unified UI translation review/);
  assert.match(html, /256 missing packaged translations/);
  assert.match(html, /1 language-neutral candidate/);
  assert.match(html, /Structural validation is not linguistic verification/);
  assert.match(html, /Approve reviewed eligible translations/);
  assert.match(html, /I confirm the listed language-neutral values/);
  assert.match(html, /Inspect translations by language and review category/);
  assert.doesNotMatch(html, /<details[^>]*\bopen(?:=|\s|>)/);
  assert.match(html, /<button[^>]*disabled=""[^>]*>Approve reviewed eligible translations/);
});

it("posts the bulk review token and language-neutral confirmation without publishing", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async (input: string, init?: RequestInit) => {
    assert.equal(
      new URL(input).pathname,
      "/api/v1/admin/languages/localization-synchronization-plan/translation-review/bulk-approve",
    );
    assert.equal(init?.method, "POST");
    assert.deepEqual(JSON.parse(String(init?.body)), {
      reviewToken: "opaque-bulk",
      confirmLanguageNeutral: true,
    });
    return new Response(null, { status: 204 });
  });
  await approveAdminLocalizationBulkReview("opaque-bulk", true);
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

it("renders civic content recovery separately from provider-free UI synchronization", () => {
  const html = renderToStaticMarkup(createElement(LocalizationGroupedRecovery, {
    languages: [language], busy: false, onInvalidateLanguages: () => {},
  }));
  assert.match(html, /Civic Content Recovery/);
  assert.match(html, /Build recovery plan/);
  assert.match(html, /All eligible languages/);
  assert.doesNotMatch(html, /Synchronize all languages/);
});

it("uses grouped recovery plan endpoints without mixing them into UI synchronization", async (t) => {
  const plan = {
    id: "plan-1", state: "offered", discovery: "complete", languageIds: ["lang-ar"], locales: ["ar"],
    items: [], exclusions: [], ctCount: 0, plpCount: 0, maxRequests: 0, estimatedUsdMicros: 0,
    consumedRequests: 0, observedUsdMicros: 0, pricingRevision: "price-1", model: "gemini-3.5-flash-lite",
    expiresAt: "2026-03-01T10:37:00Z", createdAt: "2026-03-01T10:35:00Z", updatedAt: "2026-03-01T10:35:00Z",
  } as const;
  const calls: unknown[] = [];
  t.mock.method(globalThis, "fetch", async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    calls.push([init?.method, url.pathname, init?.body ? JSON.parse(String(init.body)) : undefined]);
    return Response.json({ success: true, data: url.pathname.endsWith("/current") ? plan : plan });
  });
  await buildAdminGroupedLocalizationRecoveryPlan("all");
  await fetchCurrentAdminGroupedLocalizationRecoveryPlan();
  await fetchAdminGroupedLocalizationRecoveryPlan("plan/1");
  await approveAdminGroupedLocalizationRecoveryPlan("plan/1");
  await stopAdminGroupedLocalizationRecoveryPlan("plan/1");
  assert.deepEqual(calls, [
    ["POST", "/api/v1/admin/languages/localization-recovery-plans", { languageIds: "all" }],
    ["GET", "/api/v1/admin/languages/localization-recovery-plans/current", undefined],
    ["GET", "/api/v1/admin/languages/localization-recovery-plans/plan%2F1", undefined],
    ["POST", "/api/v1/admin/languages/localization-recovery-plans/plan%2F1/approve", undefined],
    ["POST", "/api/v1/admin/languages/localization-recovery-plans/plan%2F1/stop", undefined],
  ]);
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
