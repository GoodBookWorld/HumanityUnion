import type {
  CommunityExperiencePublicProjections,
  LatestInitiativesPublicProjection,
} from "@hu/types";

import type { CommunityExperienceProjections } from "../types";

/**
 * The API currently supplies latest initiatives, not community statistics,
 * pipeline, or impact. Keep the geographic identity without its demo evidence.
 */
export function applyLiveCommunityLatestInitiatives(
  experienceProjections: CommunityExperiencePublicProjections,
  liveProjection: LatestInitiativesPublicProjection | null,
): CommunityExperienceProjections {
  return {
    identity: experienceProjections.identity,
    statistics: null,
    pipeline: null,
    impactOverview: null,
    latestInitiatives: liveProjection?.source === "projection" ? liveProjection : null,
  };
}
