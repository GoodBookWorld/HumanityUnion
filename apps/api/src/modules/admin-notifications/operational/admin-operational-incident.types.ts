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
  /**
   * AUTO-07B.2A — open a new episode only when no active episode exists.
   * Returns the winning stored incident.
   */
  openIfClear(incident: AdminOperationalIncident): Promise<AdminOperationalIncident>;
  /**
   * AUTO-07B.2A — recover only the observed active episode.
   * Returns false when a newer episode is already active.
   */
  recoverIfActiveEpisode(
    dedupeKey: AdminConditionDedupeKey,
    incidentId: string,
    recovered: AdminOperationalIncident,
  ): Promise<boolean>;
  /**
   * AUTO-07B.2A — update only the observed active episode.
   * Returns false when recovery or a newer episode already won.
   */
  updateIfActiveEpisode(incident: AdminOperationalIncident): Promise<boolean>;
  clearForTests?(): void;
}
