/**
 * HU-LOCALIZATION-AUTO-07B.4B — extended Admin condition sources.
 */
import "./admin-condition-alerts-auto07b4b.setup.js";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import {
  detectAdminGoogleSitemapCondition,
  detectAdminSearchProviderCondition,
  detectAdminSeoConditions,
  detectAdminWebMemoryCondition,
  evaluateAdminInboxConditions,
  evaluateAdminOperationalAlerts,
  evaluateAdminSearchConditions,
  evaluateAdminSeoConditions,
  evaluateAdminWebMemoryCondition,
  parseTrustedWebSeoEvidence,
  resetAdminInboxConditionEvaluationForTests,
  resetAdminNotificationPersistenceResolverForTests,
  resetAdminOperationalAlertEvaluationForTests,
  resetAdminOperationalIncidentStoreForTests,
  resetAdminWebMemoryConditionEvaluationForTests,
  resetMemoryAdminNotificationPersistenceForTests,
  resolveAdminOperationalIncidentStore,
} from "../../../src/modules/admin-notifications/index.js";
import { createMemoryAdminNotificationPersistenceAdapter } from "../../../src/modules/admin-notifications/persistence/admin-notification-memory.persistence.js";
import type { SearchPerformanceConfig } from "../../../src/modules/seo-search-performance/search-performance.config.js";
import type { SearchPerformanceStore } from "../../../src/modules/seo-search-performance/search-performance.store.js";
import type {
  SearchProvider,
  SearchSyncStateRecord,
} from "../../../src/modules/seo-search-performance/search-performance.types.js";
import type { AdminWebMemorySnapshotResult } from "../../../src/modules/system-health/web-system-health.service.js";
import type { OperationalHealthSnapshot } from "../../../src/modules/admin-notifications/operational/evaluate-admin-operational-alerts.js";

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
const NOW = new Date("2026-12-25T12:00:00.000Z");
const GOOGLE_SITE = "https://humanity.example/";
const BING_SITE = "https://humanity.example/";

function deps(incidentId: string) {
  return {
    listActiveAdminUserIds: async () => [ADMIN_A, ADMIN_B],
    persistence,
    incidentStore: resolveAdminOperationalIncidentStore(),
    createIncidentId: () => incidentId,
    now: () => NOW.toISOString(),
  };
}

function configuredSearch(syncEnabled: boolean): SearchPerformanceConfig {
  return {
    syncEnabled,
    google: {
      configured: true,
      issues: [],
      config: {
        siteUrl: GOOGLE_SITE,
        clientEmail: "gsc@humanity.example.iam.gserviceaccount.com",
        privateKey: "-----BEGIN PRIVATE KEY-----\ntest\n-----END PRIVATE KEY-----",
      },
    },
    bing: {
      configured: true,
      issues: [],
      config: {
        siteUrl: BING_SITE,
        clientId: "bing-client",
        clientSecret: "bing-secret",
        refreshToken: "bing-refresh",
      },
    },
  };
}

function unconfiguredSearch(): SearchPerformanceConfig {
  return {
    syncEnabled: true,
    google: { configured: false, config: null, issues: ["SEO_GSC_SITE_URL is missing"] },
    bing: { configured: false, config: null, issues: ["SEO_BING_SITE_URL is missing"] },
  };
}

function syncState(
  provider: SearchProvider,
  overrides: Partial<SearchSyncStateRecord> = {},
): SearchSyncStateRecord {
  return {
    provider,
    siteUrl: provider === "google" ? GOOGLE_SITE : BING_SITE,
    lastAttemptAt: "2026-12-25T10:00:00.000Z",
    lastSuccessAt: "2026-12-25T10:00:00.000Z",
    lastFailureAt: null,
    lastError: null,
    consecutiveFailures: 0,
    lastDataDay: "2026-12-24",
    lastRunId: "run-1",
    snapshot: {
      collectedAt: "2026-12-25T10:00:00.000Z",
      expiresAt: "2027-03-25T10:00:00.000Z",
      topQueries: null,
      topPages: null,
      googlePeriodTotals: null,
      googleSitemaps: [
        {
          path: "https://humanity.example/sitemap.xml",
          type: "sitemap",
          isSitemapsIndex: false,
          isPending: false,
          lastSubmitted: "2026-12-24T00:00:00.000Z",
          lastDownloaded: "2026-12-25T00:00:00.000Z",
          errors: 0,
          warnings: 0,
          submittedUrls: 12,
        },
      ],
      bingCrawl: null,
    },
    lease: null,
    updatedAt: "2026-12-25T10:00:00.000Z",
    ...overrides,
  };
}

