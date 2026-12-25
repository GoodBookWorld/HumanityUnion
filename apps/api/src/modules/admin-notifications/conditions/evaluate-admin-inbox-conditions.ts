/**
 * AUTO-07B.4B — consolidated Admin inbox refresh evaluation.
 * Pricing, stored Search state, and trusted WEB SEO evidence. No provider calls.
 * WEB memory stays on the Diagnostics snapshot path.
 */
import type { EvaluateAdminConditionsResult } from "./admin-condition.types.js";
import {
  evaluateAdminPricingConditions,
  ADMIN_PRICING_EVALUATION_THROTTLE_MS,
  resetAdminPricingConditionEvaluationForTests,
  type EvaluateAdminPricingConditionsDeps,
} from "./evaluate-admin-pricing-conditions.js";
import {
  evaluateAdminSearchConditions,
  type EvaluateAdminSearchConditionsDeps,
} from "./evaluate-admin-search-conditions.js";
import {
  evaluateAdminSeoConditions,
  type EvaluateAdminSeoConditionsDeps,
} from "./evaluate-admin-seo-conditions.js";

export const ADMIN_INBOX_EVALUATION_THROTTLE_MS = ADMIN_PRICING_EVALUATION_THROTTLE_MS;

export interface EvaluateAdminInboxConditionsDeps
  extends EvaluateAdminPricingConditionsDeps,
    EvaluateAdminSearchConditionsDeps,
    EvaluateAdminSeoConditionsDeps {}

let inFlight: Promise<EvaluateAdminConditionsResult> | null = null;
let lastSuccessAt = 0;
let lastResult: EvaluateAdminConditionsResult | null = null;

export function resetAdminInboxConditionEvaluationForTests(): void {
  inFlight = null;
  lastSuccessAt = 0;
  lastResult = null;
  resetAdminPricingConditionEvaluationForTests();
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

async function runInboxEvaluation(
  deps: EvaluateAdminInboxConditionsDeps,
): Promise<EvaluateAdminConditionsResult> {
  const pricing = await evaluateAdminPricingConditions({ ...deps, skipThrottle: true });
  const search = await evaluateAdminSearchConditions(deps);
  const seo = await evaluateAdminSeoConditions(deps);
  return mergeResults(mergeResults(pricing, search), seo);
}

export async function evaluateAdminInboxConditions(
  deps: EvaluateAdminInboxConditionsDeps = {},
): Promise<EvaluateAdminConditionsResult> {
  if (deps.skipThrottle) {
    return runInboxEvaluation(deps);
  }

  if (inFlight) {
    return inFlight;
  }

  const now = Date.now();
  if (lastResult && now - lastSuccessAt < ADMIN_INBOX_EVALUATION_THROTTLE_MS) {
    return lastResult;
  }

  inFlight = runInboxEvaluation(deps)
    .then((result) => {
      lastResult = result;
      lastSuccessAt = Date.now();
      return result;
    })
    .finally(() => {
      inFlight = null;
    });

  return inFlight;
}
