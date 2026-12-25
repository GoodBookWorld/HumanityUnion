/**
 * AUTO-07B.2 — reusable administrative condition detector contract.
 * Detectors return authoritative evidence only. Unavailable evidence must not
 * be reported as a cleared condition.
 */
import type {
  AdminConditionDedupeKey,
  AdminNotificationSeverity,
} from "@hu/types";

export type AdminConditionEvidence = "confirmed" | "unavailable";

export interface DetectedAdminCondition {
  readonly dedupeKey: AdminConditionDedupeKey;
  readonly severity: AdminNotificationSeverity;
  readonly title: string;
  readonly targetLabel: string;
  readonly targetHref: string;
}

export interface AdminConditionDetection {
  readonly evidence: AdminConditionEvidence;
  readonly conditions: readonly DetectedAdminCondition[];
}

export interface EvaluateAdminConditionsResult {
  opened: string[];
  escalated: string[];
  recovered: string[];
  unchanged: string[];
  skipped: string[];
}
