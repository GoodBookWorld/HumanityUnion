import type {
  InitiativeImprovementProposal,
  PublicInitiativeImprovementProposalProjection,
} from "@hu/types";

export function isPublicImprovementProposalStatus(
  status: InitiativeImprovementProposal["status"],
): status is PublicInitiativeImprovementProposalProjection["status"] {
  return (
    status === "submitted" ||
    status === "accepted" ||
    status === "partially_accepted" ||
    status === "declined"
  );
}
