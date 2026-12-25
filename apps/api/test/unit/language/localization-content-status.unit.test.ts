import assert from "node:assert/strict";
import { it } from "node:test";

import type { LanguageActivationJobRecord, LanguageRegistryRecord } from "@hu/types";
import type { Request, Response } from "express";

import {
  AdministrationForbiddenError,
  AdministrationUnauthorizedError,
} from "../../../src/modules/administration/administration.errors.js";
import { setAuthUserLookupOverrideForTests } from "../../../src/modules/auth/auth-active-account-gate.js";
import { createAccessToken } from "../../../src/modules/auth/auth-tokens.js";
import { emptyPendingDomains } from "../../../src/modules/language/language-localization-activation/language-activation-job.domains.js";
import adminLanguagesRouter from "../../../src/modules/language/language-registry/admin-languages.routes.js";
import {
  listPersistedLanguageRegistry,
  resetLanguageRegistryStoreForTests,
  setLanguageRegistryForceMemoryForTests,
} from "../../../src/modules/language/language-registry/language-registry.repository.js";
import { setLanguageRegistryAdminAssertOverrideForTests } from "../../../src/modules/language/language-registry/language-registry.service.js";
import { createLocalizationContentStatusReader } from "../../../src/modules/language/localization-content-status.service.js";
import type {
  ContentStatusIdentity,
  ContentStatusLive,
  ContentStatusReader,
} from "../../../src/modules/language/localization-content-status.types.js";

const now = "2026-12-25T02:34:58.138Z";
const registry = (locale: string): LanguageRegistryRecord => ({
  languageId: `id-${locale}`,
  locale,
  languageCode: locale,
  englishName: locale,
  nativeName: locale,
  textDirection: "ltr",
  enabled: true,
  uiTranslationStatus: "complete",
  fallbackLocale: "en",
  contentTranslationEnabled: true,
  searchEnabled: true,
  seoIndexingEnabled: false,
  pwaPersistedReadingEnabled: false,
  aliases: [],
  providerMappings: {},
  createdAt: now,
  updatedAt: now,
});
const id = (sourceId: string, kind = "blog_post"): ContentStatusIdentity => ({ kind, sourceId });
const emptyReader: ContentStatusReader = {
  listSources: async () => ({ items: [], nextCursor: null }),
  listObserved: async () => ({ items: [], nextCursor: null }),
  inspect: async () => {
    throw new Error("unexpected inspection");
  },
};
const readyDomains = emptyPendingDomains();
const running: LanguageActivationJobRecord = {
  jobId: "activation-1",
  generation: 1,
  languageId: "id-uk",
  locale: "uk",
  status: "running",
  domains: {
    ...readyDomains,
    brand: { ...readyDomains.brand, status: "ready" },
    terminology: { ...readyDomains.terminology, status: "ready" },
    webUi: { ...readyDomains.webUi, status: "ready", dataReady: true },
    controlledVocabulary: { ...readyDomains.controlledVocabulary, status: "ready" },
    ct: { ...readyDomains.ct, remainingWorkItems: 31 },
  },
  lastError: null,
  diagnosticSummary: null,
  createdAt: now,
  updatedAt: now,
  startedAt: now,
  completedAt: null,
  createdByParticipantId: null,
  searchEnabledSnapshot: true,
  seoIndexingEnabledSnapshot: false,
};

const setup = (
  overrides: Partial<Parameters<typeof createLocalizationContentStatusReader>[0]> = {},
) =>
  createLocalizationContentStatusReader({
    listLanguages: async (actor) => {
      if (actor !== "admin") throw new AdministrationForbiddenError();
      return [registry("uk"), registry("zh-Hant")];
    },
    activation: async (locale) => (locale === "uk" ? structuredClone(running) : null),
    readers: { ct: emptyReader, plp: emptyReader },
    now: () => Date.parse(now),
    ...overrides,
  });
const uk = { actorUserId: "admin", languageId: "id-uk" };

