import type { PublicCollectiveDecisionReference, PublicPetitionReference } from "@hu/types";

import { getPublicInitiativeForLegacyDecision } from "../../shared/legacy-stage-public-access.js";
import { getDecision } from "../collective-decision/collective-decision.store.js";
import { presentPetitionSubjectForParticipants } from "../petition/petition-public-presentation.js";
import { isPetitionPubliclyVisible } from "../petition/petition-public-visibility.js";
import { bootstrapPetitionId } from "../petition/petition.defaults.js";
import { getPetition } from "../petition/petition.store.js";

export function buildLegacyPublicDecisionReference(
  decisionId: string,
  initiativeId: string,
): PublicCollectiveDecisionReference {
  const record = getDecision(decisionId);
  const decision =
    record?.decisionSubjectId === initiativeId && getPublicInitiativeForLegacyDecision(record)
      ? record
      : null;
  const result = decision?.decisionResult;

  return {
    collectiveDecisionId: decision?.decisionId ?? "",
    decisionSummary: decision?.ballot.question ?? null,
    approvedOutcomeSummary: decision?.outcome?.explanation ?? null,
    approvedResultSummary:
      decision?.ballot.options.find((option) => option.optionId === result?.winningOptionId)
        ?.label ?? null,
    contextAvailable: decision !== null,
  };
}

/** Call for an already public Initiative, then recheck its visibility before responding. */
export async function buildLegacyPublicPetitionReference(
  petitionId: string,
  initiativeId: string,
  fallbackSummary: string,
  endorsementContextNote: string,
): Promise<PublicPetitionReference> {
  const record = petitionId && petitionId !== bootstrapPetitionId
    ? await getPetition(petitionId)
    : null;
  const petition =
    record?.subject.initiativeId === initiativeId && isPetitionPubliclyVisible(record.status)
      ? record
      : null;

  return {
    petitionId: petition?.petitionId ?? "",
    summaryStatement: petition
      ? presentPetitionSubjectForParticipants(petition.subject).summary
      : fallbackSummary,
    endorsementContextNote,
    contextAvailable: petition !== null,
  };
}
