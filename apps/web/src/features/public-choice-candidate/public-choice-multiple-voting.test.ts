import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import type {
  InitiativeDecisionSelectMultipleAggregates,
  InitiativeDecisionVote,
  PublicChoiceCandidatePublicProjection,
} from "@hu/types";

import ar from "../i18n/messages/ar.json";
import en from "../i18n/messages/en.json";
import uk from "../i18n/messages/uk.json";
import zhHant from "../i18n/messages/zh-Hant.json";
import { getMyInitiativeDecisionVote } from "../initiative-collective-decision/api";
import { PublicChoiceElectionResultsBoard } from "./components/PublicChoiceElectionResultsBoard";
import { selectedPublicChoiceCandidateIds, submitCandidateBallotAction } from "./public-choice-candidate-ballot";
import {
  createZeroSelectOneAggregates,
  resolveCandidateElectionAggregates,
} from "./public-choice-election-result-surface";

const ballot = (choice: InitiativeDecisionVote["choice"], candidateIds?: string[]): InitiativeDecisionVote => ({
  voteId: "private-vote",
  decisionId: "decision/a",
  choice,
  candidateIds,
  transparencyCohort: "unverified",
  castAt: "2026-01-01",
  updatedAt: "2026-01-01",
  version: 1,
});

it("uses the credentialed private API and adopts its complete ballot or null after every action", async (t) => {
  const responses = [
    ballot("candidate", ["a/b", "c"]),
    ballot("candidate", ["a/b", "c", "extra-from-server"]),
    ballot("candidate", ["c", "extra-from-server"]),
    ballot("candidate", ["extra-from-server"]),
    null,
    ballot("abstain"),
    { ...ballot("candidate"), candidateId: "c" },
    null,
  ];
  const requests: { path: string; method: string; body: unknown; credentials?: string }[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init?: RequestInit) => {
    requests.push({
      path: url.slice(url.indexOf("/api/v1/")),
      method: init?.method ?? "GET",
      body: init?.body ? JSON.parse(String(init.body)) : null,
      credentials: init?.credentials,
    });
    assert.ok(responses.length);
    return Response.json({ success: true, data: responses.shift() });
  });

  const id = "decision/a";
  const selections = async (result: Promise<InitiativeDecisionVote | null>) =>
    [...selectedPublicChoiceCandidateIds(await result, true)];
  assert.deepEqual(await selections(getMyInitiativeDecisionVote(id)), ["a/b", "c"]);
  assert.deepEqual(await selections(submitCandidateBallotAction(id, { kind: "select", candidateId: "a/b" })),
    ["a/b", "c", "extra-from-server"]);
  assert.deepEqual(await selections(submitCandidateBallotAction(id, { kind: "remove", candidateId: "a/b" })),
    ["c", "extra-from-server"]);
  assert.deepEqual(await selections(submitCandidateBallotAction(id, { kind: "remove", candidateId: "c" })),
    ["extra-from-server"]);
  assert.equal(await submitCandidateBallotAction(id, { kind: "remove", candidateId: "extra-from-server" }), null);
  const abstention = await submitCandidateBallotAction(id, { kind: "abstain" });
  assert.equal(abstention?.choice, "abstain");
  assert.deepEqual([...selectedPublicChoiceCandidateIds(abstention, true)], []);
  const single = await submitCandidateBallotAction(id, { kind: "select", candidateId: "c" });
  assert.deepEqual([...selectedPublicChoiceCandidateIds(single, false)], ["c"]);
  assert.equal(await submitCandidateBallotAction(id, { kind: "recall", candidateId: "c" }), null);

  const base = "/api/v1/initiative-collective-decisions/decision%2Fa";
  assert.deepEqual(requests.map(({ path, method, body }) => [path, method, body]), [
    [`${base}/my-vote`, "GET", null],
    [`${base}/vote`, "POST", { choice: "candidate", candidateId: "a/b" }],
    [`${base}/vote/candidates/a%2Fb`, "DELETE", null],
    [`${base}/vote/candidates/c`, "DELETE", null],
    [`${base}/vote/candidates/extra-from-server`, "DELETE", null],
    [`${base}/vote`, "POST", { choice: "abstain" }],
    [`${base}/vote`, "POST", { choice: "candidate", candidateId: "c" }],
    [`${base}/vote`, "DELETE", null],
  ]);
  assert.ok(requests.every(({ credentials }) => credentials === "include"));
});

