/**
 * AUTO-07B.4B — evaluate production SEO origin and indexing from trusted WEB evidence.
 */
import type { PlatformMode } from "@hu/types";

import { resolvePlatformMode } from "../../../config/platform.config.js";
import type { EvaluateAdminConditionsResult } from "./admin-condition.types.js";
import {
  ADMIN_SEO_CONDITION_KEYS,
  ADMIN_SEO_PRODUCTION_INDEXING_CONDITION_KEY,
  ADMIN_SEO_PRODUCTION_ORIGIN_CONDITION_KEY,
  detectAdminSeoConditions,
  type TrustedWebSeoEvidence,
} from "./detect-admin-seo-conditions.js";
import {
  evaluateAdminConditionIncidents,
  type EvaluateAdminConditionIncidentsDeps,
} from "./evaluate-admin-condition-incidents.js";
import { readTrustedWebSeoEvidence } from "./read-trusted-web-seo-evidence.js";

export interface EvaluateAdminSeoConditionsDeps extends EvaluateAdminConditionIncidentsDeps {
  platformMode?: PlatformMode;
  readEvidence?: () => Promise<TrustedWebSeoEvidence | null>;
}

function mergeResults(
  left: EvaluateAdminConditionsResult,
  right: EvaluateAdminConditionsResult,
): EvaluateAdminConditionsResult {
  return {
    opened: [...left.opened, ...right.opened],
    escalated: [...left.escalated, ...right.escalated],
    recovered: [...left.recovered, ...right.recovered],
    unchanged: [...left.unchanged, ...right.unchanged],
    skipped: [...left.skipped, ...right.skipped],
  };
}

export async function evaluateAdminSeoConditions(
  deps: EvaluateAdminSeoConditionsDeps = {},
): Promise<EvaluateAdminConditionsResult> {
  const platformMode = deps.platformMode ?? resolvePlatformMode();
  let evidence: TrustedWebSeoEvidence | null = null;
  if (platformMode === "production") {
    try {
      evidence = deps.readEvidence ? await deps.readEvidence() : await readTrustedWebSeoEvidence();
    } catch {
      evidence = null;
    }
  }

  const detection = detectAdminSeoConditions({ platformMode, evidence });
  const origin = await evaluateAdminConditionIncidents(
    [ADMIN_SEO_PRODUCTION_ORIGIN_CONDITION_KEY],
    detection.origin,
    deps,
  );
  const indexing = await evaluateAdminConditionIncidents(
    [ADMIN_SEO_PRODUCTION_INDEXING_CONDITION_KEY],
    detection.indexing,
    deps,
  );
  const merged = mergeResults(origin, indexing);
  if (platformMode === "production" && !evidence) {
    return {
      ...merged,
      skipped: [...ADMIN_SEO_CONDITION_KEYS],
    };
  }
  return merged;
}
