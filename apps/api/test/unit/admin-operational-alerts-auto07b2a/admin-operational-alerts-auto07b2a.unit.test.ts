/**
 * HU-LOCALIZATION-AUTO-07B.2A — operational alert lifecycle consistency.
 */
import "./admin-operational-alerts-auto07b2a.setup.js";

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";

import type { AdminNotification } from "@hu/types";

import {
  evaluateAdminLocalizationConditions,
  evaluateAdminOperationalAlerts,
  evaluateAdminPricingConditions,
  resetAdminLocalizationConditionEvaluationForTests,
  resetAdminNotificationPersistenceResolverForTests,
  resetAdminOperationalAlertEvaluationForTests,
  resetAdminOperationalIncidentStoreForTests,
  resetAdminPricingConditionEvaluationForTests,
  resetMemoryAdminNotificationPersistenceForTests,
  resolveAdminOperationalIncidentStore,
} from "../../../src/modules/admin-notifications/index.js";
import type { OperationalHealthSnapshot } from "../../../src/modules/admin-notifications/operational/evaluate-admin-operational-alerts.js";
import { createMemoryAdminNotificationPersistenceAdapter } from "../../../src/modules/admin-notifications/persistence/admin-notification-memory.persistence.js";
import type { LocalizationSynchronizationPlan } from "@hu/types";

const persistence = createMemoryAdminNotificationPersistenceAdapter();
const ADMIN_A = "admin-a";
const ADMIN_B = "admin-b";

function opsSnapshot(
  overrides: Partial<OperationalHealthSnapshot> = {},
): OperationalHealthSnapshot {
  return {
    apiReady: true,
    mongoConnected: true,
    outboxFailedCount: 0,
    outboxDegradesApi: false,
    outboxSeverity: "healthy",
    email: { configured: true, healthy: true },
    ...overrides,
  };
}

function deps(incidentId: string, snapshot: OperationalHealthSnapshot) {
  return {
    listActiveAdminUserIds: async () => [ADMIN_A, ADMIN_B],
    persistence,
    incidentStore: resolveAdminOperationalIncidentStore(),
    createIncidentId: () => incidentId,
    now: () => "2026-12-25T12:00:00.000Z",
    collectSnapshot: async () => snapshot,
  };
}

async function insertActivityNotification(): Promise<void> {
  const row: AdminNotification = {
    adminNotificationId: "activity-1",
    recipientAdminUserId: ADMIN_A,
    type: "participant_registered",
    createdAt: "2026-12-25T11:00:00.000Z",
    title: "New Participant",
    targetHref: "/admin/participants",
    sourceEventId: "member-registered:member-1",
  };
  await persistence.insertIfAbsent(row);
}