const aggregates: InitiativeDecisionSelectMultipleAggregates = {
  ...createZeroSelectOneAggregates(["a", "b", "c"]),
  ballotMode: "SELECT_MULTIPLE_CANDIDATES",
  candidates: ["a", "b", "c"].map((candidateId) => ({
    candidateId, count: 2, percentage: 200 / 3, rank: 1, isTie: true,
  })),
  totalCandidateSelections: 6,
  abstain: 1,
  abstainPercentage: 100 / 3,
  totalEffectiveVoters: 3,
  participationBreakdown: {
    visitors: 1, participants: 1, members: 1, totalEffectiveVoters: 3,
    visitorPercentage: 100 / 3, participantPercentage: 100 / 3, memberPercentage: 100 / 3,
  },
};

it("preserves server multi-candidate tallies and does not lose abstention-only totals on an empty ranking", () => {
  const mode = "SELECT_MULTIPLE_CANDIDATES";
  assert.equal(resolveCandidateElectionAggregates(mode, aggregates, ["a", "b", "c"]), aggregates);
  const abstentionOnly = { ...aggregates, candidates: [], totalCandidateSelections: 0 };
  const resolved = resolveCandidateElectionAggregates(mode, abstentionOnly, ["b", "a"]);
  assert.deepEqual(resolved.candidates.map((row) => [row.candidateId, row.count]), [["a", 0], ["b", 0]]);
  assert.equal(resolved.abstain, 1);
  assert.equal(resolved.totalEffectiveVoters, 3);
  assert.equal(resolved.participationBreakdown, aggregates.participationBreakdown);
  assert.equal(resolveCandidateElectionAggregates(mode, undefined, ["a"]).ballotMode, mode);
});

it("renders live multi results in EN/ar/uk/zh-Hant, with named meters and localized denominator copy", () => {
  const candidates = ["a", "b", "c"].map((candidateId) => ({
    candidateId, name: `Candidate ${candidateId}`,
  })) as PublicChoiceCandidatePublicProjection[];
  for (const [locale, messages] of Object.entries({ en, ar, uk, "zh-Hant": zhHant })) {
    const render = (children: ReactNode) => renderToStaticMarkup(createElement(NextIntlClientProvider, {
      locale, messages, timeZone: "UTC", children,
      onError: (error) => { throw error; },
    }));
    const html = render(createElement("main", { dir: locale === "ar" ? "rtl" : "ltr" },
      createElement(PublicChoiceElectionResultsBoard, {
        initiativeId: "initiative-1", candidates, aggregates, resultsLabel: "Live results",
        votingOpen: true, downloadAvailable: false, onDownload: () => {}, downloadBusy: false,
        showDisclaimer: false,
      })));
    const copy = messages.initiativeExperience.publicChoice.candidateBallot;
    assert.ok(html.includes(copy.percentageExplanation));
    assert.ok(html.includes(copy.totalSelections.slice(0, copy.totalSelections.indexOf("{"))));
    assert.ok(html.includes(messages.initiativeExperience.publicChoice.results.abstain));
    assert.equal((html.match(/role="meter"/g) ?? []).length, 3);
    assert.equal((html.match(/aria-valuenow="66.7"/g) ?? []).length, 3);
    assert.ok(html.includes(`aria-label="${copy.candidateShareAria.replace("{name}", "Candidate a")}"`));
    assert.ok(html.includes(`dir="${locale === "ar" ? "rtl" : "ltr"}"`));
    assert.doesNotMatch(html, /private-vote|candidateIds/);
  }
});

it("uses keyboard-operable controls with stable pressed names and an in-flight guard", () => {
  const overview = readFileSync(new URL("./components/PublicChoiceOverviewCandidateIntake.tsx", import.meta.url), "utf8");
  assert.match(overview, /<button\s+type="button"[\s\S]*aria-pressed=\{selected\}/);
  assert.match(overview, /aria-label=\{multiple\s*\?\s*t\("publicChoice.candidateBallot.supportCandidate"/);
  assert.match(overview, /aria-pressed=\{selectedAbstain\}/);
  assert.match(overview, /aria-describedby="pie-candidate-abstain-help"/);
  assert.match(overview, /actionInFlight\.current \|\| !votingOpen/);
  assert.match(overview, /actionInFlight\.current = true;[\s\S]*await submitCandidateBallotAction/);
  assert.match(overview, /setPrivateBallot\(\(current\) => current === ballot \? \{ \.\.\.ballot, vote \}/);
});
