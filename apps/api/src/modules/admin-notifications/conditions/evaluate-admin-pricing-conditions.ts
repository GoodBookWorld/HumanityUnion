/**
 * AUTO-07B.2 — lightweight Gemini pricing condition evaluation.
 * Reads the stored pricing policy only. No provider calls and no catalog scan.
 */
import type { LocalizationGeminiPricingSettings } from "@hu/types";

import { readWebUiGeminiPricingSettings } from "../../web-ui-message-packs/web-ui-gemini-pricing.js";
import { detectAdminPricingCondition, ADMIN_PRICING_CONDITION_KEY } from "./detect-admin-pricing-condition.js";
import {
  evaluateAdminConditionIncidents,
  type EvaluateAdminConditionIncidentsDeps,
} from "./evaluate-admin-condition-incidents.js";
import type { EvaluateAdminConditionsResult } from "./admin-condition.types.js";

export const ADMIN_PRICING_EVALUATION_THROTTLE_MS = 30_000;

export interface EvaluateAdminPricingConditionsDeps extends EvaluateAdminConditionIncidentsDeps {
  readPricing?: () => Promise<LocalizationGeminiPricingSettings>;
  nowMs?: () => number;
  skipThrottle?: boolean;
}

let inFlight: Promise<EvaluateAdminConditionsResult> | null = null;
let lastSuccessAt = 0;
let lastResult: EvaluateAdminConditionsResult | null = null;

export function resetAdminPricingConditionEvaluationForTests(): void {
  inFlight = null;
  lastSuccessAt = 0;
  lastResult = null;
}

async function runPricingEvaluation(
  deps: EvaluateAdminPricingConditionsDeps,
): Promise<EvaluateAdminConditionsResult> {
  let settings: LocalizationGeminiPricingSettings;
  try {
    settings = deps.readPricing
      ? await deps.readPricing()
      : await readWebUiGeminiPricingSettings();
  } catch {
    return {
      opened: [],
      escalated: [],
      recovered: [],
      unchanged: [],
      skipped: [ADMIN_PRICING_CONDITION_KEY],
    };
  }

  const nowMs = deps.nowMs?.() ?? Date.now();
  return evaluateAdminConditionIncidents(
    [ADMIN_PRICING_CONDITION_KEY],
    detectAdminPricingCondition(settings, nowMs),
    deps,
  );
}

export async function evaluateAdminPricingConditions(
  deps: EvaluateAdminPricingConditionsDeps = {},
): Promise<EvaluateAdminConditionsResult> {
  if (deps.skipThrottle) {
    return runPricingEvaluation(deps);
  }

  if (inFlight) {
    return inFlight;
  }

  const now = Date.now();
  if (lastResult && now - lastSuccessAt < ADMIN_PRICING_EVALUATION_THROTTLE_MS) {
    return lastResult;
  }

  inFlight = runPricingEvaluation(deps)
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
