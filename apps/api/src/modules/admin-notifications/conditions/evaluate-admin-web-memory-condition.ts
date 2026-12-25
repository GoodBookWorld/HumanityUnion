/**
 * AUTO-07B.4B — evaluate WEB memory from an already-read Diagnostics snapshot.
 * Does not fetch the WEB process. Unavailable evidence preserves incident state.
 */
import type { AdminWebMemorySnapshotResult } from "../../system-health/web-system-health.service.js";
import type { EvaluateAdminConditionsResult } from "./admin-condition.types.js";
import {
  ADMIN_WEB_MEMORY_CONDITION_KEY,
  detectAdminWebMemoryCondition,
} from "./detect-admin-web-memory-condition.js";
import {
  evaluateAdminConditionIncidents,
  type EvaluateAdminConditionIncidentsDeps,
} from "./evaluate-admin-condition-incidents.js";

let inFlight: Promise<EvaluateAdminConditionsResult> | null = null;

export function resetAdminWebMemoryConditionEvaluationForTests(): void {
  inFlight = null;
}

export async function evaluateAdminWebMemoryCondition(
  snapshot: AdminWebMemorySnapshotResult,
  deps: EvaluateAdminConditionIncidentsDeps = {},
): Promise<EvaluateAdminConditionsResult> {
  const run = () =>
    evaluateAdminConditionIncidents(
      [ADMIN_WEB_MEMORY_CONDITION_KEY],
      detectAdminWebMemoryCondition(snapshot),
      deps,
    );

  if (deps.incidentStore || deps.persistence || deps.now || deps.createIncidentId) {
    return run();
  }
  if (inFlight) {
    return inFlight;
  }
  inFlight = run().finally(() => {
    inFlight = null;
  });
  return inFlight;
}
