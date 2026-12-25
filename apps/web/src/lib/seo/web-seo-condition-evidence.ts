/**
 * AUTO-07B.4B — server-side WEB SEO evidence for Admin conditions.
 * Uses the canonical origin and indexing helpers. Never accepts request bodies.
 */
import {
  resolvePlatformIndexingMode,
  shouldDisallowSearchIndexing,
  type PlatformIndexingMode,
} from "../platform-indexing";
import { resolvePublicSiteOrigin } from "./public-site-url";

export interface WebSeoConditionEvidence {
  readonly siteOriginConfigured: boolean;
  readonly indexingAllowed: boolean;
  readonly indexingMode: PlatformIndexingMode;
}

type SeoEvidenceEnv = {
  NEXT_PUBLIC_SITE_URL?: string;
  NEXT_PUBLIC_PLATFORM_MODE?: string;
  PLATFORM_MODE?: string;
  NODE_ENV?: string;
};

export function readWebSeoConditionEvidence(
  env: SeoEvidenceEnv = process.env,
): WebSeoConditionEvidence {
  return {
    siteOriginConfigured: Boolean(resolvePublicSiteOrigin(env)),
    indexingAllowed: !shouldDisallowSearchIndexing(env),
    indexingMode: resolvePlatformIndexingMode(env),
  };
}
