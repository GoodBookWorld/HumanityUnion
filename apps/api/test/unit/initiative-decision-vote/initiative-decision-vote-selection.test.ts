import assert from "node:assert/strict";
import { it } from "node:test";

import {
  isPublicChoiceCandidateElectionBallot,
  resolvePublicChoiceBallotMode,
  validateVotePayloadForBallotMode,
} from "@hu/types";
import { toCanonicalEnvelope } from "../../../src/infrastructure/events/event-envelope.js";
import { createInitiativeDecisionVoteChangedEvent } from "../../../src/modules/initiative-decision-vote/initiative-decision-vote-changed.event.js";
import {
  projectCurrentCandidateBallot,
  resolveCandidateBallotTransition,
  resolveMultipleChoiceBallotTransition,
} from "../../../src/modules/initiative-decision-vote/initiative-decision-vote-selection.js";
import { validateCastInitiativeDecisionVoteInput } from "../../../src/modules/initiative-decision-vote/initiative-decision-vote.validators.js";
import {
  fromInitiativeDecisionVoteHistoryMongoDocument,
  toInitiativeDecisionVoteHistoryMongoDocument,
} from "../../../src/modules/initiative-decision-vote/persistence/initiative-decision-vote-history.mongo-document.js";
import {
  fromInitiativeDecisionVoteMongoDocument,
  toInitiativeDecisionVoteMongoDocument,
  toVoteResponse,
} from "../../../src/modules/initiative-decision-vote/persistence/initiative-decision-vote.mongo-document.js";
import { mapInitiativeDecisionVoteChangedToParticipantAction } from "../../../src/modules/participant-action/application/initiative-decision-vote-changed-to-participant-action.mapper.js";

it("keeps candidateIds private and accepts one candidate per candidate-mode request", () => {
  const multiple = "SELECT_MULTIPLE_CANDIDATES";
  assert.equal(resolvePublicChoiceBallotMode(multiple), multiple);
  assert.equal(isPublicChoiceCandidateElectionBallot(multiple), true);
  assert.equal(resolvePublicChoiceBallotMode(undefined), "SELECT_ONE_CANDIDATE");
  assert.equal(isPublicChoiceCandidateElectionBallot("SUPPORT_OPPOSE"), false);
  for (const mode of ["SELECT_ONE_CANDIDATE", multiple] as const) {
    assert.equal(validateVotePayloadForBallotMode(mode, { choice: "candidate", candidateId: "a" }).ok, true);
    assert.equal(validateVotePayloadForBallotMode(mode, { choice: "candidate" }).ok, false);
    assert.equal(validateVotePayloadForBallotMode(mode, { choice: "abstain" }).ok, true);
    assert.equal(validateVotePayloadForBallotMode(mode, { choice: "abstain", candidateId: "a" }).ok, false);
    assert.equal(validateVotePayloadForBallotMode(mode, { choice: "support" }).ok, false);
  }
  assert.throws(() => validateCastInitiativeDecisionVoteInput({
    choice: "candidate", candidateId: "a", candidateIds: ["a", "b"],
  }), /response-only/);
});

it("adds and removes independently; only explicit abstention leaves an abstain ballot", () => {
  const a = { choice: "candidate", candidateIds: ["a"] } as const;
  const existing = { ...a, candidateIds: [...a.candidateIds] };
  const ab = { choice: "candidate", candidateIds: ["a", "b"] } as const;
  assert.deepEqual(resolveMultipleChoiceBallotTransition(null, { kind: "add", candidateId: "a" }), {
    kind: "write", ballot: a,
  });
  assert.deepEqual(resolveMultipleChoiceBallotTransition(existing, { kind: "add", candidateId: "b" }), {
    kind: "write", ballot: ab,
  });
  assert.deepEqual(resolveMultipleChoiceBallotTransition(existing, { kind: "add", candidateId: "a" }), {
    kind: "unchanged",
  });
  const existingAB = { ...ab, candidateIds: [...ab.candidateIds] };
  assert.deepEqual(resolveMultipleChoiceBallotTransition(existingAB, { kind: "remove", candidateId: "b" }), {
    kind: "write", ballot: a,
  });
  assert.deepEqual(resolveMultipleChoiceBallotTransition(existing, { kind: "remove", candidateId: "a" }), {
    kind: "delete",
  });
  assert.deepEqual(resolveMultipleChoiceBallotTransition(existing, { kind: "remove", candidateId: "b" }), {
    kind: "unchanged",
  });

  const abstain = { choice: "abstain" } as const;
  assert.deepEqual(resolveMultipleChoiceBallotTransition(existingAB, { kind: "abstain" }), {
    kind: "write", ballot: abstain,
  });
  assert.deepEqual(resolveMultipleChoiceBallotTransition(abstain, { kind: "abstain" }), { kind: "unchanged" });
  assert.deepEqual(resolveMultipleChoiceBallotTransition(abstain, { kind: "remove", candidateId: "a" }), {
    kind: "unchanged",
  });
  assert.deepEqual(resolveMultipleChoiceBallotTransition(abstain, { kind: "add", candidateId: "a" }), {
    kind: "write", ballot: a,
  });
  assert.deepEqual(resolveMultipleChoiceBallotTransition(abstain, { kind: "recall" }), { kind: "delete" });
  assert.deepEqual(resolveMultipleChoiceBallotTransition(null, { kind: "recall" }), { kind: "unchanged" });
});

