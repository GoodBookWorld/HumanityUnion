/**
 * Pack 22E.3 — evaluate platform health → Admin operational inbox (no outbox recursion).
 * AUTO-07B.2A — reuse condition recovery so resolved episodes leave the inbox.
 *
 * Trigger: Admin Diagnostics refresh calls evaluateAdminOperationalAlerts (idempotent).
 * Does NOT run on public /health probes or every Admin page load.
 */
import type {
  AdminNotificationSeverity,
  AdminOpsDedupeKey,
  EmailProviderHealth,
} from "@hu/types";

import { checkMongoConnection } from "../../../infrastructure/mongodb/mongo-health.js";
import {
  assessOutboxOperations,
  type OutboxOperationalSeverity,
} from "../../../infrastructure/outbox/outbox-operational-health.js";
import { getOutboxHealthStatus } from "../../../infrastructure/outbox/outbox.dispatcher.js";
import type { OutboxHealthStatus } from "../../../infrastructure/outbox/outbox.types.js";
import { getEmailProviderHealth } from "../../email/email.service.js";
import type { AdminNotificationProjectionDeps } from "../admin-notification.service.js";
import type {
  AdminConditionDetection,
  DetectedAdminCondition,
  EvaluateAdminConditionsResult,
} from "../conditions/admin-condition.types.js";
import {
  evaluateAdminConditionIncidents,
  type EvaluateAdminConditionIncidentsDeps,
} from "../conditions/evaluate-admin-condition-incidents.js";
import { resolveAdminOperationalIncidentStore } from "./admin-operational-incident.store.js";

export type OperationalEvidenceState = "confirmed" | "unavailable";

export interface OperationalHealthSnapshot {
  apiReady: boolean;
  mongoConnected: boolean;
  /** Lifetime terminal failures. Kept for operators. Not an alert predicate. */
  outboxFailedCount: number;
  /** True only for an active outbox fault. Historical rows alone leave this false. */
  outboxDegradesApi: boolean;
  outboxSeverity: OutboxOperationalSeverity;
  email: Pick<EmailProviderHealth, "configured" | "healthy">;
  /** AUTO-07B.2A — unavailable evidence must not open or recover that condition. */
  evidence?: {
    apiReady?: OperationalEvidenceState;
    mongodb?: OperationalEvidenceState;
    outbox?: OperationalEvidenceState;
    email?: OperationalEvidenceState;
  };
}

export interface DetectedOpsCondition {
  dedupeKey: AdminOpsDedupeKey;
  severity: AdminNotificationSeverity;
  targetLabel: string;
}

export interface EvaluateAdminOperationalAlertsResult {
  conditions: DetectedOpsCondition[];
  opened: string[];
  escalated: string[];
  recovered: string[];
  unchanged: string[];
  skipped: string[];
}

export interface EvaluateAdminOperationalAlertsDeps extends AdminNotificationProjectionDeps {
  collectSnapshot?: () => Promise<OperationalHealthSnapshot>;
  incidentStore?: ReturnType<typeof resolveAdminOperationalIncidentStore>;
  now?: () => string;
  createIncidentId?: () => string;
}

const OPS_TITLE = "Platform alert";
const OPS_HREF = "/admin/diagnostics";
const TRACKED_KEYS: AdminOpsDedupeKey[] = [
  "ops:api-readiness",
  "ops:mongodb",
  "ops:outbox-failed",
  "ops:email",
];

let inFlight: Promise<EvaluateAdminOperationalAlertsResult> | null = null;

export function resetAdminOperationalAlertEvaluationForTests(): void {
  inFlight = null;
}

export function detectOperationalConditions(
  snapshot: OperationalHealthSnapshot,
): DetectedOpsCondition[] {
  const conditions: DetectedOpsCondition[] = [];

  if (!snapshot.apiReady) {
    conditions.push({
      dedupeKey: "ops:api-readiness",
      severity: "critical",
      targetLabel: "API readiness degraded",
    });
  }

  if (!snapshot.mongoConnected) {
    conditions.push({
      dedupeKey: "ops:mongodb",
      severity: "critical",
      targetLabel: "MongoDB unavailable",
    });
  }

  if (snapshot.outboxDegradesApi) {
    const critical = snapshot.outboxSeverity === "critical";
    conditions.push({
      dedupeKey: "ops:outbox-failed",
      severity: critical ? "critical" : "warning",
      targetLabel: critical
        ? "Outbox dispatcher stopped with due work"
        : "Active outbox fault",
    });
  }

  // Email: only when configured to operate and currently unhealthy.
  if (snapshot.email.configured && !snapshot.email.healthy) {
    conditions.push({
      dedupeKey: "ops:email",
      severity: "warning",
      targetLabel: "Email service unavailable",
    });
  }

  return conditions;
}

function evidenceForKey(
  snapshot: OperationalHealthSnapshot,
  key: AdminOpsDedupeKey,
): OperationalEvidenceState {
  if (key === "ops:api-readiness") {
    return snapshot.evidence?.apiReady ?? "confirmed";
  }
  if (key === "ops:mongodb") {
    return snapshot.evidence?.mongodb ?? "confirmed";
  }
  if (key === "ops:outbox-failed") {
    if (snapshot.evidence?.outbox === "unavailable" || snapshot.outboxSeverity === "unknown") {
      return "unavailable";
    }
    return snapshot.evidence?.outbox ?? "confirmed";
  }
  return snapshot.evidence?.email ?? "confirmed";
}

