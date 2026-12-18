import assert from "node:assert/strict";
import { it } from "node:test";

import { NextIntlClientProvider } from "next-intl";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { ApiRequestError } from "../../lib/api-client";
import en from "../i18n/messages/en.json";
import { isPublicChoiceBallotModeStaleError } from "../initiative-collective-decision/api";
import { submitCandidateBallotAction } from "../public-choice-candidate/public-choice-candidate-ballot";
import { changePublishedInitiativeVotingMode, getPublishedInitiativeVotingMode } from "./api";
import { PublishedInitiativeVotingModeField } from "./components/PublishedInitiativeVotingModeField";
import { getPublishedVotingModeErrorKey } from "./initiative-voting-mode";

(globalThis as { React?: typeof React }).React = React;

it("does not display a mode or offer a change before the authorized snapshot arrives", () => {
  const html = renderToStaticMarkup(React.createElement(NextIntlClientProvider, {
    locale: "en",
    messages: en,
    timeZone: "UTC",
    children: React.createElement(PublishedInitiativeVotingModeField, {
      initiativeId: "election",
      refreshKey: "0",
      onSavingChange() {},
      onUpdated() {},
    }),
  }));
  const copy = en.initiativeExperience.publicChoice.votingMode;
  assert.ok(html.includes(copy.label));
  assert.ok(html.includes(en.common.loading));
  assert.ok(!html.includes(copy.single) && !html.includes(copy.multiple) && !html.includes(copy.change));
  assert.doesNotMatch(html, /<button|<select/);
});

it("uses the dedicated credentialed endpoint and sends confirmation with the snapshot revision", async (t) => {
  const calls: unknown[] = [];
  t.mock.method(globalThis, "fetch", async (input: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    calls.push({
      path: new URL(input).pathname,
      method,
      credentials: init?.credentials,
      body: init?.body && JSON.parse(String(init.body)),
    });
    const data = method === "GET"
      ? { ballotMode: "SELECT_ONE_CANDIDATE", ballotModeRevision: 0, editable: true }
      : { ballotMode: "SELECT_MULTIPLE_CANDIDATES", ballotModeRevision: 1, editable: true };
    return Response.json({ success: true, data });
  });

  const current = await getPublishedInitiativeVotingMode("election/a");
  assert.deepEqual(current, { ballotMode: "SELECT_ONE_CANDIDATE", ballotModeRevision: 0, editable: true });
  const updated = await changePublishedInitiativeVotingMode(
    "election/a", "SELECT_MULTIPLE_CANDIDATES", current.ballotModeRevision,
  );
  assert.deepEqual(updated, { ballotMode: "SELECT_MULTIPLE_CANDIDATES", ballotModeRevision: 1, editable: true });
  const path = "/api/v1/initiatives/election%2Fa/voting-mode";
  assert.deepEqual(calls, [
    { path, method: "GET", credentials: "include", body: undefined },
    {
      path, method: "PATCH", credentials: "include",
      body: { ballotMode: "SELECT_MULTIPLE_CANDIDATES", expectedBallotModeRevision: 0, confirmed: true },
    },
  ]);
});

it("propagates the public revision for every candidate action and does not replay a rejected request", async (t) => {
  const calls: Array<{ url: URL; method?: string; credentials?: RequestCredentials; body: BodyInit | null }> = [];
  t.mock.method(globalThis, "fetch", async (input: string, init?: RequestInit) => {
    calls.push({
      url: new URL(input),
      method: init?.method,
      credentials: init?.credentials,
      body: init?.body ?? null,
    });
    if (calls.length === 4) {
      return Response.json({
        success: false,
        message: "Ballot mode changed",
        meta: { code: "PUBLIC_CHOICE_BALLOT_MODE_STALE" },
      }, { status: 409 });
    }
    return Response.json({ success: true, data: null });
  });

  const decisionId = "decision/a";
  await submitCandidateBallotAction(decisionId, { kind: "select", candidateId: "candidate/b" }, 0);
  await submitCandidateBallotAction(decisionId, { kind: "remove", candidateId: "candidate/b" }, 1);
  await submitCandidateBallotAction(decisionId, { kind: "recall" }, 1);
  await assert.rejects(submitCandidateBallotAction(decisionId, { kind: "abstain" }, 1), isPublicChoiceBallotModeStaleError);

  const path = "/api/v1/initiative-collective-decisions/decision%2Fa/vote";
  assert.deepEqual(calls.map(({ url, method, credentials, body }) =>
    [url.pathname, url.search, method, credentials, body && JSON.parse(String(body))]), [
    [path, "?ballotModeRevision=0", "POST", "include", { choice: "candidate", candidateId: "candidate/b" }],
    [`${path}/candidates/candidate%2Fb`, "?ballotModeRevision=1", "DELETE", "include", null],
    [path, "?ballotModeRevision=1", "DELETE", "include", null],
    [path, "?ballotModeRevision=1", "POST", "include", { choice: "abstain" }],
  ]);
});

it("selects localized errors by the API error code, not the status or prose", () => {
  for (const [code, key] of Object.entries({
    PUBLIC_CHOICE_BALLOT_MODE_CONFLICT: "conflict",
    PUBLIC_CHOICE_BALLOT_MODE_CLOSED: "closed",
    PUBLIC_CHOICE_BALLOT_MODE_STALE: "stale",
    PUBLIC_CHOICE_BALLOT_MODE_CONFIRMATION_REQUIRED: "confirmationRequired",
  })) {
    assert.equal(getPublishedVotingModeErrorKey(new ApiRequestError("failure", 409, { code })), key);
  }
  assert.equal(getPublishedVotingModeErrorKey(new ApiRequestError("untyped conflict", 409)), "saveFailed");
  assert.equal(isPublicChoiceBallotModeStaleError(new ApiRequestError("stale", 409)), false);
});
