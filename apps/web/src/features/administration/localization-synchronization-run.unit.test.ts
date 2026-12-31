import assert from "node:assert/strict";
import { it } from "node:test";

import type {
  LocalizationLanguagePlan,
  LocalizationPreparedPublicationResult,
  LocalizationSynchronizationPlan,
} from "@hu/types";

import { ApiRequestError } from "../../lib/api-client";
import {
  runPreparedLocalization,
  summarizeLocalization,
  type LocalizationRun,
} from "./localization-synchronization-run";

function language(
  locale: string,
  condition: "eligible" | "published" | "blocked" | "no_evidence" = "eligible",
  keys = 7,
): LocalizationLanguagePlan {
  return {
    languageId: `${locale}-id`,
    locale,
    englishName: locale,
    health: condition === "published" ? "up_to_date" : "attention",
    catalog: {
      publication: "published",
      packaged: "available",
      publishedRevision: condition === "published" ? 5 : 4,
      publishedUpdatedAt: null,
      counts: {
        required: 100,
        current: 100 - keys,
        missing: condition === "published" ? 0 : keys,
        stale: 0,
        unverified: 0,
        invalid: 0,
        packagedCandidates: 0,
        readyToPublish: 0,
      },
      ...(condition === "no_evidence"
        ? {}
        : {
            preparedPublication: {
              evidenceRevision: `${locale}-verified-future-batch`,
              eligibleCount: condition === "eligible" ? keys : 0,
              reviewCount: condition === "blocked" ? keys : 0,
              alreadyPublishedCount: condition === "published" ? keys : 0,
              totalKeyCount: keys,
              blockers: condition === "blocked" ? ["Activation is still working."] : [],
              planToken: condition === "eligible" ? `opaque-${locale}-token` : null,
              translationProviderCalls: 0,
            },
          }),
    },
    activation: { status: "not_recorded", updatedAt: null, lastRecordedContentWork: null },
    searchEnabled: true,
    content: { status: "not_checked", coverage: [] },
    issues: [],
  };
}

function plan(...languages: LocalizationLanguagePlan[]): LocalizationSynchronizationPlan {
  return {
    checkedAt: "2026-03-01T10:00:00Z",
    health: languages.every(({ health }) => health === "up_to_date") ? "up_to_date" : "attention",
    source: { basis: "api_packaged_english", revision: "source", scope: "public_and_participant" },
    parity: { checkout: "unavailable", deployment: "unverified" },
    languages,
  };
}

function publication(locale: string, keys = 7): LocalizationPreparedPublicationResult {
  return {
    locale,
    previousRevision: 4,
    publishedRevision: 5,
    publishedKeyCount: keys,
    publishedAt: "2026-03-01T10:01:00Z",
    reviewCount: 0,
    translationProviderCalls: 0,
  };
}

const noProgress = () => {};
const shouldContinue = () => true;

it("reports measured coverage separately from ready-to-publish counts, missing data, and review", () => {
  const unknown = language("pt", "no_evidence");
  const summary = summarizeLocalization(
    plan(
      language("de"),
      language("ar", "blocked"),
      language("es", "published"),
      language("it", "no_evidence"),
      { ...unknown, catalog: { ...unknown.catalog, counts: null } },
    ),
  );
  assert.equal(summary.missing, 21);
  assert.equal(summary.unmeasured, 1);
  assert.equal(summary.eligible, 7);
  assert.equal(summary.eligibleLocales, 1);
  assert.equal(summary.blockedLocales, 2);
  assert.equal(summary.reviewLocales, 1);
  assert.equal(summary.needsFollowUp, true);
});

it("publishes eligible future batches sequentially, skipping synchronized and blocked locales", async () => {
  const de = language("de", "eligible", 8);
  const fr = language("fr", "eligible", 3);
  const es = language("es", "published");
  const ar = language("ar", "blocked");
  const calls: string[] = [];
  const snapshots: LocalizationRun[] = [];
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const running = runPreparedLocalization({
    plan: plan(de, es, ar, fr),
    publish: async (id, token) => {
      calls.push(id);
      if (id === de.languageId) {
        assert.equal(token, de.catalog.preparedPublication?.planToken);
        await held;
        return publication("de", 8);
      }
      assert.equal(token, fr.catalog.preparedPublication?.planToken);
      return publication("fr", 3);
    },
    refresh: async () => plan(language("de", "published"), es, ar, language("fr", "published")),
    onProgress: (run) => snapshots.push(run),
    shouldContinue,
  });
  assert.deepEqual(calls, ["de-id"]);
  assert.deepEqual(
    snapshots.at(-1)?.rows.map(({ state }) => state),
    ["publishing", "skipped", "blocked", "queued"],
  );
  release();
  const outcome = await running;
  assert.deepEqual(calls, ["de-id", "fr-id"]);
  assert.deepEqual(
    outcome.rows.map(({ state }) => state),
    ["published", "skipped", "blocked", "published"],
  );
  assert.equal(outcome.refreshed, true);
  assert.equal(outcome.needsFollowUp, true);
  assert.deepEqual(
    snapshots[0]?.rows.map(({ state }) => state),
    ["queued", "skipped", "blocked", "queued"],
  );
  assert.ok(snapshots.some(({ phase }) => phase === "refreshing"));
});

