import type {
  ImplementationCommitment,
  Initiative,
  PublicCommunityCapacityProjection,
  PublicCommunityNeedProjection,
  PublicFrozenPolicySummary,
  PublicHumanityAssistantPanel,
  PublicImplementationCommitmentIdentity,
  PublicImplementationCommitmentProjection,
  PublicImplementationCommitmentShareReference,
  PublicImplementationReadinessProjection,
  PublicInitiativeContext,
  PublicRegistrationGatewayGuidance,
} from "@hu/types";

import { getPublicInitiativeForLegacyCommitment } from "../../shared/legacy-stage-public-access.js";
import { bootstrapFrozenPolicyId, getFrozenPolicy } from "./frozen-policy.fixture.js";
import { buildPublicSkillCoverageSummary } from "./implementation-commitment.helpers.js";
import {
  buildLegacyPublicDecisionReference,
  buildLegacyPublicPetitionReference,
} from "./legacy-public-references.js";

const VIEWING_NOTE = "Viewing this page does not record a commitment declaration.";
const SHARING_NOTE =
  "Sharing increases visibility but does not record preparedness or assign work.";
const NOT_APPROVAL_STATEMENT =
  "Implementation Readiness is not approval of the Collective Decision and does not authorize bypass of governance.";
const DERIVED_VALUE_NOTE = "This value is derived from aggregate declarations and Frozen Policy.";

function getCollectionStatusSummary(status: ImplementationCommitment["status"]): string {
  switch (status) {
    case "Draft":
      return "Preparing commitment collection";
    case "Submitted":
      return "Submitted — awaiting activation";
    case "Active":
      return "Active — accepting declarations";
    case "Withdrawn":
      return "Commitment phase withdrawn";
    case "Completed":
      return "Commitment collection completed";
    case "Archived":
      return "Archived historical record";
    default:
      return status;
  }
}

function buildCommitmentIdentity(
  commitment: ImplementationCommitment,
): PublicImplementationCommitmentIdentity {
  return {
    implementationCommitmentId: commitment.implementationCommitmentId,
    title: commitment.subjectTitle,
    lifecycleStatus: commitment.status,
    collectionStatusSummary: getCollectionStatusSummary(commitment.status),
  };
}

function buildInitiativeContext(initiative: Initiative): PublicInitiativeContext {
  return {
    initiativeId: initiative.initiativeId,
    title: initiative.title,
    summary: initiative.description,
  };
}

function buildCommunityCapacity(
  commitment: ImplementationCommitment,
): PublicCommunityCapacityProjection {
  const { communityCapacity } = commitment;
  const policy = getFrozenPolicy(commitment.frozenPolicyId);

  return {
    totalContributions: communityCapacity.totalContributions,
    volunteers: communityCapacity.contributionsByType.Volunteer,
    professionalCapacity: communityCapacity.contributionsByType.Professional,
    resources: communityCapacity.contributionsByType.Resource,
    availabilitySummary: communityCapacity.aggregateAvailabilitySummary,
    skillCoverageSummary: policy
      ? buildPublicSkillCoverageSummary(commitment, policy)
      : "No skill coverage recorded.",
    derivedAt: communityCapacity.derivedAt,
    derivedValueNote: DERIVED_VALUE_NOTE,
  };
}

function buildFrozenPolicySummary(commitment: ImplementationCommitment): PublicFrozenPolicySummary {
  const policy = getFrozenPolicy(commitment.frozenPolicyId);
  const isBootstrapPolicy = commitment.frozenPolicyId === bootstrapFrozenPolicyId;
  const requiredThresholdLabels =
    policy?.thresholds
      .filter((threshold) => !threshold.optional)
      .map((threshold) => threshold.description) ?? [];
  const optionalThresholdLabels =
    policy?.thresholds
      .filter((threshold) => threshold.optional)
      .map((threshold) => threshold.description) ?? [];

  return {
    // The policy still drives legacy readiness, but its fixture identity is not public.
    frozenPolicyId: isBootstrapPolicy ? "" : policy?.frozenPolicyId ?? "",
    label: (!isBootstrapPolicy && policy?.label) || "Implementation Commitment Policy",
    summaryStatement:
      "Frozen Policy defines readiness thresholds for this commitment context. Internal policy mechanics are not exposed publicly.",
    requiredThresholdLabels,
    optionalThresholdLabels,
  };
}

function buildImplementationReadiness(
  commitment: ImplementationCommitment,
): PublicImplementationReadinessProjection {
  const { implementationReadiness } = commitment;

  return {
    readinessReached: implementationReadiness.readinessReached,
    explanation: implementationReadiness.explanation,
    satisfiedThresholdCount: implementationReadiness.satisfiedThresholds.length,
    unsatisfiedThresholdCount: implementationReadiness.unsatisfiedThresholds.length,
    notApprovalStatement: NOT_APPROVAL_STATEMENT,
    derivedAt: implementationReadiness.derivedAt,
    derivedValueNote: DERIVED_VALUE_NOTE,
  };
}