it("separates live CT/PLP gaps, current output, stale records, active jobs and unproven evidence", async () => {
  const live: Record<string, ContentStatusLive> = {
    satisfied: { state: "current", version: "v2", reason: "CURRENT" },
    edited: { state: "gap", version: "v2", reason: "MISSING" },
    removed: { state: "ineligible", version: null, reason: "SOURCE_REMOVED" },
    retry: { state: "potential", version: "v2", reason: "PREFLIGHT_REQUIRED" },
    active: { state: "gap", version: "v2", reason: "MISSING" },
    ambiguous: { state: "unknown", version: null, reason: "MISSING_SOURCE_VERSION" },
  };
  const ct: ContentStatusReader = {
    listSources: async () => ({ items: Object.keys(live).map((key) => id(key)), nextCursor: null }),
    listObserved: async () => ({
      items: Object.keys(live).map((key) => ({
        identity: id(key),
        version: key === "edited" ? "v1" : key === "ambiguous" ? null : "v2",
        state: key === "active" ? "running" : "failed",
        reason: "JOB_OBSERVED",
      })),
      nextCursor: null,
    }),
    inspect: async (locale, identity) => {
      assert.equal(locale, "uk");
      return live[identity.sourceId]!;
    },
  };
  const plp: ContentStatusReader = {
    ...emptyReader,
    listSources: async () => ({ items: [id("media", "civic_media_trusted")], nextCursor: null }),
    inspect: async () => ({
      state: "gap",
      version: "fingerprint",
      schemaVersion: "PLP.2",
      reason: "NO_SNAPSHOT",
    }),
  };
  const result = await setup({ readers: { ct, plp } })(uk);
  const entry = (sourceId: string, state: string) =>
    result.entries.find((item) => item.sourceId === sourceId && item.state === state);
  assert.equal(result.owners[0]?.historicalFailures, 5);
  assert.equal(result.owners[0]?.checked, 6);
  assert.equal(result.owners[0]?.current, 1);
  assert.equal(result.owners[0]?.gaps, 2);
  assert.equal(result.owners[0]?.measurement, "partial");
  assert.equal(result.owners[1]?.measurement, "complete");
  assert.ok(entry("satisfied", "satisfied"));
  assert.equal(entry("edited", "obsolete")?.version, "v1");
  assert.equal(entry("edited", "gap")?.version, "v2");
  assert.equal(entry("removed", "obsolete")?.reason, "SOURCE_REMOVED");
  assert.equal(entry("retry", "potential")?.recoveryCandidate, true);
  assert.ok(entry("active", "running"));
  assert.equal(entry("active", "gap")?.recoveryCandidate, undefined);
  assert.equal(entry("media", "gap")?.schemaVersion, "PLP.2");
  assert.equal(entry("media", "gap")?.reason, "NO_SNAPSHOT");
  assert.equal(entry("ambiguous", "unknown")?.reason, "MISSING_SOURCE_VERSION");
  assert.equal(result.activation.status, "running");
  assert.equal(result.activation.reconciliation, "requires_more_evidence");
  assert.ok(!JSON.stringify(result).includes('"remainingWorkItems"'));
});

it("marks recovery candidates from exact current gaps even when historical work spans later pages", async () => {
  const ct: ContentStatusReader = {
    listSources: async (_locale, cursor) => ({
      items: cursor ? [id("later-gap")] : [id("first-gap")],
      nextCursor: cursor ? null : "source-page-2",
    }),
    listObserved: async (_locale, cursor) => ({
      items: [{
        identity: id(cursor ? "old-b" : "old-a"),
        version: "v1",
        state: "failed",
        reason: "JOB_OBSERVED",
      }],
      nextCursor: cursor ? null : "work-page-2",
    }),
    inspect: async (_locale, identity) => ({
      state: identity.sourceId.endsWith("gap") ? "gap" : "current",
      version: "v2",
      reason: identity.sourceId.endsWith("gap") ? "ct_exact_stale_translation" : "CURRENT",
    }),
  };
  const reader = setup({ readers: { ct, plp: emptyReader } });
  const first = await reader(uk);
  assert.equal(first.entries.find((entry) => entry.sourceId === "first-gap" && entry.state === "gap")?.recoveryCandidate, true);
  assert.ok(first.nextCursor);
  const second = await reader({ ...uk, cursor: first.nextCursor });
  assert.equal(second.entries.find((entry) => entry.sourceId === "later-gap" && entry.state === "gap")?.recoveryCandidate, true);
});

it("marks later-page PLP gaps as recovery candidates without a complete historical work scan", async () => {
  const plp: ContentStatusReader = {
    listSources: async (_locale, cursor) => ({
      items: cursor
        ? [id("later-media", "civic_media_trusted")]
        : [id("first-media", "civic_media_trusted")],
      nextCursor: cursor ? null : "plp-source-page-2",
    }),
    listObserved: async (_locale, cursor) => ({
      items: [{
        identity: id(cursor ? "old-plp-b" : "old-plp-a", "civic_media_trusted"),
        version: "old",
        state: "failed",
        reason: "JOB_OBSERVED",
      }],
      nextCursor: cursor ? null : "plp-work-page-2",
    }),
    inspect: async () => ({
      state: "gap",
      version: "fingerprint",
      schemaVersion: "PLP.2",
      reason: "NO_SNAPSHOT",
    }),
    hasActiveWork: async (_locale, identity) => identity.sourceId === "busy-media",
  };
  const reader = setup({ readers: { ct: emptyReader, plp } });
  const first = await reader(uk);
  assert.equal(first.entries.find((entry) => entry.sourceId === "first-media")?.recoveryCandidate, true);
  assert.ok(first.nextCursor);
  const second = await reader({ ...uk, cursor: first.nextCursor });
  assert.equal(second.entries.find((entry) => entry.sourceId === "later-media")?.recoveryCandidate, true);
});

