import type { CommunityCatalogPublicProjection } from "@hu/types";

import { publicProjectionEngine } from "./public-projection-engine";
import type { CommunityExperienceProjections } from "./types";

export async function getCommunityCatalogPublicProjection(): Promise<CommunityCatalogPublicProjection> {
  return publicProjectionEngine.getCommunityCatalog();
}

export async function getCommunityExperiencePublicProjections(
  slug: string,
): Promise<CommunityExperienceProjections | null> {
  return publicProjectionEngine.getCommunityExperienceProjections(slug);
}