function memoryStore(states: Partial<Record<SearchProvider, SearchSyncStateRecord | null>>): SearchPerformanceStore {
  return {
    async getSyncState(provider) {
      return states[provider] ?? null;
    },
  } as SearchPerformanceStore;
}

function memorySnapshot(
  overrides: Partial<AdminWebMemorySnapshotResult["snapshot"]> & {
    available?: boolean;
    unavailableReason?: AdminWebMemorySnapshotResult["unavailableReason"];
  } = {},
): AdminWebMemorySnapshotResult {
  if (overrides.available === false) {
    return {
      renderTerminationReason: "UNKNOWN",
      available: false,
      unavailableReason: overrides.unavailableReason ?? "UNAVAILABLE",
      snapshot: null,
    };
  }
  const rss = overrides.rss ?? 500;
  const limitBytes = overrides.limitBytes === undefined ? 1000 : overrides.limitBytes;
  const pressure =
    overrides.pressure ??
    (limitBytes === null ? "unknown" : rss * 10 >= limitBytes * 9 ? "critical" : "below");
  return {
    renderTerminationReason: "UNKNOWN",
    available: true,
    unavailableReason: null,
    snapshot: {
      rss,
      heapUsed: 1,
      heapTotal: 2,
      external: 3,
      pid: 10,
      uptimeSeconds: 20,
      processStartedAt: NOW.toISOString(),
      instanceId: "web-1",
      limitBytes,
      pressure,
    },
  };
}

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

beforeEach(() => {
  resetAdminOperationalIncidentStoreForTests();
  resetMemoryAdminNotificationPersistenceForTests();
  resetAdminNotificationPersistenceResolverForTests();
  resetAdminInboxConditionEvaluationForTests();
  resetAdminOperationalAlertEvaluationForTests();
  resetAdminWebMemoryConditionEvaluationForTests();
});

afterEach(() => {
  resetAdminOperationalIncidentStoreForTests();
  resetMemoryAdminNotificationPersistenceForTests();
  resetAdminInboxConditionEvaluationForTests();
});