it("does not mark a recovery candidate when exact active work exists for that identity", async () => {
  const ct: ContentStatusReader = {
    listSources: async () => ({ items: [id("busy"), id("quiet")], nextCursor: null }),
    listObserved: async () => ({ items: [], nextCursor: "more-history" }),
    inspect: async () => ({ state: "gap", version: "v2", reason: "ct_exact_invalid_translation" }),
    hasActiveWork: async (_locale, identity) => identity.sourceId === "busy",
  };
  const result = await setup({ readers: { ct, plp: emptyReader } })(uk);
  assert.equal(result.entries.find((entry) => entry.sourceId === "busy")?.recoveryCandidate, undefined);
  assert.equal(result.entries.find((entry) => entry.sourceId === "quiet")?.recoveryCandidate, true);
});

it("bounds scans, isolates cursors and locale, caches fresh reads after authorization, and never treats the last page as a census", async () => {
  const calls: Array<[string, string | null, number]> = [];
  let time = Date.parse(now);
  const scan = setup({
    now: () => time,
    readers: {
      ct: {
        ...emptyReader,
        listSources: async (locale, cursor, limit) => {
          calls.push([locale, cursor, limit]);
          return { items: [], nextCursor: cursor ? null : "page2" };
        },
      },
      plp: emptyReader,
    },
  });
  const first = await scan(uk);
  assert.equal(first.owners[0]?.measurement, "partial");
  assert.ok(first.nextCursor);
  assert.equal(await scan(uk), first);
  await assert.rejects(scan({ ...uk, actorUserId: "member" }), AdministrationForbiddenError);
  await assert.rejects(
    scan({ ...uk, languageId: "id-zh-Hant", cursor: first.nextCursor }),
    /Invalid content localization cursor/,
  );
  await assert.rejects(scan({ ...uk, cursor: "garbage" }), /Invalid content localization cursor/);
  const last = await scan({ ...uk, cursor: first.nextCursor });
  assert.equal(last.owners[0]?.measurement, "partial");
  assert.equal(last.nextCursor, null);
  await scan({ ...uk, refresh: "1" });
  time = Date.parse(first.expiresAt) + 1;
  assert.notEqual((await scan(uk)).checkedAt, first.checkedAt);
  await scan({ ...uk, languageId: "id-zh-Hant" });
  assert.deepEqual(calls, [
    ["uk", null, 12],
    ["uk", "page2", 12],
    ["uk", null, 12],
    ["uk", null, 12],
    ["zh-Hant", null, 12],
  ]);
});

it("screens only status-only candidates with complete, quiet evidence and ready non-content domains", async () => {
  assert.equal((await setup()(uk)).activation.reconciliation, "candidate");
  const partial = {
    ...emptyReader,
    listSources: async () => ({ items: [], nextCursor: null, unmeasured: ["UNSUPPORTED_SCOPE"] }),
  };
  assert.equal(
    (await setup({ readers: { ct: partial, plp: emptyReader } })(uk)).activation.reconciliation,
    "requires_more_evidence",
  );
  const broken = {
    ...emptyReader,
    listObserved: async () => {
      throw new Error("private diagnostic");
    },
  };
  const result = await setup({ readers: { ct: broken, plp: emptyReader } })(uk);
  assert.equal(result.activation.reconciliation, "requires_more_evidence");
  assert.deepEqual(result.owners[0]?.unmeasured, ["WORK_HISTORY_UNAVAILABLE"]);
  assert.ok(!JSON.stringify(result).includes("private diagnostic"));
  assert.equal(running.status, "running");
});

it("requires administrator authorization and checks persisted registry without seeding", async (t) => {
  setLanguageRegistryForceMemoryForTests(true);
  setAuthUserLookupOverrideForTests(async () => null);
  setLanguageRegistryAdminAssertOverrideForTests(async (actor) => {
    if (actor === "member") throw new AdministrationForbiddenError();
    if (actor !== "admin") throw new AdministrationUnauthorizedError();
    return { userId: actor, participantId: "test-admin" };
  });
  t.after(() => {
    resetLanguageRegistryStoreForTests();
    setLanguageRegistryForceMemoryForTests(false);
    setLanguageRegistryAdminAssertOverrideForTests(null);
    setAuthUserLookupOverrideForTests(null);
  });
  const request = (role?: "member" | "admin") =>
    new Promise<[number, string | undefined]>((resolve, reject) => {
      const url = "/missing/content-localization-status";
      const token =
        role &&
        createAccessToken({
          sub: role,
          memberId: role,
          role,
          displayName: role,
          email: `${role}@example.test`,
        });
      const req = {
        method: "GET",
        url,
        path: url,
        query: {},
        headers: token ? { authorization: `Bearer ${token}` } : {},
      } as Request;
      let status = 200;
      let cacheControl: string | undefined;
      const res = {
        status(code: number) {
          status = code;
          return this;
        },
        set(_key: string, value: string) {
          cacheControl = value;
          return this;
        },
        json() {
          resolve([status, cacheControl]);
          return this;
        },
      } as Response;
      adminLanguagesRouter(req, res, (error?: unknown) =>
        reject(error ?? new Error("Route not handled")),
      );
    });
  assert.equal((await request())[0], 401);
  assert.equal((await request("member"))[0], 403);
  assert.deepEqual(await request("admin"), [404, "private, no-store"]);
  assert.deepEqual(await listPersistedLanguageRegistry(), []);
});
