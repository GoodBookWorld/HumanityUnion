import type { InitiativeDecisionVote } from "@hu/types";

import {
  castOrUpdateInitiativeDecisionVote,
  recallInitiativeDecisionVote,
  removeInitiativeDecisionCandidateVote,
} from "../initiative-collective-decision/api";

export type CandidateBallotAction =
  | { kind: "select"; candidateId: string }
  | { kind: "remove"; candidateId: string }
  | { kind: "abstain" }
  | { kind: "recall"; candidateId?: string };

export function selectedPublicChoiceCandidateIds(
  vote: InitiativeDecisionVote | null | undefined,
  multiple: boolean,
): ReadonlySet<string> {
  if (vote?.choice !== "candidate") {
    return new Set();
  }
  return new Set(multiple ? vote.candidateIds ?? [] : vote.candidateId ? [vote.candidateId] : []);
}

export async function submitCandidateBallotAction(
  decisionId: string,
  action: CandidateBallotAction,
  ballotModeRevision?: number,
): Promise<InitiativeDecisionVote | null> {
  switch (action.kind) {
    case "select":
      return castOrUpdateInitiativeDecisionVote(decisionId, {
        choice: "candidate",
        candidateId: action.candidateId,
      }, ballotModeRevision);
    case "remove":
      return removeInitiativeDecisionCandidateVote(decisionId, action.candidateId, ballotModeRevision);
    case "abstain":
      return castOrUpdateInitiativeDecisionVote(decisionId, { choice: "abstain" }, ballotModeRevision);
    case "recall":
      await recallInitiativeDecisionVote(decisionId, ballotModeRevision);
      return null;
  }
}