function buildCommunityNeeds(
  commitment: ImplementationCommitment,
): PublicCommunityNeedProjection[] {
  const policy = getFrozenPolicy(commitment.frozenPolicyId);

  if (!policy) {
    return [];
  }

  return commitment.implementationReadiness.unsatisfiedThresholds
    .map((thresholdId) =>
      policy.thresholds.find((threshold) => threshold.thresholdId === thresholdId),
    )
    .filter((threshold) => threshold && !threshold.optional)
    .map((threshold) => ({
      description: threshold!.description,
    }));
}

function buildShareReference(
  commitment: ImplementationCommitment,
): PublicImplementationCommitmentShareReference {
  return {
    url: `/implementation-commitments/public/${commitment.implementationCommitmentId}`,
    available: true,
    sharingNote: SHARING_NOTE,
  };
}

function buildRegistrationGateway(
  commitment: ImplementationCommitment,
): PublicRegistrationGatewayGuidance {
  const observationAvailable = true;
  const declarationAvailable = commitment.status === "Active";

  let entryIntent = "Observe this public readiness record.";
  let registrationGatewayMessage =
    "You may read and share this page without registration. Registration is required before a commitment declaration can be recorded.";

  if (declarationAvailable) {
    entryIntent =
      "Register to continue toward declaring preparedness in the Implementation Commitment Workspace when you choose to.";
    registrationGatewayMessage =
      "Registration is required before your declaration can be recorded. After registration, continue in the operational workspace if you choose to declare capacity.";
  } else if (commitment.status === "Draft" || commitment.status === "Submitted") {
    entryIntent = "Observe and share while commitment collection prepares or awaits activation.";
    registrationGatewayMessage =
      "You may observe and share without registration. Declaration becomes available after activation in the operational workspace.";
  } else if (
    commitment.status === "Completed" ||
    commitment.status === "Withdrawn" ||
    commitment.status === "Archived"
  ) {
    entryIntent = "Review the public commitment phase record.";
    registrationGatewayMessage =
      "This commitment phase is no longer accepting declarations. The public record remains available for observation and sharing.";
  }

  return {
    registrationRequired: true,
    declarationAvailable,
    observationAvailable,
    entryIntent,
    registrationGatewayMessage,
    viewingNote: VIEWING_NOTE,
    sharingNote: SHARING_NOTE,
    workspacePath: `/implementation-commitments/${commitment.implementationCommitmentId}`,
  };
}

function buildHumanityAssistantPanel(
  commitment: ImplementationCommitment,
  needs: PublicCommunityNeedProjection[],
  readiness: PublicImplementationReadinessProjection,
  policy: PublicFrozenPolicySummary,
): PublicHumanityAssistantPanel {
  const needsExplanation =
    needs.length > 0
      ? `Unmet public needs currently include: ${needs.map((need) => need.description).join("; ")}.`
      : commitment.status === "Active"
        ? "Required public needs are currently satisfied by aggregate declared capacity."
        : "Community Needs appear when collection is active and capacity gaps exist.";

  return {
    summary:
      "This informational panel explains public readiness context. It does not decide, persuade, or create commitments.",
    readinessExplanation: `${readiness.explanation} ${readiness.notApprovalStatement}`,
    policyExplanation: `${policy.summaryStatement} Required thresholds: ${policy.requiredThresholdLabels.join("; ") || "None listed"}.`,
    communityNeedsExplanation: needsExplanation,
    boundaryStatement:
      "The assistant never recommends participation, records declarations, or modifies commitments on your behalf.",
  };
}

export async function toPublicImplementationCommitmentProjection(
  commitment: ImplementationCommitment,
): Promise<PublicImplementationCommitmentProjection | null> {
  if (!getPublicInitiativeForLegacyCommitment(commitment)) {
    return null;
  }

  const petitionReference = await buildLegacyPublicPetitionReference(
    commitment.petitionId,
    commitment.initiativeId,
    commitment.subjectSummary,
    "Public Petition endorsement expresses support. It is separate from declared implementation preparedness.",
  );
  const initiative = getPublicInitiativeForLegacyCommitment(commitment);
  if (!initiative) {
    return null;
  }

  const communityCapacity = buildCommunityCapacity(commitment);
  const frozenPolicySummary = buildFrozenPolicySummary(commitment);
  const implementationReadiness = buildImplementationReadiness(commitment);
  const communityNeeds = buildCommunityNeeds(commitment);

  return {
    commitmentIdentity: buildCommitmentIdentity(commitment),
    initiativeContext: buildInitiativeContext(initiative),
    collectiveDecisionReference: buildLegacyPublicDecisionReference(
      commitment.collectiveDecisionId,
      initiative.initiativeId,
    ),
    petitionReference,
    communityCapacity,
    frozenPolicySummary,
    implementationReadiness,
    communityNeeds,
    shareReference: buildShareReference(commitment),
    registrationGateway: buildRegistrationGateway(commitment),
    humanityAssistant: buildHumanityAssistantPanel(
      commitment,
      communityNeeds,
      implementationReadiness,
      frozenPolicySummary,
    ),
  };
}
