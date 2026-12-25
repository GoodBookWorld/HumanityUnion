/**
 * AUTO-07B.2 — evaluate UI issue and review conditions from an authorized plan.
 * The caller must supply the server-computed synchronization plan.
 */
import type { LocalizationSynchronizationPlan } from "@hu/types";

import type { EvaluateAdminConditionsResult } from "./admin-condition.types.js";
import {
  ADMIN_UI_ISSUES_CONDITION_KEY,
  ADMIN_UI_REVIEWS_CONDITION_KEY,
  detectAdminReconciliationNotificationCondition,
  detectAdminRecoveryNotificationCondition,
  detectAdminUiIssueCondition,
  detectAdminUiReviewCondition,
} from "./detect-admin-localization-conditions.js";
import {
  evaluateAdminConditionIncidents,
  type EvaluateAdminConditionIncidentsDeps,
} from "./evaluate-admin-condition-incidents.js";

let inFlight: Promise<EvaluateAdminConditionsResult> | null = null;

export function resetAdminLocalizationConditionEvaluationForTests(): void {
  inFlight = null;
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

async function runLocalizationEvaluation(
  plan: LocalizationSynchronizationPlan,
  deps: EvaluateAdminConditionIncidentsDeps,
): Promise<EvaluateAdminConditionsResult> {
  detectAdminRecoveryNotificationCondition();
  detectAdminReconciliationNotificationCondition();

  const issues = await evaluateAdminConditionIncidents(
    [ADMIN_UI_ISSUES_CONDITION_KEY],
    detectAdminUiIssueCondition(plan),
    deps,
  );
  const reviews = await evaluateAdminConditionIncidents(
    [ADMIN_UI_REVIEWS_CONDITION_KEY],
    detectAdminUiReviewCondition(plan),
    deps,
  );
  return mergeResults(issues, reviews);
}

export async function evaluateAdminLocalizationConditions(
  plan: LocalizationSynchronizationPlan,
  deps: EvaluateAdminConditionIncidentsDeps = {},
): Promise<EvaluateAdminConditionsResult> {
  if (deps.incidentStore || deps.persistence || deps.now || deps.createIncidentId) {
    return runLocalizationEvaluation(plan, deps);
  }

  if (inFlight) {
    return inFlight;
  }

  inFlight = runLocalizationEvaluation(plan, deps).finally(() => {
    inFlight = null;
  });
  return inFlight;
}
