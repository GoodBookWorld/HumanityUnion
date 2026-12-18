import { cache } from "react";

import { resolvePublicSeoMetadataDocumentPaths } from "../../lib/seo/build-public-page-metadata-for-request";
import { fetchPublicSeoPageOverride } from "../../lib/seo/fetch-public-seo-page-override";
import { publicInitiativeCanonicalPath } from "./initiative-social-metadata";

/** Call after the anonymous initiative projection succeeds. Returns the eligible SEO canonical path. */
export async function resolvePublicInitiativeShareCanonicalPath(initiativeId: string): Promise<string> {
  const { selfCanonicalPath } = await resolvePublicSeoMetadataDocumentPaths({
    localeFreeCanonicalPath: publicInitiativeCanonicalPath(initiativeId),
  });
  return selfCanonicalPath;
}

// Each render may need the same public override for head metadata and structured data.
export const loadInitiativePageSeoOverride = cache((initiativeId: string) =>
  fetchPublicSeoPageOverride({ family: "initiative", entityKey: initiativeId }),
);
