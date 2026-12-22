import type { DecisionSession, PublicDecisionSessionProjection } from "@hu/types";

import { isInitiativeEligibleForPublicProjection } from "../initiatives/initiative-public-projection.access.js";
import { getInitiativeById } from "../initiatives/initiative.store.js";

export function isPublicDecisionSessionStatus(
  status: DecisionSession["status"],
): status is PublicDecisionSessionProjection["status"] {
  return status === "published" || status === "closed";
}

export function isDecisionSessionPubliclyReadable(
  session: Pick<DecisionSession, "initiativeId" | "status">,
): boolean {
  if (!isPublicDecisionSessionStatus(session.status)) {
    return false;
  }

  const initiative = getInitiativeById(session.initiativeId);
  return initiative != null && isInitiativeEligibleForPublicProjection(initiative);
}