describe("AUTO-07B.4B Search conditions", () => {
  it("opens critical error, warning stale/not-configured, skips never-synced, and recovers fresh", async () => {
    const error = detectAdminSearchProviderCondition("search:google", "Google", true, {
      configured: true,
      status: "error",
    });
    assert.equal(error.conditions[0]?.severity, "critical");
    assert.equal(
      detectAdminSearchProviderCondition("search:google", "Google", true, {
        configured: true,
        status: "stale",
      }).conditions[0]?.severity,
      "warning",
    );
    assert.equal(
      detectAdminSearchProviderCondition("search:bing", "Bing", true, {
        configured: false,
        status: "not_configured",
      }).conditions[0]?.severity,
      "warning",
    );
    assert.deepEqual(
      detectAdminSearchProviderCondition("search:google", "Google", true, {
        configured: true,
        status: "never_synced",
      }).conditions,
      [],
    );

    await evaluateAdminSearchConditions({
      ...deps("search-1"),
      config: configuredSearch(true),
      store: memoryStore({
        google: syncState("google", {
          lastSuccessAt: "2026-12-20T10:00:00.000Z",
          lastFailureAt: "2026-12-25T11:00:00.000Z",
        }),
        bing: syncState("bing", { lastSuccessAt: null, lastFailureAt: null }),
      }),
      nowDate: NOW,
    });
    assert.equal(
      (await persistence.list({ recipientAdminUserId: ADMIN_A })).some(
        (row) => row.dedupeKey === "search:google" && row.severity === "critical",
      ),
      true,
    );
    assert.equal(
      (await persistence.list({ recipientAdminUserId: ADMIN_A })).some(
        (row) => row.dedupeKey === "search:bing",
      ),
      false,
    );

    await evaluateAdminSearchConditions({
      ...deps("search-1"),
      config: configuredSearch(true),
      store: memoryStore({
        google: syncState("google"),
        bing: syncState("bing"),
      }),
      nowDate: NOW,
    });
    assert.equal(
      (await persistence.list({ recipientAdminUserId: ADMIN_A })).some(
        (row) => row.dedupeKey === "search:google",
      ),
      false,
    );
  });

  it("recovers Search incidents when synchronization is disabled and preserves state when the store fails", async () => {
    await evaluateAdminSearchConditions({
      ...deps("search-keep"),
      config: unconfiguredSearch(),
      store: memoryStore({}),
      nowDate: NOW,
    });
    assert.equal(await persistence.countByRecipient(ADMIN_A), 2);

    const skipped = await evaluateAdminSearchConditions({
      ...deps("search-keep"),
      config: configuredSearch(true),
      store: {
        async getSyncState() {
          throw new Error("search store unavailable");
        },
      } as SearchPerformanceStore,
      nowDate: NOW,
    });
    assert.deepEqual(skipped.skipped.sort(), [
      "search:bing",
      "search:google",
      "search:google-sitemaps",
    ]);
    assert.equal(await persistence.countByRecipient(ADMIN_A), 2);

    await evaluateAdminSearchConditions({
      ...deps("search-keep"),
      config: configuredSearch(false),
      store: memoryStore({}),
      nowDate: NOW,
    });
    assert.equal(await persistence.countByRecipient(ADMIN_A), 0);
  });

  it("opens sitemap warnings only from a fresh unexpired snapshot with complete error evidence", async () => {
    const incomplete = detectAdminGoogleSitemapCondition({
      syncEnabled: true,
      now: NOW,
      evidence: {
        status: "fresh",
        snapshotExpiresAt: "2027-03-25T10:00:00.000Z",
        sitemaps: [
          {
            path: "https://humanity.example/sitemap.xml",
            type: "sitemap",
            isSitemapsIndex: false,
            isPending: false,
            lastSubmitted: null,
            lastDownloaded: null,
            errors: null,
            warnings: 0,
            submittedUrls: 1,
          },
        ],
      },
    });
    assert.equal(incomplete.evidence, "unavailable");

    const expired = detectAdminGoogleSitemapCondition({
      syncEnabled: true,
      now: NOW,
      evidence: {
        status: "fresh",
        snapshotExpiresAt: "2026-12-01T00:00:00.000Z",
        sitemaps: [],
      },
    });
    assert.equal(expired.evidence, "unavailable");

    await evaluateAdminSearchConditions({
      ...deps("map-1"),
      config: configuredSearch(true),
      store: memoryStore({
        google: syncState("google", {
          snapshot: {
            ...syncState("google").snapshot!,
            googleSitemaps: [
              {
                path: "https://humanity.example/sitemap.xml",
                type: "sitemap",
                isSitemapsIndex: false,
                isPending: false,
                lastSubmitted: null,
                lastDownloaded: null,
                errors: 2,
                warnings: 0,
                submittedUrls: 4,
              },
            ],
          },
        }),
        bing: syncState("bing"),
      }),
      nowDate: NOW,
    });
    const opened = (await persistence.list({ recipientAdminUserId: ADMIN_A })).find(
      (row) => row.dedupeKey === "search:google-sitemaps",
    );
    assert.equal(opened?.severity, "warning");
    assert.equal(opened?.targetHref, "/admin/seo?view=search-performance");

    await evaluateAdminSearchConditions({
      ...deps("map-1"),
      config: configuredSearch(true),
      store: memoryStore({
        google: syncState("google"),
        bing: syncState("bing"),
      }),
      nowDate: NOW,
    });
    assert.equal(
      (await persistence.list({ recipientAdminUserId: ADMIN_A })).some(
        (row) => row.dedupeKey === "search:google-sitemaps",
      ),
      false,
    );
  });

  it("opens search:bing on auth failure and recovers cleanly under Bing API key configuration", async () => {
    const base = configuredSearch(true);
    const apiKeyBingConfig: SearchPerformanceConfig = {
      ...base,
      bing: {
        configured: true,
        issues: [],
        config: {
          authMode: "api_key",
          siteUrl: BING_SITE,
          apiKey: "bing-api-key-operational-test",
        },
      },
    };

    await evaluateAdminSearchConditions({
      ...deps("bing-auth-1"),
      config: base,
      store: memoryStore({
        google: syncState("google"),
        bing: syncState("bing", {
          lastSuccessAt: "2026-12-23T10:00:00.000Z",
          lastFailureAt: "2026-12-25T10:00:00.000Z",
          lastError: {
            code: "auth_failed",
            message: "Bing Webmaster token refresh was rejected (HTTP 400).",
            at: "2026-12-25T10:00:00.000Z",
          },
          consecutiveFailures: 2,
        }),
      }),
      nowDate: NOW,
    });
    const opened = (await persistence.list({ recipientAdminUserId: ADMIN_A })).find(
      (row) => row.dedupeKey === "search:bing",
    );
    assert.equal(opened?.severity, "critical");

    const recoveredResult = await evaluateAdminSearchConditions({
      ...deps("bing-auth-1"),
      config: apiKeyBingConfig,
      store: memoryStore({
        google: syncState("google"),
        bing: syncState("bing"),
      }),
      nowDate: NOW,
    });
    assert.deepEqual(recoveredResult.recovered, ["search:bing"]);
    assert.equal(
      (await persistence.list({ recipientAdminUserId: ADMIN_A })).some(
        (row) => row.dedupeKey === "search:bing",
      ),
      false,
    );
  });
});

