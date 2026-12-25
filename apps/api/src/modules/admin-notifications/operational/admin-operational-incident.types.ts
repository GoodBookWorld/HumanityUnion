/**
 * Pack 22E.3 — operational incident state (separate from visible Admin inbox rows).
 */
import type { AdminConditionDedupeKey, AdminNotificationSeverity } from "@hu/types";

export type AdminOperationalIncidentState = "active" | "recovered";

export interface AdminOperationalIncident {
  dedupeKey: AdminConditionDedupeKey;
  incidentId: string;
  state: AdminOperationalIncidentState;
  severity: AdminNotificationSeverity;
  targetLabel: string;
  title?: string;
  targetHref?: string;
  openedAt: string;
  recoveredAt?: string;
  lastEvaluatedAt: string;
  /** TTL for recovered incidents (and safety bound for active). */
  expireAt: string;
}

export interface AdminOperationalIncidentStore {
  findByDedupeKey(dedupeKey: AdminConditionDedupeKey): Promise<AdminOperationalIncident | null>;
  upsert(incident: AdminOperationalIncident): Promise<void>;
  clearForTests?(): void;
}
