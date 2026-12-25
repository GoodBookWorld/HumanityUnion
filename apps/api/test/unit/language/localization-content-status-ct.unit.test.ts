import assert from "node:assert/strict";
import { test } from "node:test";
import { CONTENT_TRANSLATION_WARM_REQUESTED } from "@hu/types";

import {
  ctContentStatusReader,
  projectCtStatusObservation,
} from "../../../src/modules/language/localization-content-status-ct.js";

const row: Parameters<typeof projectCtStatusObservation>[0] = {
  eventId: "ct-test-id",
  aggregateId: "blog_post::post-1",
  status: "failed",
  createdAt: "2026-12-01T00:00:00.000Z",
};
const identity = { kind: "blog_post", sourceId: "post-1" };

function envelope(targetLocales?: string[], sourceVersion?: string) {
  return JSON.stringify({
    payload: {
      commandName: CONTENT_TRANSLATION_WARM_REQUESTED,
      sourceKind: identity.kind,
      sourceRecordId: identity.sourceId,
      targetLocales,
      sourceVersion,
    },
  });
}

function failureMetadata(extra: Record<string, unknown> = {}) {
  return `CT_FAIL_META_V1:${JSON.stringify({
    schema: "content_translation_failure_meta_v1",
    sourceKind: identity.kind,
    sourceRecordId: identity.sourceId,
    sourceVersion: "v-attempted",
    targetLocale: "uk",
    failureReasonCode: "internal diagnostic must not be surfaced",
    ...extra,
  })}`;
}

test("CT structured failures use the attempted version and only explicit locale evidence", () => {
  const failure = {
    ...row,
    envelope: envelope(undefined, "v-queued"),
    lastError: failureMetadata({ localeFailures: [{ targetLocale: "fr" }] }),
  };
  const expected = { identity, version: "v-attempted", state: "failed", reason: "ct_outbox_failed" };
  assert.deepEqual(projectCtStatusObservation(failure, "uk", false), expected);
  assert.deepEqual(projectCtStatusObservation(failure, "fr", false), expected);
  assert.equal(projectCtStatusObservation(failure, "ka", false), null);
});

test("CT broad, malformed, and unversioned failures do not get exact attribution", () => {
  for (const broad of [
    { ...row, envelope: envelope(["uk", "fr"], "v-queued"), lastError: "provider detail" },
    { ...row, envelope: envelope(), lastError: failureMetadata({ targetLocale: null }) },
    { ...row, envelope: envelope(["uk"], "v-queued"), lastError: "CT_FAIL_META_V1:{" },
    { ...row, aggregateId: "blog_post::other", lastError: failureMetadata() },
  ]) {
    assert.deepEqual(projectCtStatusObservation(broad, "uk", false), {
      identity: null, version: null, state: "failed", reason: "ct_work_locale_or_identity_unproven",
    });
  }
  assert.deepEqual(projectCtStatusObservation({
    ...row, envelope: envelope(["uk"], "v-queued"), lastError: failureMetadata({ sourceVersion: null }),
  }, "uk", false), {
    identity, version: null, state: "failed", reason: "ct_work_version_unproven",
  });
});

test("Single-target legacy failure can prove exact request ownership without exposing errors", () => {
  const failure = { ...row, envelope: envelope(["uk"], "v-queued"), lastError: "provider detail" };
  assert.deepEqual(projectCtStatusObservation(failure, "uk", false), {
    identity, version: "v-queued", state: "failed", reason: "ct_outbox_failed",
  });
  assert.equal(projectCtStatusObservation(failure, "fr", false), null);
});

test("Pending CT work is only running when it has a recent claim and is never attributed to a sibling locale", () => {
  const pending = { ...row, status: "pending" as const, envelope: envelope(["uk"], "v-queued") };
  assert.deepEqual(projectCtStatusObservation(pending, "uk", false), {
    identity, version: "v-queued", state: "pending", reason: "ct_outbox_pending",
  });
  assert.deepEqual(projectCtStatusObservation(pending, "uk", true), {
    identity, version: "v-queued", state: "running", reason: "ct_recent_processing_claim",
  });
  assert.equal(projectCtStatusObservation(pending, "fr", true), null);
  assert.equal(projectCtStatusObservation({ ...pending, envelope: envelope() }, "uk", true), "active_locale_unproven");
});

test("CT status without an existing Mongo connection is unmeasured", async () => {
  for (const reader of [ctContentStatusReader.listSources, ctContentStatusReader.listObserved]) {
    assert.deepEqual(await reader("uk", null, 12), {
      items: [], nextCursor: null, unmeasured: ["ct_mongo_unavailable"],
    });
  }
  assert.deepEqual(await ctContentStatusReader.inspect("uk", identity), {
    state: "unknown", version: null, reason: "ct_mongo_unavailable",
  });
});
