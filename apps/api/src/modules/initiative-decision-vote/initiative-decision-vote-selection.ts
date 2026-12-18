import type { InitiativeDecisionVote, PublicChoiceBallotMode } from "@hu/types";

type StoredBallot = Pick<InitiativeDecisionVote, "choice" | "candidateId" | "candidateIds">;

/** Scalar and array rows can coexist after a mode change without migrating any vote. */
export function readCandidateSelections(
  ballot: StoredBallot | null,
  ballotMode: PublicChoiceBallotMode,
): string[] {
  if (ballot?.choice !== "candidate" || ballotMode === "SUPPORT_OPPOSE") return [];

  const stored = ballot.candidateIds ?? (ballot.candidateId ? [ballot.candidateId] : []);
  const selections = [...new Set(stored.filter((id) => id.trim().length > 0))];
  return ballotMode === "SELECT_ONE_CANDIDATE" ? selections.slice(0, 1) : selections;
}

/** Project only the caller's ballot into the current wire shape; leave storage untouched. */
export function projectCurrentCandidateBallot(
  vote: InitiativeDecisionVote | null,
  ballotMode: PublicChoiceBallotMode,
): InitiativeDecisionVote | null {
  if (vote?.choice !== "candidate" || ballotMode === "SUPPORT_OPPOSE") return vote;

  const { candidateId: _scalar, candidateIds: _array, ...base } = vote;
  const candidateIds = readCandidateSelections(vote, ballotMode);
  return ballotMode === "SELECT_ONE_CANDIDATE"
    ? { ...base, candidateId: candidateIds[0] }
    : { ...base, candidateIds };
}

export type MultipleChoiceBallotMutation =
  | { kind: "add"; candidateId: string }
  | { kind: "remove"; candidateId: string }
  | { kind: "abstain" }
  | { kind: "recall" };

export type CandidateBallotMutation = MultipleChoiceBallotMutation | { kind: "select"; candidateId: string };

type Ballot = { choice: "candidate"; candidateIds: string[] } | { choice: "abstain" };

export type MultipleChoiceBallotTransition =
  | { kind: "unchanged" }
  | { kind: "delete" }
  | { kind: "write"; ballot: Ballot };

export function resolveCandidateBallotTransition(
  existing: StoredBallot | null,
  mutation: CandidateBallotMutation,
): MultipleChoiceBallotTransition {
  const selections = readCandidateSelections(existing, "SELECT_MULTIPLE_CANDIDATES");

  switch (mutation.kind) {
    case "select":
      return selections.length === 1 && selections[0] === mutation.candidateId
        ? { kind: "unchanged" }
        : { kind: "write", ballot: { choice: "candidate", candidateIds: [mutation.candidateId] } };
    case "add":
      return selections.includes(mutation.candidateId)
        ? { kind: "unchanged" }
        : {
            kind: "write",
            ballot: { choice: "candidate", candidateIds: [...selections, mutation.candidateId] },
          };
    case "remove": {
      if (!selections.includes(mutation.candidateId)) {
        return { kind: "unchanged" };
      }
      const candidateIds = selections.filter((id) => id !== mutation.candidateId);
      return candidateIds.length
        ? { kind: "write", ballot: { choice: "candidate", candidateIds } }
        : { kind: "delete" };
    }
    case "abstain":
      return existing?.choice === "abstain"
        ? { kind: "unchanged" }
        : { kind: "write", ballot: { choice: "abstain" } };
    case "recall":
      return { kind: existing ? "delete" : "unchanged" };
  }
}

export const resolveMultipleChoiceBallotTransition = resolveCandidateBallotTransition;

export function isCandidateSelectionSet(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((id) => typeof id === "string" && id.trim().length > 0) &&
    new Set(value).size === value.length
  );
}
