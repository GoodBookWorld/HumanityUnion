/**
 * AUTO-07B.4B — trusted WEB SEO evidence over the existing system-health bridge.
 * Browser-submitted configuration booleans are not accepted.
 */
import {
  readConfiguredSystemHealthToken,
  WEB_SYSTEM_HEALTH_TOKEN_HEADER,
} from "../../system-health/system-health-token.js";
import { resolveExplicitWebOrigin } from "../../system-health/web-system-health.service.js";
import {
  parseTrustedWebSeoEvidence,
  type TrustedWebSeoEvidence,
} from "./detect-admin-seo-conditions.js";

export const TRUSTED_WEB_SEO_EVIDENCE_PATH = "/api/internal/admin-conditions/seo-evidence";
const SEO_EVIDENCE_TIMEOUT_MS = 2_000;

export async function readTrustedWebSeoEvidence(input: {
  fetchImpl?: typeof fetch;
  env?: NodeJS.ProcessEnv;
} = {}): Promise<TrustedWebSeoEvidence | null> {
  const env = input.env ?? process.env;
  const token = readConfiguredSystemHealthToken(env);
  const origin = resolveExplicitWebOrigin(env);
  if (!token || !origin) {
    return null;
  }

  try {
    const response = await (input.fetchImpl ?? fetch)(`${origin}${TRUSTED_WEB_SEO_EVIDENCE_PATH}`, {
      method: "GET",
      cache: "no-store",
      headers: {
        Accept: "application/json",
        [WEB_SYSTEM_HEALTH_TOKEN_HEADER]: token,
      },
      signal: AbortSignal.timeout(SEO_EVIDENCE_TIMEOUT_MS),
    });
    if (!response.ok) {
      return null;
    }
    return parseTrustedWebSeoEvidence(await response.json());
  } catch {
    return null;
  }
}