it("confirms metadata-only publication with a new revision and validates actual operation counts", async () => {
  const withCounts = (
    row: LocalizationLanguagePlan,
    operationCounts: NonNullable<LocalizationPreparedPublicationResult["operationCounts"]>,
  ): LocalizationLanguagePlan => ({
    ...row,
    catalog: {
      ...row.catalog,
      preparedPublication: { ...row.catalog.preparedPublication!, operationCounts },
    },
  });
  const confirmation = { inserted: 0, confirmed: 1, replaced: 0 };
  const mixed = { inserted: 1, confirmed: 1, replaced: 1 };
  const confirmedOnly = withCounts(language("ar", "eligible", 1), confirmation);
  const mixedOperations = withCounts(language("fr", "eligible", 3), mixed);
  const refresh = async () => plan(language("ar", "published"), language("fr", "published"));
  const outcome = await runPreparedLocalization({
    plan: plan(confirmedOnly, mixedOperations),
    publish: async (id) =>
      id === confirmedOnly.languageId
        ? { ...publication("ar", 1), operationCounts: confirmation }
        : { ...publication("fr", 3), operationCounts: mixed },
    refresh,
    onProgress: noProgress,
    shouldContinue,
  });
  assert.deepEqual(outcome.rows.map(({ state }) => state), ["published", "published"]);
  const [ar, fr] = outcome.rows;
  assert.equal(ar?.state === "published" && ar.publication.publishedRevision, 5);
  assert.deepEqual(fr?.state === "published" && fr.publication.operationCounts, mixed);
  assert.equal(outcome.needsFollowUp, false);

  for (const [result, expected] of [
    [{ ...publication("ar", 1), operationCounts: { ...confirmation, confirmed: 2 } }, "failed"],
    [{ ...publication("ar", 1), operationCounts: { ...confirmation, confirmed: 0, replaced: 1 } }, "failed"],
    [{ ...publication("ar", 1), operationCounts: { ...confirmation, inserted: -1, replaced: 1 } }, "failed"],
    [{ ...publication("ar", 1), operationCounts: { ...confirmation, inserted: 0.5, confirmed: 0.5 } }, "failed"],
    [{ ...publication("ar", 1), operationCounts: confirmation, publishedRevision: 4 }, "failed"],
    [publication("ar", 1), "published"], // Legacy response: only the total is known.
  ] as const) {
    const invalid = await runPreparedLocalization({
      plan: plan(confirmedOnly),
      publish: async () => result,
      refresh,
      onProgress: noProgress,
      shouldContinue,
    });
    assert.equal(invalid.rows[0]?.state, expected, JSON.stringify(result));
  }
});

it("continues after partial failure and a fresh retry never submits a successful locale again", async () => {
  const initial = plan(language("de"), language("fr"), language("he"));
  const refreshed = plan(language("de", "published"), language("fr"), language("he", "published"));
  const calls: string[] = [];
  const first = await runPreparedLocalization({
    plan: initial,
    publish: async (id) => {
      calls.push(id);
      if (id === "fr-id") throw new ApiRequestError("Write could not be confirmed", 503);
      return publication(id.slice(0, 2));
    },
    refresh: async () => refreshed,
    onProgress: noProgress,
    shouldContinue,
  });
  assert.deepEqual(
    first.rows.map(({ state }) => state),
    ["published", "failed", "published"],
  );
  assert.equal(first.needsFollowUp, true);
  const retry = await runPreparedLocalization({
    plan: refreshed,
    publish: async (id) => {
      calls.push(id);
      return publication("fr");
    },
    refresh: async () =>
      plan(language("de", "published"), language("fr", "published"), language("he", "published")),
    onProgress: noProgress,
    shouldContinue,
  });
  assert.deepEqual(calls, ["de-id", "fr-id", "he-id", "fr-id"]);
  assert.deepEqual(
    retry.rows.map(({ state }) => state),
    ["skipped", "published", "skipped"],
  );
  assert.equal(retry.needsFollowUp, false);
});

