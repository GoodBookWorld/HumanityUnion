import type {
  CollaborativeAnalysis,
  CollectiveDecision,
  Implementation,
  ImplementationCommitment,
  Initiative,
} from "@hu/types";

import { sampleCollaborativeAnalysis } from "../modules/collaborative-analysis/collaborative-analysis.sample.js";
import { bootstrapCommitmentId } from "../modules/implementation-commitment/implementation-commitment.defaults.js";
import { bootstrapImplementationId } from "../modules/implementation/implementation.defaults.js";
import { isInitiativeEligibleForPublicProjection } from "../modules/initiatives/initiative-public-projection.access.js";
import { getInitiativeById } from "../modules/initiatives/initiative.store.js";
import { bootstrapCollectiveDecisionId, bootstrapInitiativeId } from "../modules/petition/petition.defaults.js";

const publicDecisionStatuses = new Set<CollectiveDecision["status"]>([
  "Active", "Closed", "Completed", "Archived",
]);
const publicAnalysisStatuses = new Set<CollaborativeAnalysis["status"]>([
  "active", "requirements_met", "completed", "archived",
]);
const publicImplementationStatuses = new Set<Implementation["status"]>([
  "Started", "InProgress", "Completed", "Archived",
]);
const publicCommitmentStatuses = new Set<ImplementationCommitment["status"]>([
  "Active", "Withdrawn", "Completed", "Archived",
]);

/** The bootstrapped Initiative is never ordinary public context for legacy activities. */
export function getLegacyPublicInitiative(initiativeId: string): Initiative | null {
  if (!initiativeId || initiativeId === bootstrapInitiativeId) {
    return null;
  }
  const initiative = getInitiativeById(initiativeId);
  return initiative && isInitiativeEligibleForPublicProjection(initiative) ? initiative : null;
}

export function getPublicInitiativeForLegacyDecision(
  decision: Pick<CollectiveDecision, "decisionId" | "decisionSubjectType" | "decisionSubjectId" | "status">,
): Initiative | null {
  return decision.decisionId &&
    decision.decisionId !== bootstrapCollectiveDecisionId &&
    decision.decisionSubjectType === "Initiative" &&
    publicDecisionStatuses.has(decision.status)
    ? getLegacyPublicInitiative(decision.decisionSubjectId)
    : null;
}

export function getPublicInitiativeForLegacyAnalysis(
  analysis: Pick<CollaborativeAnalysis, "analysisId" | "initiativeId" | "status">,
): Initiative | null {
  return analysis.analysisId &&
    !isLegacyAnalysisFixtureId(analysis.analysisId) &&
    publicAnalysisStatuses.has(analysis.status)
    ? getLegacyPublicInitiative(analysis.initiativeId)
    : null;
}

export function isLegacyAnalysisFixtureId(analysisId: string): boolean {
  return analysisId === sampleCollaborativeAnalysis.analysisId;
}

export function getPublicInitiativeForLegacyImplementation(
  implementation: Pick<Implementation, "implementationId" | "initiativeId" | "status">,
): Initiative | null {
  return implementation.implementationId &&
    implementation.implementationId !== bootstrapImplementationId &&
    publicImplementationStatuses.has(implementation.status)
    ? getLegacyPublicInitiative(implementation.initiativeId)
    : null;
}

export function getPublicInitiativeForLegacyCommitment(
  commitment: Pick<ImplementationCommitment, "implementationCommitmentId" | "initiativeId" | "status">,
): Initiative | null {
  return commitment.implementationCommitmentId &&
    commitment.implementationCommitmentId !== bootstrapCommitmentId &&
    publicCommitmentStatuses.has(commitment.status)
    ? getLegacyPublicInitiative(commitment.initiativeId)
    : null;
}
