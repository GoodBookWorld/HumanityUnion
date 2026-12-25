/**
 * AUTO-07B.2 — shared incident lifecycle for actionable Admin conditions.
 * Reuses the Pack 22E.3 incident store and inbox projection.
 */
import { randomUUID } from "node:crypto";

import type { AdminConditionDedupeKey, AdminNotificationSeverity } from "@hu/types";

import {
  ADMIN_NOTIFICATION_RETENTION_DAYS,
  deleteAdminNotificationsBySourceEventId,
  projectAdminNotificationForAdmins,
  updateAdminNotificationsBySourceEventId,
  type AdminNotificationProjectionDeps,
} from "../admin-notification.service.js";
import { resolveAdminOperationalIncidentStore } from "../operational/admin-operational-incident.store.js";
import type { AdminOperationalIncident } from "../operational/admin-operational-incident.types.js";
import type {
  AdminConditionDetection,
  DetectedAdminCondition,
  EvaluateAdminConditionsResult,
} from "./admin-condition.types.js";

export interface EvaluateAdminConditionIncidentsDeps extends AdminNotificationProjectionDeps {
  incidentStore?: ReturnType<typeof resolveAdminOperationalIncidentStore>;
  now?: () => string;
  createIncidentId?: () => string;
}

function incidentExpireAt(fromIso: string, days = ADMIN_NOTIFICATION_RETENTION_DAYS): string {
  const base = new Date(fromIso).getTime();
  const t = Number.isFinite(base) ? base : Date.now();
  return new Date(t + days * 24 * 60 * 60 * 1000).toISOString();
}

export function sourceEventIdForCondition(
  dedupeKey: AdminConditionDedupeKey,
  incidentId: string,
): string {
  return `${dedupeKey}:${incidentId}`;
}

function severityRank(severity: AdminNotificationSeverity): number {
  return severity === "critical" ? 2 : 1;
}

async function projectCondition(
  condition: DetectedAdminCondition,
  incidentId: string,
  createdAt: string,
  deps: EvaluateAdminConditionIncidentsDeps,
): Promise<void> {
  await projectAdminNotificationForAdmins(
    {
      type: "admin_condition",
      title: condition.title,
      targetLabel: condition.targetLabel,
      targetHref: condition.targetHref,
      sourceEventId: sourceEventIdForCondition(condition.dedupeKey, incidentId),
      dedupeKey: condition.dedupeKey,
      severity: condition.severity,
      createdAt,
    },
    deps,
  );
}

export async function evaluateAdminConditionIncidents(
  trackedKeys: readonly AdminConditionDedupeKey[],
  detection: AdminConditionDetection,
  deps: EvaluateAdminConditionIncidentsDeps = {},
): Promise<EvaluateAdminConditionsResult> {
  const result: EvaluateAdminConditionsResult = {
    opened: [],
    escalated: [],
    recovered: [],
    unchanged: [],
    skipped: [],
  };

  if (detection.evidence !== "confirmed") {
    result.skipped.push(...trackedKeys);
    return result;
  }

  const now = deps.now?.() ?? new Date().toISOString();
  const store = deps.incidentStore ?? resolveAdminOperationalIncidentStore();

  for (const key of trackedKeys) {
    const existing = await store.findByDedupeKey(key);
    const condition = detection.conditions.find((entry) => entry.dedupeKey === key);

    if (condition) {
      if (!existing || existing.state === "recovered") {
        const incidentId = deps.createIncidentId?.() ?? randomUUID();
        const incident: AdminOperationalIncident = {
          dedupeKey: key,
          incidentId,
          state: "active",
          severity: condition.severity,
          title: condition.title,
          targetLabel: condition.targetLabel,
          targetHref: condition.targetHref,
          openedAt: now,
          lastEvaluatedAt: now,
          expireAt: incidentExpireAt(now),
        };
        await store.upsert(incident);
        const stored = await store.findByDedupeKey(key);
        const openId =
          stored?.state === "active" && stored.incidentId ? stored.incidentId : incidentId;
        await projectCondition(condition, openId, now, deps);
        result.opened.push(key);
        continue;
      }

      const severityEscalated =
        severityRank(condition.severity) > severityRank(existing.severity);
      const presentationChanged =
        severityEscalated ||
        condition.severity !== existing.severity ||
        condition.targetLabel !== existing.targetLabel ||
        condition.title !== (existing.title ?? condition.title);

      await store.upsert({
        ...existing,
        severity: condition.severity,
        title: condition.title,
        targetLabel: condition.targetLabel,
        targetHref: condition.targetHref,
        lastEvaluatedAt: now,
        expireAt: incidentExpireAt(existing.openedAt),
      });

      if (presentationChanged) {
        const sourceEventId = sourceEventIdForCondition(key, existing.incidentId);
        await updateAdminNotificationsBySourceEventId(
          {
            sourceEventId,
            title: condition.title,
            targetLabel: condition.targetLabel,
            severity: condition.severity,
          },
          deps,
        );
      }

      if (severityEscalated) {
        // Recreate rows for Admins who dismissed the previous warning.
        await projectCondition(condition, existing.incidentId, existing.openedAt, deps);
        result.escalated.push(key);
      } else if (presentationChanged) {
        result.escalated.push(key);
      } else {
        result.unchanged.push(key);
      }
      continue;
    }

    if (existing?.state === "active") {
      await store.upsert({
        ...existing,
        state: "recovered",
        recoveredAt: now,
        lastEvaluatedAt: now,
        expireAt: incidentExpireAt(now, 7),
      });
      await deleteAdminNotificationsBySourceEventId(
        sourceEventIdForCondition(key, existing.incidentId),
        deps,
      );
      result.recovered.push(key);
    } else if (existing) {
      await store.upsert({
        ...existing,
        lastEvaluatedAt: now,
      });
    }
  }

  return result;
}
