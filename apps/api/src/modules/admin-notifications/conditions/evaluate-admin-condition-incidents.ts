/**
 * AUTO-07B.2 / AUTO-07B.2A — shared incident lifecycle for Admin condition alerts.
 * Reuses the Pack 22E.3 incident store and inbox projection.
 */
import { randomUUID } from "node:crypto";

import type {
  AdminConditionDedupeKey,
  AdminNotificationSeverity,
  AdminNotificationType,
} from "@hu/types";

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
  /** Defaults to admin_condition. Operational alerts keep Pack 22E.3 type. */
  notificationType?: Extract<AdminNotificationType, "admin_condition" | "operational_alert">;
  /**
   * Localization conditions re-notify dismissed Admins on severity escalation.
   * Operational alerts keep Pack 22E.3 presentation updates on remaining rows.
   */
  reprojectOnSeverityEscalation?: boolean;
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
      type: deps.notificationType ?? "admin_condition",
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

async function recoverEpisode(
  existing: AdminOperationalIncident,
  now: string,
  store: ReturnType<typeof resolveAdminOperationalIncidentStore>,
  deps: EvaluateAdminConditionIncidentsDeps,
): Promise<boolean> {
  const recovered: AdminOperationalIncident = {
    ...existing,
    state: "recovered",
    recoveredAt: now,
    lastEvaluatedAt: now,
    expireAt: incidentExpireAt(now, 7),
  };
  const recoveredNow = await store.recoverIfActiveEpisode(
    existing.dedupeKey,
    existing.incidentId,
    recovered,
  );
  if (recoveredNow) {
    await deleteAdminNotificationsBySourceEventId(
      sourceEventIdForCondition(existing.dedupeKey, existing.incidentId),
      deps,
    );
    return true;
  }

  const latest = await store.findByDedupeKey(existing.dedupeKey);
  if (latest?.incidentId === existing.incidentId && latest.state === "recovered") {
    await deleteAdminNotificationsBySourceEventId(
      sourceEventIdForCondition(existing.dedupeKey, existing.incidentId),
      deps,
    );
    return true;
  }

  return false;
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
  const reprojectOnSeverityEscalation = deps.reprojectOnSeverityEscalation ?? true;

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
        const stored = await store.openIfClear(incident);
        const openId =
          stored.state === "active" && stored.incidentId ? stored.incidentId : incidentId;
        await projectCondition(condition, openId, stored.openedAt || now, deps);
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

      const updated = await store.updateIfActiveEpisode({
        ...existing,
        severity: condition.severity,
        title: condition.title,
        targetLabel: condition.targetLabel,
        targetHref: condition.targetHref,
        lastEvaluatedAt: now,
        expireAt: incidentExpireAt(existing.openedAt),
      });

      if (!updated) {
        const latest = await store.findByDedupeKey(key);
        if (!latest || latest.state === "recovered") {
          const incidentId = deps.createIncidentId?.() ?? randomUUID();
          const stored = await store.openIfClear({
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
          });
          const openId =
            stored.state === "active" && stored.incidentId ? stored.incidentId : incidentId;
          await projectCondition(condition, openId, stored.openedAt || now, deps);
          result.opened.push(key);
          continue;
        }
        await projectCondition(condition, latest.incidentId, latest.openedAt, deps);
        result.unchanged.push(key);
        continue;
      }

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

      if (severityEscalated && reprojectOnSeverityEscalation) {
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
      const recovered = await recoverEpisode(existing, now, store, deps);
      if (recovered) {
        result.recovered.push(key);
      }
    }
  }

  return result;
}