function toDetectedCondition(condition: DetectedOpsCondition): DetectedAdminCondition {
  return {
    dedupeKey: condition.dedupeKey,
    severity: condition.severity,
    title: OPS_TITLE,
    targetLabel: condition.targetLabel,
    targetHref: OPS_HREF,
  };
}

function emptyResult(
  conditions: DetectedOpsCondition[],
  skipped: string[],
): EvaluateAdminOperationalAlertsResult {
  return {
    conditions,
    opened: [],
    escalated: [],
    recovered: [],
    unchanged: [],
    skipped,
  };
}

function mergeLifecycle(
  result: EvaluateAdminOperationalAlertsResult,
  lifecycle: EvaluateAdminConditionsResult,
): void {
  result.opened.push(...lifecycle.opened);
  result.escalated.push(...lifecycle.escalated);
  result.recovered.push(...lifecycle.recovered);
  result.unchanged.push(...lifecycle.unchanged);
  result.skipped.push(...lifecycle.skipped);
}

export async function collectLiveOperationalHealthSnapshot(): Promise<OperationalHealthSnapshot> {
  const mongo = await checkMongoConnection();
  let email: Pick<EmailProviderHealth, "configured" | "healthy"> = {
    configured: false,
    healthy: false,
  };
  let emailEvidence: OperationalEvidenceState = "confirmed";
  try {
    const health = await getEmailProviderHealth();
    email = { configured: health.configured, healthy: health.healthy };
  } catch {
    emailEvidence = "unavailable";
  }

  let outbox: OutboxHealthStatus | null = null;
  let outboxEvidence: OperationalEvidenceState = "confirmed";
  try {
    outbox = await getOutboxHealthStatus();
  } catch {
    outboxEvidence = "unavailable";
  }

  const failed =
    outbox?.configured && outbox.stats && typeof outbox.stats.failed === "number"
      ? outbox.stats.failed
      : 0;
  const outboxAssessment = assessOutboxOperations({
    configured: outbox?.configured ?? false,
    enabled: outbox?.enabled ?? false,
    running: outbox?.running ?? false,
    stats: outbox?.stats
      ? { pending: outbox.stats.pending, failed: outbox.stats.failed }
      : null,
    oldestDuePendingCreatedAt: outbox?.oldestDuePendingCreatedAt ?? null,
    newestFailedAt: outbox?.newestFailedAt ?? null,
    lastDispatchErrorAt: outbox?.lastDispatchErrorAt ?? null,
  });
  if (outboxAssessment.severity === "unknown") {
    outboxEvidence = "unavailable";
  }

  return {
    // Align with /health/ready: durable plane readiness = Mongo connected.
    apiReady: mongo.connected,
    mongoConnected: mongo.connected,
    outboxFailedCount: failed,
    outboxDegradesApi: outboxAssessment.degradesApi,
    outboxSeverity: outboxAssessment.severity,
    email,
    evidence: {
      apiReady: "confirmed",
      mongodb: "confirmed",
      outbox: outboxEvidence,
      email: emailEvidence,
    },
  };
}

async function runOperationalEvaluation(
  deps: EvaluateAdminOperationalAlertsDeps,
): Promise<EvaluateAdminOperationalAlertsResult> {
  let snapshot: OperationalHealthSnapshot;
  try {
    snapshot = deps.collectSnapshot
      ? await deps.collectSnapshot()
      : await collectLiveOperationalHealthSnapshot();
  } catch {
    return emptyResult([], [...TRACKED_KEYS]);
  }

  const conditions = detectOperationalConditions(snapshot);
  const result = emptyResult(conditions, []);
  const lifecycleDeps: EvaluateAdminConditionIncidentsDeps = {
    ...deps,
    notificationType: "operational_alert",
    reprojectOnSeverityEscalation: false,
  };

  for (const key of TRACKED_KEYS) {
    if (evidenceForKey(snapshot, key) !== "confirmed") {
      result.skipped.push(key);
      continue;
    }
    const condition = conditions.find((entry) => entry.dedupeKey === key);
    const detection: AdminConditionDetection = {
      evidence: "confirmed",
      conditions: condition ? [toDetectedCondition(condition)] : [],
    };
    mergeLifecycle(
      result,
      await evaluateAdminConditionIncidents([key], detection, lifecycleDeps),
    );
  }

  return result;
}

/**
 * Evaluate health → open/escalate/recover incidents → fan-out Admin inbox rows.
 * Direct projection write (no domain/outbox event) to avoid recursion.
 */
export async function evaluateAdminOperationalAlerts(
  deps: EvaluateAdminOperationalAlertsDeps = {},
): Promise<EvaluateAdminOperationalAlertsResult> {
  const livePath =
    !deps.collectSnapshot &&
    !deps.incidentStore &&
    !deps.persistence &&
    !deps.listActiveAdminUserIds &&
    !deps.now &&
    !deps.createIncidentId;

  if (!livePath) {
    return runOperationalEvaluation(deps);
  }

  if (inFlight) {
    return inFlight;
  }

  inFlight = runOperationalEvaluation(deps).finally(() => {
    inFlight = null;
  });
  return inFlight;
}
