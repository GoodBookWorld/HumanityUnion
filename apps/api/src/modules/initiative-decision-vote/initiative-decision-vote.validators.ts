import type {
  CastInitiativeDecisionVotePayload,
  InitiativeDecisionVoteChoiceExtended,
} from "@hu/types";
import {
  INITIATIVE_DECISION_VOTE_CHOICES_EXTENDED,
  validateVotePayloadForBallotMode,
  type PublicChoiceBallotMode,
} from "@hu/types";

import { InitiativeDecisionVoteRejection } from "./initiative-decision-vote.errors.js";

const VALID_EXTENDED = new Set<string>(INITIATIVE_DECISION_VOTE_CHOICES_EXTENDED);

export function validateCastInitiativeDecisionVoteInput(input: unknown): {
  choice: InitiativeDecisionVoteChoiceExtended;
  candidateId?: string;
} {
  if (!input || typeof input !== "object") {
    throw new InitiativeDecisionVoteRejection("VOTE_CHOICE_REQUIRED", 400, "Vote payload is required.");
  }

  const record = input as { choice?: unknown; candidateId?: unknown; candidateIds?: unknown };

  if (typeof record.choice !== "string" || !VALID_EXTENDED.has(record.choice)) {
    throw new InitiativeDecisionVoteRejection(
      "VOTE_CHOICE_REQUIRED",
      400,
      'Vote choice must be "support", "do_not_support", "abstain", or "candidate".',
    );
  }
  if ("candidateIds" in record) {
    throw new InitiativeDecisionVoteRejection("VOTE_INVALID_BALLOT", 400, "Send one candidateId per vote request. candidateIds is response-only.");
  }

  const candidateId =
    typeof record.candidateId === "string" && record.candidateId.trim()
      ? record.candidateId.trim()
      : undefined;

  return {
    choice: record.choice as InitiativeDecisionVoteChoiceExtended,
    candidateId,
  };
}

export function validateDecisionVoteCandidateId(input: unknown): string {
  const candidateId = typeof input === "string" ? input.trim() : "";
  if (!candidateId) {
    throw new InitiativeDecisionVoteRejection("VOTE_CANDIDATE_REQUIRED", 400, "candidateId is required when changing a candidate selection.");
  }
  return candidateId;
}

export function assertVotePayloadMatchesBallotMode(
  ballotMode: PublicChoiceBallotMode,
  payload: CastInitiativeDecisionVotePayload,
): void {
  const result = validateVotePayloadForBallotMode(ballotMode, payload);
  if (!result.ok) {
    const code = ballotMode !== "SUPPORT_OPPOSE" && payload.choice === "candidate" && !payload.candidateId?.trim()
      ? "VOTE_CANDIDATE_REQUIRED"
      : "VOTE_INVALID_BALLOT";
    throw new InitiativeDecisionVoteRejection(code, 400, result.reason);
  }
}
