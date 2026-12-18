import type { InitiativeDecisionVote } from "@hu/types";

export type MultipleChoiceBallotMutation =
  | { kind: "add"; candidateId: string }
  | { kind: "remove"; candidateId: string }
  | { kind: "abstain" }
  | { kind: "recall" };

type Ballot = { choice: "candidate"; candidateIds: string[] } | { choice: "abstain" };

export type MultipleChoiceBallotTransition =
  | { kind: "unchanged" }
  | { kind: "delete" }
  | { kind: "write"; ballot: Ballot };

export function resolveMultipleChoiceBallotTransition(
  existing: Pick<InitiativeDecisionVote, "choice" | "candidateIds"> | null,
  mutation: MultipleChoiceBallotMutation,
): MultipleChoiceBallotTransition {
  const selections = existing?.choice === "candidate" ? (existing.candidateIds ?? []) : [];

  switch (mutation.kind) {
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

export function isCandidateSelectionSet(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((id) => typeof id === "string" && id.trim().length > 0) &&
    new Set(value).size === value.length
  );
}