describe("AUTO-07B.4B WEB memory", () => {
  it("opens at the 90% boundary, recovers below, and skips unknown or unavailable evidence", async () => {
    assert.equal(detectAdminWebMemoryCondition(memorySnapshot({ rss: 899, limitBytes: 1000 })).conditions.length, 0);
    assert.equal(
      detectAdminWebMemoryCondition(memorySnapshot({ rss: 900, limitBytes: 1000 })).conditions[0]?.severity,
      "critical",
    );
    assert.equal(detectAdminWebMemoryCondition(memorySnapshot({ available: false })).evidence, "unavailable");
    assert.equal(
      detectAdminWebMemoryCondition(memorySnapshot({ limitBytes: null, pressure: "unknown" })).evidence,
      "unavailable",
    );

    await evaluateAdminWebMemoryCondition(memorySnapshot({ rss: 900, limitBytes: 1000 }), deps("mem-1"));
    assert.equal((await persistence.list({ recipientAdminUserId: ADMIN_A }))[0]?.dedupeKey, "web:memory");

    const skipped = await evaluateAdminWebMemoryCondition(
      memorySnapshot({ available: false }),
      deps("mem-1"),
    );
    assert.deepEqual(skipped.skipped, ["web:memory"]);
    assert.equal(await persistence.countByRecipient(ADMIN_A), 1);

    await evaluateAdminWebMemoryCondition(memorySnapshot({ rss: 899, limitBytes: 1000 }), deps("mem-1"));
    assert.equal(await persistence.countByRecipient(ADMIN_A), 0);
  });
});

describe("AUTO-07B.4B production SEO", () => {
  it("uses trusted WEB evidence, preserves beta indexing, and rejects malformed payloads", async () => {
    assert.equal(parseTrustedWebSeoEvidence({ siteOriginConfigured: true }), null);
    const production = detectAdminSeoConditions({
      platformMode: "production",
      evidence: {
        siteOriginConfigured: false,
        indexingAllowed: false,
        indexingMode: "staging",
      },
    });
    assert.equal(production.origin.conditions[0]?.severity, "critical");
    assert.equal(production.indexing.conditions[0]?.severity, "warning");

    const beta = detectAdminSeoConditions({
      platformMode: "production",
      evidence: {
        siteOriginConfigured: true,
        indexingAllowed: true,
        indexingMode: "beta",
      },
    });
    assert.deepEqual(beta.indexing.conditions, []);

    await evaluateAdminSeoConditions({
      ...deps("seo-1"),
      platformMode: "production",
      readEvidence: async () => ({
        siteOriginConfigured: false,
        indexingAllowed: true,
        indexingMode: "production",
      }),
    });
    assert.equal(
      (await persistence.list({ recipientAdminUserId: ADMIN_A })).some(
        (row) => row.dedupeKey === "seo:production-origin",
      ),
      true,
    );

    const skipped = await evaluateAdminSeoConditions({
      ...deps("seo-1"),
      platformMode: "production",
      readEvidence: async () => null,
    });
    assert.deepEqual(skipped.skipped.sort(), ["seo:production-indexing", "seo:production-origin"]);
    assert.equal(await persistence.countByRecipient(ADMIN_A), 1);

    await evaluateAdminSeoConditions({
      ...deps("seo-1"),
      platformMode: "beta",
    });
    assert.equal(await persistence.countByRecipient(ADMIN_A), 0);
  });
});