const changedAt = "2026-12-17T20:00:00.000Z";
const vote = {
  voteId: "vote",
  decisionId: "decision",
  initiativeId: "initiative",
  participantId: "participant",
  castAt: changedAt,
  updatedAt: changedAt,
  transparencyCohort: "unverified",
  version: 1,
  choice: "candidate",
} as const;

it("round-trips both Mongo ballot shapes without conflating them", () => {
  const scalar = toInitiativeDecisionVoteMongoDocument({ ...vote, candidateId: "a" });
  assert.equal("candidateIds" in scalar, false);
  const singleResponse = toVoteResponse(fromInitiativeDecisionVoteMongoDocument(scalar));
  assert.equal(singleResponse.candidateId, "a");
  assert.equal("candidateIds" in singleResponse, false);

  const multiple = toInitiativeDecisionVoteMongoDocument({ ...vote, candidateIds: ["a", "b"] });
  assert.equal("candidateId" in multiple, false);
  const multipleResponse = toVoteResponse(fromInitiativeDecisionVoteMongoDocument(multiple));
  assert.deepEqual(multipleResponse.candidateIds, ["a", "b"]);
  assert.throws(() => toInitiativeDecisionVoteMongoDocument({ ...vote, candidateIds: [] }), /invalid/);
  assert.throws(() => toInitiativeDecisionVoteMongoDocument({ ...vote, candidateIds: ["a", "a"] }), /invalid/);
  assert.throws(() => toInitiativeDecisionVoteMongoDocument({
    ...vote, candidateId: "a", candidateIds: ["b"],
  }), /invalid/);
});

it("uses either persisted shape after a switch without rewriting unchanged ballots", () => {
  const scalar = { ...vote, candidateId: "a" };
  const array = { ...vote, candidateIds: ["a"] };
  assert.deepEqual(projectCurrentCandidateBallot(scalar, "SELECT_MULTIPLE_CANDIDATES"), array);
  assert.deepEqual(projectCurrentCandidateBallot(array, "SELECT_ONE_CANDIDATE"), scalar);
  assert.deepEqual(resolveMultipleChoiceBallotTransition(scalar, { kind: "add", candidateId: "a" }), {
    kind: "unchanged",
  });
  assert.deepEqual(resolveMultipleChoiceBallotTransition(scalar, { kind: "add", candidateId: "b" }), {
    kind: "write", ballot: { choice: "candidate", candidateIds: ["a", "b"] },
  });
  assert.deepEqual(resolveMultipleChoiceBallotTransition(scalar, { kind: "remove", candidateId: "a" }), {
    kind: "delete",
  });
  assert.deepEqual(resolveCandidateBallotTransition(array, { kind: "select", candidateId: "a" }), {
    kind: "unchanged",
  });
  assert.deepEqual(resolveCandidateBallotTransition(array, { kind: "select", candidateId: "b" }), {
    kind: "write", ballot: { choice: "candidate", candidateIds: ["b"] },
  });
});

it("records same-choice selection changes and a distinct final withdrawal without copying IDs to the ledger", () => {
  const before = {
    voteId: vote.voteId,
    decisionId: vote.decisionId,
    initiativeId: vote.initiativeId,
    participantId: vote.participantId,
    previousChoice: "candidate",
    previousCandidateIds: ["a"],
    changedAt,
    previousVoteVersion: 1,
    newVoteVersion: 2,
  } as const;
  const previous = { ...before, previousCandidateIds: [...before.previousCandidateIds] };
  const changed = createInitiativeDecisionVoteChangedEvent({
    ...previous, newChoice: "candidate", newCandidateIds: ["a", "b"],
  });
  assert.deepEqual(changed.payload.newCandidateIds, ["a", "b"]);
  const action = mapInitiativeDecisionVoteChangedToParticipantAction(toCanonicalEnvelope(changed), changedAt);
  assert.equal("newCandidateIds" in action.metadata!, false);
  assert.equal("previousCandidateIds" in action.metadata!, false);
  assert.throws(() => createInitiativeDecisionVoteChangedEvent({
    ...previous, previousCandidateIds: ["a", "b"], newChoice: "candidate", newCandidateIds: ["b", "a"],
  }), /must differ/);

  const removed = createInitiativeDecisionVoteChangedEvent({ ...previous, newChoice: null });
  const removalAction = mapInitiativeDecisionVoteChangedToParticipantAction(
    toCanonicalEnvelope(removed), changedAt,
  );
  assert.equal(removalAction.metadata?.kind, "initiative_decision_vote_changed");
  assert.equal(removalAction.metadata.newChoice, null);
  const history = fromInitiativeDecisionVoteHistoryMongoDocument(
    toInitiativeDecisionVoteHistoryMongoDocument({
      ...removed.payload, historyId: "history:2", transparencyCohort: "unverified",
    }),
  );
  assert.deepEqual(history.previousCandidateIds, ["a"]);
  assert.equal(history.newChoice, null);
  assert.equal(history.newCandidateIds, undefined);

  const removedLegacy = createInitiativeDecisionVoteChangedEvent({
    ...previous, previousCandidateIds: undefined, previousCandidateId: "a", newChoice: null,
  });
  assert.equal(removedLegacy.payload.previousCandidateId, "a");
  assert.equal(
    mapInitiativeDecisionVoteChangedToParticipantAction(toCanonicalEnvelope(removedLegacy), changedAt).metadata?.kind,
    "initiative_decision_vote_changed",
  );
});
