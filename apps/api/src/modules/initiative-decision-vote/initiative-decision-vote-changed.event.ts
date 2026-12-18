import type { InitiativeDecisionVoteChoiceExtended } from "@hu/types";

import { CATALOGUE_EVENTS } from "../../infrastructure/events/catalogue-events.js";
import { createDomainEvent } from "../../infrastructure/events/event-envelope.js";
import type { DomainEvent } from "../../infrastructure/events/domain-event.js";
import { InitiativeDecisionVoteEventValidationError } from "./initiative-decision-vote.errors.js";
import {
  INITIATIVE_DECISION_VOTE_AGGREGATE_TYPE,
  assertNonEmptyEventField,
  assertValidEventCandidateSelection,
  assertValidEventChoice,
  assertValidEventTimestamp,
  assertValidEventVoteVersion,
} from "./initiative-decision-vote-event-shared.js";

const EVENT_NAME = "InitiativeDecisionVoteChanged";

export interface InitiativeDecisionVoteChangedPayload extends Record<string, unknown> {
  voteId: string;
  decisionId: string;
  participantId?: string;
  initiativeId: string;
  previousChoice: InitiativeDecisionVoteChoiceExtended;
  newChoice: InitiativeDecisionVoteChoiceExtended | null;
  previousCandidateId?: string;
  previousCandidateIds?: string[];
  newCandidateId?: string;
  newCandidateIds?: string[];
  changedAt: string;
  previousVoteVersion: number;
  newVoteVersion: number;
}

export function buildInitiativeDecisionVoteChangedEventId(
  voteId: string,
  newVoteVersion: number,
): string {
  return `initiative-decision-vote-changed:${voteId}:v${newVoteVersion}`;
}

export function assertValidInitiativeDecisionVoteChangedPayload(
  payload: InitiativeDecisionVoteChangedPayload,
): void {
  assertNonEmptyEventField(payload.voteId, "voteId", EVENT_NAME);
  assertNonEmptyEventField(payload.decisionId, "decisionId", EVENT_NAME);
  assertNonEmptyEventField(payload.initiativeId, "initiativeId", EVENT_NAME);
  assertValidEventChoice(payload.previousChoice, "previousChoice", EVENT_NAME);
  if (payload.newChoice !== null) {
    assertValidEventChoice(payload.newChoice, "newChoice", EVENT_NAME);
  } else {
    // Multi-mode withdrawal may clear a last selection cast while the ballot used a scalar.
    const hadOneSelection = payload.previousChoice === "candidate" && (
      payload.previousCandidateIds?.length === 1 ||
      (typeof payload.previousCandidateId === "string" && payload.previousCandidateId.trim().length > 0)
    );
    if (!hadOneSelection || payload.newCandidateId !== undefined) {
      throw new InitiativeDecisionVoteEventValidationError(
        `${EVENT_NAME} payload can only clear a ballot by withdrawing its last selection.`,
      );
    }
  }
  assertValidEventCandidateSelection(
    payload.previousCandidateIds, payload.previousCandidateId, payload.previousChoice,
    "previousCandidateIds", EVENT_NAME,
  );
  assertValidEventCandidateSelection(
    payload.newCandidateIds, payload.newCandidateId, payload.newChoice, "newCandidateIds", EVENT_NAME,
  );

  const sameChoice = payload.previousChoice === payload.newChoice;
  const sameScalarCandidate =
    (payload.previousCandidateId ?? undefined) === (payload.newCandidateId ?? undefined);
  const previousSet = new Set(payload.previousCandidateIds);
  const newSelections = payload.newCandidateIds ?? [];
  const sameSet = previousSet.size === newSelections.length &&
    newSelections.every((id) => previousSet.has(id));
  if (sameChoice && (payload.previousChoice !== "candidate" || (sameScalarCandidate && sameSet))) {
    throw new InitiativeDecisionVoteEventValidationError(
      `${EVENT_NAME} payload previous and new ballot must differ.`,
    );
  }

  assertValidEventTimestamp(payload.changedAt, "changedAt", EVENT_NAME);
  assertValidEventVoteVersion(payload.previousVoteVersion, "previousVoteVersion", EVENT_NAME);
  assertValidEventVoteVersion(payload.newVoteVersion, "newVoteVersion", EVENT_NAME);

  if (payload.newVoteVersion !== payload.previousVoteVersion + 1) {
    throw new InitiativeDecisionVoteEventValidationError(
      `${EVENT_NAME} payload newVoteVersion must equal previousVoteVersion + 1.`,
    );
  }
}

export function createInitiativeDecisionVoteChangedEvent(input: {
  voteId: string;
  decisionId: string;
  participantId?: string;
  initiativeId: string;
  previousChoice: InitiativeDecisionVoteChoiceExtended;
  newChoice: InitiativeDecisionVoteChoiceExtended | null;
  previousCandidateId?: string;
  previousCandidateIds?: string[];
  newCandidateId?: string;
  newCandidateIds?: string[];
  changedAt: string;
  previousVoteVersion: number;
  newVoteVersion: number;
  correlationId?: string;
  actorId?: string | null;
}): DomainEvent<InitiativeDecisionVoteChangedPayload> {
  const payload: InitiativeDecisionVoteChangedPayload = {
    voteId: input.voteId,
    decisionId: input.decisionId,
    initiativeId: input.initiativeId,
    previousChoice: input.previousChoice,
    newChoice: input.newChoice,
    changedAt: input.changedAt,
    previousVoteVersion: input.previousVoteVersion,
    newVoteVersion: input.newVoteVersion,
  };

  if (input.participantId) {
    payload.participantId = input.participantId;
  }
  if (input.previousCandidateId) {
    payload.previousCandidateId = input.previousCandidateId;
  }
  if (input.previousCandidateIds !== undefined) {
    payload.previousCandidateIds = input.previousCandidateIds;
  }
  if (input.newCandidateId) {
    payload.newCandidateId = input.newCandidateId;
  }
  if (input.newCandidateIds !== undefined) {
    payload.newCandidateIds = input.newCandidateIds;
  }

  assertValidInitiativeDecisionVoteChangedPayload(payload);
  if (payload.previousCandidateIds) {
    payload.previousCandidateIds = [...payload.previousCandidateIds];
  }
  if (payload.newCandidateIds) {
    payload.newCandidateIds = [...payload.newCandidateIds];
  }

  return createDomainEvent({
    eventId: buildInitiativeDecisionVoteChangedEventId(input.voteId, input.newVoteVersion),
    eventName: CATALOGUE_EVENTS.initiativeDecisionVoteChanged,
    aggregateType: INITIATIVE_DECISION_VOTE_AGGREGATE_TYPE,
    aggregateId: input.voteId,
    payload,
    correlationId: input.correlationId,
    actorId: input.actorId ?? input.participantId ?? null,
    occurredAt: input.changedAt,
  });
}