describe("AUTO-07B.4B lifecycle, escalation, and wiring", () => {
  it("deduplicates, re-notifies dismissed Admins on Search escalation, and reopens a new episode", async () => {
    await evaluateAdminSearchConditions({
      ...deps("esc-1"),
      config: configuredSearch(true),
      store: memoryStore({
        google: syncState("google", { lastSuccessAt: "2026-12-20T10:00:00.000Z" }),
        bing: syncState("bing"),
      }),
      nowDate: NOW,
    });
    const warning = (await persistence.list({ recipientAdminUserId: ADMIN_A })).find(
      (row) => row.dedupeKey === "search:google",
    )!;
    assert.equal(warning.severity, "warning");
    await persistence.deleteOwned({
      adminNotificationId: warning.adminNotificationId,
      recipientAdminUserId: ADMIN_A,
    });
    await evaluateAdminSearchConditions({
      ...deps("esc-1"),
      config: configuredSearch(true),
      store: memoryStore({
        google: syncState("google", { lastSuccessAt: "2026-12-20T10:00:00.000Z" }),
        bing: syncState("bing"),
      }),
      nowDate: NOW,
    });
    assert.equal(
      (await persistence.list({ recipientAdminUserId: ADMIN_A })).some(
        (row) => row.dedupeKey === "search:google",
      ),
      false,
    );

    await evaluateAdminSearchConditions({
      ...deps("esc-1"),
      config: configuredSearch(true),
      store: memoryStore({
        google: syncState("google", {
          lastSuccessAt: "2026-12-20T10:00:00.000Z",
          lastFailureAt: "2026-12-25T11:00:00.000Z",
        }),
        bing: syncState("bing"),
      }),
      nowDate: NOW,
    });
    assert.equal(
      (await persistence.list({ recipientAdminUserId: ADMIN_A })).find(
        (row) => row.dedupeKey === "search:google",
      )?.severity,
      "critical",
    );

    await evaluateAdminSearchConditions({
      ...deps("esc-clear"),
      config: configuredSearch(true),
      store: memoryStore({
        google: syncState("google"),
        bing: syncState("bing"),
      }),
      nowDate: NOW,
    });
    await evaluateAdminSearchConditions({
      ...deps("esc-2"),
      config: configuredSearch(true),
      store: memoryStore({
        google: syncState("google", {
          lastSuccessAt: "2026-12-20T10:00:00.000Z",
          lastFailureAt: "2026-12-25T11:00:00.000Z",
        }),
        bing: syncState("bing"),
      }),
      nowDate: NOW,
    });
    assert.equal(
      (await persistence.list({ recipientAdminUserId: ADMIN_A })).find(
        (row) => row.dedupeKey === "search:google",
      )?.sourceEventId,
      "search:google:esc-2",
    );
  });

  it("re-notifies dismissed Admins when an operational warning escalates to critical", async () => {
    await evaluateAdminOperationalAlerts({
      ...deps("ops-esc"),
      collectSnapshot: async () =>
        opsSnapshot({
          outboxDegradesApi: true,
          outboxSeverity: "warning",
        }),
    });
    const warning = (await persistence.list({ recipientAdminUserId: ADMIN_A }))[0]!;
    await persistence.deleteOwned({
      adminNotificationId: warning.adminNotificationId,
      recipientAdminUserId: ADMIN_A,
    });
    await evaluateAdminOperationalAlerts({
      ...deps("ops-esc"),
      collectSnapshot: async () =>
        opsSnapshot({
          outboxDegradesApi: true,
          outboxSeverity: "critical",
        }),
    });
    assert.equal(await persistence.countByRecipient(ADMIN_A), 1);
    assert.equal((await persistence.list({ recipientAdminUserId: ADMIN_A }))[0]?.severity, "critical");
  });

  it("keeps inbox evaluation consolidated, Diagnostics memory on the snapshot path, and provider-free", async () => {
    const header = readWeb("features/administration/components/AdminWorkspaceHeader.tsx");
    const routes = readApi("src/modules/admin-notifications/admin-notification.routes.ts");
    const search = readApi(
      "src/modules/admin-notifications/conditions/evaluate-admin-search-conditions.ts",
    );
    const seo = readApi("src/modules/admin-notifications/conditions/read-trusted-web-seo-evidence.ts");
    const snapshot = readApi("src/modules/system-health/web-system-health.routes.ts");
    const memory = readApi(
      "src/modules/admin-notifications/conditions/evaluate-admin-web-memory-condition.ts",
    );
    assert.match(header, /evaluateAdminInboxConditions/);
    assert.doesNotMatch(header, /evaluateAdminPricingConditions|evaluateAdminSearchConditions|setInterval/);
    assert.match(routes, /evaluate-admin-conditions/);
    assert.match(routes, /assertAdminForEvaluate/);
    assert.doesNotMatch(search, /googleapis|bing\.com|runSearchProviderSync/);
    assert.match(seo, /WEB_SYSTEM_HEALTH_TOKEN_HEADER/);
    assert.doesNotMatch(seo, /req\.body|siteOriginConfigured:/);
    assert.match(snapshot, /evaluateAdminWebMemoryCondition/);
    assert.doesNotMatch(memory, /readAdminWebMemorySnapshot|fetch\(/);

    await evaluateAdminInboxConditions({
      ...deps("inbox-1"),
      skipThrottle: true,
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
      config: configuredSearch(false),
      store: memoryStore({}),
      platformMode: "development",
    });
    assert.equal(await persistence.countByRecipient(ADMIN_A), 0);
  });
});