describe("AUTO-07B.2A — operational alert lifecycle consistency", () => {
  beforeEach(() => {
    resetMemoryAdminNotificationPersistenceForTests();
    resetAdminNotificationPersistenceResolverForTests();
    resetAdminOperationalIncidentStoreForTests();
    resetAdminOperationalAlertEvaluationForTests();
    resetAdminPricingConditionEvaluationForTests();
    resetAdminLocalizationConditionEvaluationForTests();
  });

  afterEach(() => {
    resetMemoryAdminNotificationPersistenceForTests();
    resetAdminOperationalIncidentStoreForTests();
    resetAdminOperationalAlertEvaluationForTests();
  });

  it("removes remaining operational inbox rows when diagnostics confirm recovery", async () => {
    await evaluateAdminOperationalAlerts(
      deps(
        "ops-1",
        opsSnapshot({
          apiReady: false,
          mongoConnected: false,
        }),
      ),
    );
    assert.equal(await persistence.countByRecipient(ADMIN_A), 2);
    assert.equal(await persistence.countByRecipient(ADMIN_B), 2);

    const recovered = await evaluateAdminOperationalAlerts(deps("ops-1", opsSnapshot()));
    assert.deepEqual(recovered.recovered.sort(), ["ops:api-readiness", "ops:mongodb"]);
    assert.equal(await persistence.countByRecipient(ADMIN_A), 0);
    assert.equal(await persistence.countByRecipient(ADMIN_B), 0);
    assert.equal(
      (await resolveAdminOperationalIncidentStore().findByDedupeKey("ops:mongodb"))?.state,
      "recovered",
    );
  });

  it("opens a new episode after recovery and keeps Clear as per-Admin dismissal", async () => {
    const warning = opsSnapshot({
      outboxDegradesApi: true,
      outboxSeverity: "warning",
    });
    await evaluateAdminOperationalAlerts(deps("ops-esc-1", warning));
    const rowA = (await persistence.list({ recipientAdminUserId: ADMIN_A }))[0]!;
    await persistence.deleteOwned({
      adminNotificationId: rowA.adminNotificationId,
      recipientAdminUserId: ADMIN_A,
    });
    await evaluateAdminOperationalAlerts(deps("ops-esc-1", warning));
    assert.equal(await persistence.countByRecipient(ADMIN_A), 0);
    assert.equal(await persistence.countByRecipient(ADMIN_B), 1);

    await evaluateAdminOperationalAlerts(
      deps(
        "ops-esc-1",
        opsSnapshot({
          outboxDegradesApi: true,
          outboxSeverity: "critical",
        }),
      ),
    );
    assert.equal(await persistence.countByRecipient(ADMIN_A), 1);
    const remaining = (await persistence.list({ recipientAdminUserId: ADMIN_B }))[0]!;
    assert.equal(remaining.severity, "critical");
    assert.equal(remaining.targetLabel, "Outbox dispatcher stopped with due work");
    assert.equal(
      (await persistence.list({ recipientAdminUserId: ADMIN_A }))[0]?.severity,
      "critical",
    );

    await evaluateAdminOperationalAlerts(deps("ops-esc-1", opsSnapshot()));
    assert.equal(await persistence.countByRecipient(ADMIN_B), 0);

    await evaluateAdminOperationalAlerts(
      deps(
        "ops-esc-2",
        opsSnapshot({
          outboxDegradesApi: true,
          outboxSeverity: "warning",
        }),
      ),
    );
    assert.equal(await persistence.countByRecipient(ADMIN_A), 1);
    assert.equal(await persistence.countByRecipient(ADMIN_B), 1);
    assert.equal(
      (await persistence.list({ recipientAdminUserId: ADMIN_A }))[0]?.sourceEventId,
      "ops:outbox-failed:ops-esc-2",
    );
  });

  it("does not recover operational alerts from incomplete or unavailable evidence", async () => {
    await evaluateAdminOperationalAlerts(
      deps(
        "ops-keep",
        opsSnapshot({
          outboxDegradesApi: true,
          outboxSeverity: "warning",
          email: { configured: true, healthy: false },
        }),
      ),
    );
    assert.equal(await persistence.countByRecipient(ADMIN_A), 2);

    const unknownOutbox = await evaluateAdminOperationalAlerts(
      deps(
        "ops-keep",
        opsSnapshot({
          outboxSeverity: "unknown",
          email: { configured: true, healthy: false },
        }),
      ),
    );
    assert.deepEqual(unknownOutbox.skipped, ["ops:outbox-failed"]);
    assert.equal(await persistence.countByRecipient(ADMIN_A), 2);

    const unavailableEmail = await evaluateAdminOperationalAlerts(
      deps(
        "ops-keep",
        opsSnapshot({
          outboxDegradesApi: true,
          outboxSeverity: "warning",
          evidence: { email: "unavailable" },
        }),
      ),
    );
    assert.deepEqual(unavailableEmail.skipped, ["ops:email"]);
    assert.equal(await persistence.countByRecipient(ADMIN_A), 2);

    const failedSnapshot = await evaluateAdminOperationalAlerts({
      ...deps("ops-keep", opsSnapshot()),
      collectSnapshot: async () => {
        throw new Error("diagnostics unavailable");
      },
    });
    assert.deepEqual(failedSnapshot.skipped, [
      "ops:api-readiness",
      "ops:mongodb",
      "ops:outbox-failed",
      "ops:email",
    ]);
    assert.equal(await persistence.countByRecipient(ADMIN_A), 2);
    assert.equal(
      (await resolveAdminOperationalIncidentStore().findByDedupeKey("ops:outbox-failed"))?.state,
      "active",
    );
  });

  it("keeps a reopened episode when recovery races with a new incident", async () => {
    const store = resolveAdminOperationalIncidentStore();
    const warning = opsSnapshot({
      outboxDegradesApi: true,
      outboxSeverity: "warning",
    });
    await evaluateAdminOperationalAlerts(deps("race-old", warning));
    await evaluateAdminOperationalAlerts(deps("race-old", opsSnapshot()));
    await evaluateAdminOperationalAlerts(deps("race-new", warning));

    const staleRecovered = await store.recoverIfActiveEpisode("ops:outbox-failed", "race-old", {
      dedupeKey: "ops:outbox-failed",
      incidentId: "race-old",
      state: "recovered",
      severity: "warning",
      targetLabel: "Active outbox fault",
      openedAt: "2026-12-25T12:00:00.000Z",
      recoveredAt: "2026-12-25T12:01:00.000Z",
      lastEvaluatedAt: "2026-12-25T12:01:00.000Z",
      expireAt: "2027-01-01T12:01:00.000Z",
    });
    assert.equal(staleRecovered, false);
    assert.equal((await store.findByDedupeKey("ops:outbox-failed"))?.incidentId, "race-new");
    assert.equal((await store.findByDedupeKey("ops:outbox-failed"))?.state, "active");
    assert.equal(
      (await persistence.list({ recipientAdminUserId: ADMIN_A }))[0]?.sourceEventId,
      "ops:outbox-failed:race-new",
    );

    await Promise.all([
      evaluateAdminOperationalAlerts(deps("race-new", opsSnapshot())),
      evaluateAdminOperationalAlerts(deps("race-final", warning)),
    ]);
    await evaluateAdminOperationalAlerts(deps("race-settled", warning));
    const incident = await store.findByDedupeKey("ops:outbox-failed");
    assert.equal(incident?.state, "active");
    assert.equal(await persistence.countByRecipient(ADMIN_A), 1);
    assert.equal(await persistence.countByRecipient(ADMIN_B), 1);
    assert.equal(
      (await persistence.list({ recipientAdminUserId: ADMIN_A }))[0]?.sourceEventId,
      `ops:outbox-failed:${incident?.incidentId}`,
    );
  });

  it("preserves unrelated activity notifications during operational recovery", async () => {
    await insertActivityNotification();
    await evaluateAdminOperationalAlerts(
      deps(
        "ops-activity",
        opsSnapshot({
          apiReady: false,
          mongoConnected: false,
        }),
      ),
    );
    await evaluateAdminOperationalAlerts(deps("ops-activity", opsSnapshot()));
    const rows = await persistence.list({ recipientAdminUserId: ADMIN_A });
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.type, "participant_registered");
    assert.equal(rows[0]?.sourceEventId, "member-registered:member-1");
    assert.equal(await persistence.countByRecipient(ADMIN_B), 0);
  });

  it("keeps localization condition recovery and incomplete-evidence behavior", async () => {
    await evaluateAdminPricingConditions({
      listActiveAdminUserIds: async () => [ADMIN_A],
      persistence,
      incidentStore: resolveAdminOperationalIncidentStore(),
      createIncidentId: () => "price-1",
      now: () => "2026-12-25T00:00:00.000Z",
      nowMs: () => Date.parse("2027-01-01"),
      skipThrottle: true,
      readPricing: async () => ({
        revision: "11111111-1111-4111-8111-111111111111",
        status: "expired",
        policy: {
          model: "gemini-3.5-flash-lite",
          inputMicrosPerMillion: 300_000,
          generatedMicrosPerMillion: 2_500_000,
          sourceUrl: "https://ai.google.dev/gemini-api/docs/pricing",
          verifiedOn: "2026-12-24",
          verifyBy: "2027-01-01",
        },
      }),
    });
    assert.equal(await persistence.countByRecipient(ADMIN_A), 1);

    const skipped = await evaluateAdminPricingConditions({
      listActiveAdminUserIds: async () => [ADMIN_A],
      persistence,
      incidentStore: resolveAdminOperationalIncidentStore(),
      skipThrottle: true,
      readPricing: async () => {
        throw new Error("pricing store unavailable");
      },
    });
    assert.deepEqual(skipped.skipped, ["loc:pricing"]);
    assert.equal(await persistence.countByRecipient(ADMIN_A), 1);

    await evaluateAdminPricingConditions({
      listActiveAdminUserIds: async () => [ADMIN_A],
      persistence,
      incidentStore: resolveAdminOperationalIncidentStore(),
      createIncidentId: () => "price-clear",
      skipThrottle: true,
      nowMs: () => Date.parse("2026-12-25"),
      readPricing: async () => ({
        revision: "11111111-1111-4111-8111-111111111111",
        status: "current",
        policy: {
          model: "gemini-3.5-flash-lite",
          inputMicrosPerMillion: 300_000,
          generatedMicrosPerMillion: 2_500_000,
          sourceUrl: "https://ai.google.dev/gemini-api/docs/pricing",
          verifiedOn: "2026-12-24",
          verifyBy: "2027-06-01",
        },
      }),
    });
    assert.equal(await persistence.countByRecipient(ADMIN_A), 0);

    const plan: LocalizationSynchronizationPlan = {
      checkedAt: "2026-12-25T12:00:00.000Z",
      health: "attention",
      source: { basis: "api_packaged_english", revision: "src", scope: "public_and_participant" },
      parity: { checkout: "match", deployment: "unverified" },
      languages: [
        {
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
              current: 8,
              missing: 2,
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
        },
      ],
    };
    await evaluateAdminLocalizationConditions(plan, {
      listActiveAdminUserIds: async () => [ADMIN_A],
      persistence,
      incidentStore: resolveAdminOperationalIncidentStore(),
      createIncidentId: () => "ui-1",
    });
    assert.equal(await persistence.countByRecipient(ADMIN_A), 1);

    const incomplete = await evaluateAdminLocalizationConditions(
      {
        ...plan,
        languages: [
          {
            ...plan.languages[0]!,
            catalog: { ...plan.languages[0]!.catalog, counts: null },
          },
        ],
      },
      {
        listActiveAdminUserIds: async () => [ADMIN_A],
        persistence,
        incidentStore: resolveAdminOperationalIncidentStore(),
      },
    );
    assert.deepEqual(incomplete.skipped, ["loc:ui-issues"]);
    assert.equal(await persistence.countByRecipient(ADMIN_A), 1);
  });
});