it("does not claim complete success for a changed plan, uncertain write, or failed refresh", async () => {
  const initial = plan(language("ar"), language("de"), language("es"));
  const result = await runPreparedLocalization({
    plan: initial,
    publish: async (id) => {
      if (id === "ar-id") throw new ApiRequestError("Source or revision changed", 409);
      if (id === "de-id") return { ...publication("de"), publishedRevision: 10 };
      return publication("es");
    },
    refresh: async () => {
      throw new Error("Unreachable");
    },
    onProgress: noProgress,
    shouldContinue,
  });
  assert.deepEqual(
    result.rows.map(({ state }) => state),
    ["conflict", "failed", "published"],
  );
  assert.equal(result.phase, "finished");
  assert.equal(result.refreshed, false);
  assert.equal(result.needsFollowUp, true);
});

it("stops scheduling mutations when authorization is lost", async () => {
  for (const status of [401, 403]) {
    const calls: string[] = [];
    const result = await runPreparedLocalization({
      plan: plan(language("de"), language("fr")),
      publish: async (id) => {
        calls.push(id);
        throw new ApiRequestError("Authorization required", status);
      },
      refresh: async () => {
        throw new Error("Authorization required");
      },
      onProgress: noProgress,
      shouldContinue,
    });
    assert.deepEqual(calls, ["de-id"]);
    assert.deepEqual(
      result.rows.map(({ state }) => state),
      ["failed", "not_attempted"],
    );
    assert.equal(result.needsFollowUp, true);
  }
});

it("lets an in-flight write finish but dispatches no more requests if the page closes", async () => {
  let pageOpen = true;
  const result = await runPreparedLocalization({
    plan: plan(language("de"), language("fr")),
    publish: async (id) => {
      assert.equal(id, "de-id");
      pageOpen = false;
      return publication("de");
    },
    refresh: async () => assert.fail("Closing the page must stop background dispatch"),
    onProgress: noProgress,
    shouldContinue: () => pageOpen,
  });
  assert.deepEqual(
    result.rows.map(({ state }) => state),
    ["published", "not_attempted"],
  );
  assert.equal(result.needsFollowUp, true);
});

it("continues through remaining approved batches after a fresh revision check", async () => {
  const withBatch = (
    keys: number,
    revision: number,
    token: string,
    remainingApprovedCount: number,
  ): LocalizationLanguagePlan => {
    const row = language("uk", "eligible", keys);
    return {
      ...row,
      catalog: {
        ...row.catalog,
        publishedRevision: revision,
        preparedPublication: {
          ...row.catalog.preparedPublication!,
          planToken: token,
          remainingApprovedCount,
        },
      },
    };
  };
  const first = withBatch(40, 4, "opaque-uk-token", 50);
  const second = withBatch(40, 5, "opaque-uk-token-2", 10);
  const third = withBatch(10, 6, "opaque-uk-token-3", 0);
  const calls: string[] = [];
  const refreshes = [
    plan(second),
    plan(third),
    plan(language("uk", "published")),
  ];
  const outcome = await runPreparedLocalization({
    plan: plan(first),
    publish: async (_id, token) => {
      calls.push(token);
      const keys = token === "opaque-uk-token-3" ? 10 : 40;
      const previousRevision = token === "opaque-uk-token" ? 4 : token === "opaque-uk-token-2" ? 5 : 6;
      return {
        ...publication("uk", keys),
        previousRevision,
        publishedRevision: previousRevision + 1,
      };
    },
    refresh: async () => refreshes.shift() ?? plan(language("uk", "published")),
    onProgress: noProgress,
    shouldContinue,
  });
  assert.deepEqual(calls, ["opaque-uk-token", "opaque-uk-token-2", "opaque-uk-token-3"]);
  assert.equal(outcome.completedKeys, 90);
  assert.equal(outcome.remainingApproved, 0);
  assert.equal(outcome.rows[0]?.state, "published");
});

it("keeps the existing individual publication path scoped to its explicit locale", async () => {
  const initial = plan(language("de"), language("fr"));
  const result = await runPreparedLocalization({
    plan: initial,
    languageId: "fr-id",
    publish: async (id) => {
      assert.equal(id, "fr-id");
      return publication("fr");
    },
    refresh: async () => plan(language("de"), language("fr", "published")),
    onProgress: noProgress,
    shouldContinue,
  });
  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0]?.state, "published");
  assert.equal(result.needsFollowUp, true);
});
