import type { InitiativeCollaborativeAnalysis } from "@hu/types";

import { isInitiativeEligibleForPublicProjection } from "../initiatives/initiative-public-projection.access.js";
import { getInitiativeById } from "../initiatives/initiative.store.js";

export function isInitiativeCollaborativeAnalysisPubliclyReadable(
  analysis: Pick<InitiativeCollaborativeAnalysis, "initiativeId" | "status">,
): boolean {
  if (analysis.status !== "published") {
    return false;
  }

  const initiative = getInitiativeById(analysis.initiativeId);
  return initiative != null && isInitiativeEligibleForPublicProjection(initiative);
}
