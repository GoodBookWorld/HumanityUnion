/**
 * HU-LOCALIZATION-AUTO-07B.2 — actionable Admin condition alerts.
 */
import "./admin-condition-alerts-auto07b2.setup.js";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import type {
  LocalizationGeminiPricingSettings,
  LocalizationLanguagePlan,
  LocalizationSynchronizationPlan,
  LocalizationTranslationReviewBatch,
} from "@hu/types";

import {
  detectAdminPricingCondition,
  detectAdminReconciliationNotificationCondition,
  detectAdminRecoveryNotificationCondition,
  detectAdminUiIssueCondition,
  detectAdminUiReviewCondition,
  evaluateAdminLocalizationConditions,
  evaluateAdminPricingConditions,
  resetAdminLocalizationConditionEvaluationForTests,
  resetAdminNotificationPersistenceResolverForTests,
  resetAdminOperationalIncidentStoreForTests,
  resetAdminPricingConditionEvaluationForTests,
  resetMemoryAdminNotificationPersistenceForTests,
  resolveAdminOperationalIncidentStore,
} from "../../../src/modules/admin-notifications/index.js";
import { createMemoryAdminNotificationPersistenceAdapter } from "../../../src/modules/admin-notifications/persistence/admin-notification-memory.persistence.js";
import { ADMIN_PRICING_WARNING_WINDOW_MS } from "../../../src/modules/admin-notifications/conditions/detect-admin-pricing-condition.js";

const apiRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

function readApi(relativePath: string): string {
  return readFileSync(path.resolve(apiRoot, relativePath), "utf8");
}

function readWeb(relativePath: string): string {
  return readFileSync(path.resolve(apiRoot, "../web/src", relativePath), "utf8");
}

const persistence = createMemoryAdminNotificationPersistenceAdapter();
const ADMIN_A = "admin-a";
const ADMIN_B = "admin-b";
const VERIFY_BY = "2027-01-01";
const VERIFY_BY_MS = Date.parse(VERIFY_BY);

function pricing(
  status: LocalizationGeminiPricingSettings["status"],
  verifyBy = VERIFY_BY,
): LocalizationGeminiPricingSettings {
  return {
    revision: status === "missing" ? null : "11111111-1111-4111-8111-111111111111",
    status,
    policy: {
      model: "gemini-3.5-flash-lite",
      inputMicrosPerMillion: 300_000,
      generatedMicrosPerMillion: 2_500_000,
      sourceUrl: "https://ai.google.dev/gemini-api/docs/pricing",
      verifiedOn: "2026-12-24",
      verifyBy,
    },
  };
}

function language(overrides: Partial<LocalizationLanguagePlan> = {}): LocalizationLanguagePlan {
  return {
    languageId: "lang-uk",
    locale: "uk",
    englishName: "Ukrainian",
    health: "attention",
    catalog: {
      publication: "published",
      packaged: "available",
      publishedRevision: 1,
      publishedUpdatedAt: "2026-12-01T00:00:00.000Z",
      counts: {
        required: 10,
        current: 10,
        missing: 0,
        stale: 0,
        unverified: 0,
        invalid: 0,
        packagedCandidates: 0,
        readyToPublish: 0,
      },
    },
    activation: {
      status: "completed",
      updatedAt: "2026-12-01T00:00:00.000Z",
      lastRecordedContentWork: null,
    },
    searchEnabled: true,
    content: { status: "not_checked", coverage: [] },
    issues: [],
    ...overrides,
  };
}

function plan(
  overrides: Partial<LocalizationSynchronizationPlan> = {},
): LocalizationSynchronizationPlan {
  return {
    checkedAt: "2026-12-25T12:00:00.000Z",
    health: "up_to_date",
    source: { basis: "api_packaged_english", revision: "src", scope: "public_and_participant" },
    parity: { checkout: "match", deployment: "unverified" },
    languages: [language()],
    ...overrides,
  };
}

function reviewBatch(
  overrides: Partial<LocalizationTranslationReviewBatch> = {},
): LocalizationTranslationReviewBatch {
  return {
    id: "ui/review",
    title: "Ukrainian UI review",
    state: "review",
    evidenceDigest: "digest",
    reviewToken: "token",
    approvedAt: null,
    entries: [
      {
        locale: "uk",
        path: "home.title",
        operation: "insert",
        source: "Home",
        expectedTarget: null,
        target: "Dim",
        sourceFingerprint: "s",
        targetFingerprint: "t",
        validation: "passed",
        state: "review",
        reason: null,
      },
    ],
    ...overrides,
  };
}

function deps(nowMs: number, incidentId: string) {
  return {
    listActiveAdminUserIds: async () => [ADMIN_A, ADMIN_B],
    persistence,
    incidentStore: resolveAdminOperationalIncidentStore(),
    createIncidentId: () => incidentId,
    now: () => new Date(nowMs).toISOString(),
    nowMs: () => nowMs,
    skipThrottle: true as const,
  };
}

describe("AUTO-07B.2 — actionable Admin condition alerts", () => {
  beforeEach(() => {
    resetMemoryAdminNotificationPersistenceForTests();
    resetAdminNotificationPersistenceResolverForTests();
    resetAdminOperationalIncidentStoreForTests();
    resetAdminPricingConditionEvaluationForTests();
    resetAdminLocalizationConditionEvaluationForTests();
    delete process.env.HU_SCOPED_LOCALIZATION_RECOVERY;
    delete process.env.HU_ACTIVATION_STATUS_RECONCILIATION;
  });

  afterEach(() => {
    resetMemoryAdminNotificationPersistenceForTests();
    resetAdminOperationalIncidentStoreForTests();
    resetAdminPricingConditionEvaluationForTests();
    resetAdminLocalizationConditionEvaluationForTests();
  });

  it("detects exact seven-day and expiry boundaries plus missing and invalid pricing", () => {
    assert.equal(
      detectAdminPricingCondition(pricing("current"), VERIFY_BY_MS - ADMIN_PRICING_WARNING_WINDOW_MS - 1)
        .conditions.length,
      0,
    );
    const warning = detectAdminPricingCondition(
      pricing("current"),
      VERIFY_BY_MS - ADMIN_PRICING_WARNING_WINDOW_MS,
    );
    assert.equal(warning.conditions[0]?.severity, "warning");
    assert.equal(warning.conditions[0]?.dedupeKey, "loc:pricing");

    const stillWarning = detectAdminPricingCondition(pricing("current"), VERIFY_BY_MS - 1);
    assert.equal(stillWarning.conditions[0]?.severity, "warning");

    const expired = detectAdminPricingCondition(pricing("expired"), VERIFY_BY_MS);
    assert.equal(expired.conditions[0]?.severity, "critical");
    assert.match(expired.conditions[0]?.title ?? "", /expired/);

    assert.equal(detectAdminPricingCondition(pricing("missing"), Date.now()).conditions[0]?.severity, "critical");
    assert.equal(detectAdminPricingCondition(pricing("invalid"), Date.now()).conditions[0]?.title, "Gemini pricing is invalid");
  });

  it("keeps pricing alerts mutually exclusive and removes them after verification", async () => {
    await evaluateAdminPricingConditions({
      ...deps(VERIFY_BY_MS - ADMIN_PRICING_WARNING_WINDOW_MS, "price-1"),
      readPricing: async () => pricing("current"),
    });
    assert.equal(await persistence.countByRecipient(ADMIN_A), 1);
    const warning = (await persistence.list({ recipientAdminUserId: ADMIN_A }))[0]!;
    assert.equal(warning.severity, "warning");
    assert.equal(warning.targetHref, "/admin/languages#gemini-pricing");

    await evaluateAdminPricingConditions({
      ...deps(VERIFY_BY_MS, "price-1"),
      readPricing: async () => pricing("expired"),
    });
    const rows = await persistence.list({ recipientAdminUserId: ADMIN_A });
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.severity, "critical");
    assert.match(rows[0]?.title ?? "", /expired/);

    await evaluateAdminPricingConditions({
      ...deps(VERIFY_BY_MS + 1_000, "price-2"),
      readPricing: async () => pricing("current", "2027-06-01"),
    });
    assert.equal(await persistence.countByRecipient(ADMIN_A), 0);
    assert.equal(await persistence.countByRecipient(ADMIN_B), 0);
  });

  it("does not recreate a dismissed warning, then reopens after expiry escalation", async () => {
    const warningDeps = {
      ...deps(VERIFY_BY_MS - ADMIN_PRICING_WARNING_WINDOW_MS, "price-esc"),
      readPricing: async () => pricing("current"),
    };
    await evaluateAdminPricingConditions(warningDeps);
    const rowA = (await persistence.list({ recipientAdminUserId: ADMIN_A }))[0]!;
    await persistence.deleteOwned({
      adminNotificationId: rowA.adminNotificationId,
      recipientAdminUserId: ADMIN_A,
    });
    await evaluateAdminPricingConditions(warningDeps);
    assert.equal(await persistence.countByRecipient(ADMIN_A), 0);
    assert.equal(await persistence.countByRecipient(ADMIN_B), 1);

    await evaluateAdminPricingConditions({
      ...deps(VERIFY_BY_MS, "price-esc"),
      readPricing: async () => pricing("expired"),
    });
    assert.equal(await persistence.countByRecipient(ADMIN_A), 1);
    assert.equal((await persistence.list({ recipientAdminUserId: ADMIN_A }))[0]?.severity, "critical");
    assert.equal(await persistence.countByRecipient(ADMIN_B), 1);
  });

  it("reopens a resolved pricing condition as a new incident", async () => {
    await evaluateAdminPricingConditions({
      ...deps(VERIFY_BY_MS, "price-old"),
      readPricing: async () => pricing("expired"),
    });
    await evaluateAdminPricingConditions({
      ...deps(VERIFY_BY_MS + 1, "price-clear"),
      readPricing: async () => pricing("current", "2027-06-01"),
    });
    assert.equal(await persistence.countByRecipient(ADMIN_A), 0);

    await evaluateAdminPricingConditions({
      ...deps(VERIFY_BY_MS + 2, "price-new"),
      readPricing: async () => pricing("missing"),
    });
    const row = (await persistence.list({ recipientAdminUserId: ADMIN_A }))[0]!;
    assert.equal(row.sourceEventId, "loc:pricing:price-new");
  });

  it("does not resolve pricing when the settings read fails", async () => {
    await evaluateAdminPricingConditions({
      ...deps(VERIFY_BY_MS, "price-keep"),
      readPricing: async () => pricing("expired"),
    });
    const skipped = await evaluateAdminPricingConditions({
      ...deps(VERIFY_BY_MS + 1, "price-keep"),
      readPricing: async () => {
        throw new Error("pricing store unavailable");
      },
    });
    assert.deepEqual(skipped.skipped, ["loc:pricing"]);
    assert.equal(await persistence.countByRecipient(ADMIN_A), 1);
  });

  it("aggregates UI issues, ignores historical-only translations, and keeps incomplete evidence open", async () => {
    const historical = detectAdminUiIssueCondition(
      plan({
        languages: [
          language({
            catalog: {
              ...language().catalog,
              counts: { ...language().catalog.counts!, unverified: 4 },
            },
            issues: [
              {
                type: "unverified_translations",
                locale: "uk",
                resource: "ui_catalog",
                reason: "historical",
                operation: "review_translation_evidence",
                nextAction: "review",
                keyCount: 4,
                sourceRevision: "src",
                publishedRevision: 1,
                futureAutomationEligible: false,
                translationGeneration: "unknown",
                requiresAdministrator: true,
                requiresDeployment: false,
              },
            ],
          }),
        ],
      }),
    );
    assert.equal(historical.evidence, "confirmed");
    assert.equal(historical.conditions.length, 0);

    const issues = detectAdminUiIssueCondition(
      plan({
        languages: [
          language({
            catalog: {
              ...language().catalog,
              counts: { ...language().catalog.counts!, missing: 2, current: 8 },
            },
          }),
          language({
            languageId: "lang-ar",
            locale: "ar",
            englishName: "Arabic",
            catalog: {
              ...language().catalog,
              counts: { ...language().catalog.counts!, stale: 1, current: 9 },
            },
          }),
        ],
      }),
    );
    assert.equal(issues.conditions.length, 1);
    assert.match(issues.conditions[0]?.targetLabel ?? "", /2 languages/);

    await evaluateAdminLocalizationConditions(
      plan({
        languages: [
          language({
            catalog: {
              ...language().catalog,
              counts: { ...language().catalog.counts!, missing: 2, current: 8 },
            },
          }),
        ],
      }),
      deps(Date.now(), "ui-1"),
    );
    assert.equal(await persistence.countByRecipient(ADMIN_A), 1);

    const incomplete = await evaluateAdminLocalizationConditions(
      plan({
        languages: [
          language({
            catalog: { ...language().catalog, counts: null },
          }),
        ],
      }),
      deps(Date.now(), "ui-1"),
    );
    assert.deepEqual(incomplete.skipped, ["loc:ui-issues"]);
    assert.equal(await persistence.countByRecipient(ADMIN_A), 1);
  });

  it("aggregates approvable reviews and ignores blocked, completed, and unavailable review evidence", async () => {
    const blocked = detectAdminUiReviewCondition(
      plan({ reviewBatches: [reviewBatch({ state: "blocked", reviewToken: null })] }),
    );
    assert.equal(blocked.conditions.length, 0);

    const completed = detectAdminUiReviewCondition(
      plan({ reviewBatches: [reviewBatch({ state: "completed", reviewToken: null })] }),
    );
    assert.equal(completed.conditions.length, 0);

    const unavailable = detectAdminUiReviewCondition(plan({ reviewUnavailable: "Review store unavailable." }));
    assert.equal(unavailable.evidence, "unavailable");

    const ready = detectAdminUiReviewCondition(
      plan({
        reviewBatches: [reviewBatch(), reviewBatch({ id: "ui/review-2", title: "Arabic UI review" })],
      }),
    );
    assert.equal(ready.conditions.length, 1);
    assert.match(ready.conditions[0]?.targetLabel ?? "", /2 review groups/);
    assert.equal(ready.conditions[0]?.targetHref, "/admin/languages#localization-approvals");
  });

  it("keeps disabled recovery and reconciliation silent", () => {
    assert.equal(detectAdminRecoveryNotificationCondition().conditions.length, 0);
    assert.equal(detectAdminReconciliationNotificationCondition().conditions.length, 0);
    process.env.HU_SCOPED_LOCALIZATION_RECOVERY = "enabled";
    process.env.HU_ACTIVATION_STATUS_RECONCILIATION = "enabled";
    assert.equal(detectAdminRecoveryNotificationCondition().conditions.length, 0);
    assert.equal(detectAdminReconciliationNotificationCondition().conditions.length, 0);
  });

  it("dedupes concurrent pricing evaluation and isolates dismissal per Admin", async () => {
    const shared = {
      ...deps(VERIFY_BY_MS, "price-concurrent"),
      readPricing: async () => pricing("expired"),
    };
    await Promise.all([
      evaluateAdminPricingConditions(shared),
      evaluateAdminPricingConditions(shared),
      evaluateAdminPricingConditions(shared),
    ]);
    assert.equal(await persistence.countByRecipient(ADMIN_A), 1);
    assert.equal(await persistence.countByRecipient(ADMIN_B), 1);

    const rowA = (await persistence.list({ recipientAdminUserId: ADMIN_A }))[0]!;
    await persistence.deleteOwned({
      adminNotificationId: rowA.adminNotificationId,
      recipientAdminUserId: ADMIN_A,
    });
    await evaluateAdminPricingConditions(shared);
    assert.equal(await persistence.countByRecipient(ADMIN_A), 0);
    assert.equal(await persistence.countByRecipient(ADMIN_B), 1);
  });

  it("wires pricing evaluation into Admin inbox refresh without scans, polling, or providers", () => {
    const header = readWeb("features/administration/components/AdminWorkspaceHeader.tsx");
    const api = readWeb("features/administration/admin-notification-api.ts");
    const routes = readApi("src/modules/admin-notifications/admin-notification.routes.ts");
    const languages = readApi("src/modules/language/language-registry/admin-languages.routes.ts");
    const pricing = readApi(
      "src/modules/admin-notifications/conditions/evaluate-admin-pricing-conditions.ts",
    );
    assert.match(header, /evaluateAdminInboxConditions/);
    assert.doesNotMatch(header, /setInterval|evaluateAdminOperationalAlerts|fetchLocalizationSynchronizationPlan/);
    assert.match(api, /evaluate-admin-conditions/);
    assert.match(api, /evaluate-pricing-conditions/);
    assert.match(routes, /evaluate-admin-conditions/);
    assert.match(routes, /evaluate-pricing-conditions/);
    assert.match(languages, /evaluateAdminLocalizationConditions/);
    assert.match(languages, /contentLanguageId == null/);
    assert.doesNotMatch(pricing, /GEMINI_API_KEY|generateContent|countTokens|createCountedGeminiProvider/);
    assert.match(pricing, /readWebUiGeminiPricingSettings/);
    assert.doesNotMatch(header, /unread/);
  });
});
