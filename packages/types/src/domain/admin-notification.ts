/**
 * Pack 22E.1 — Admin Notification Center inbox projection (not member_notifications).
 * Pack 22E.3 — operational_alert + optional severity + expireAt retention.
 *
 * Exists = visible in Admin inbox. Deleted = cleared. No read/archive/history states.
 */
export const ADMIN_NOTIFICATION_TYPES = [
  "participant_registered",
  "blog_subscriber_confirmed",
  "initiative_published",
  "public_choice_published",
  "blog_post_published",
  "operational_alert",
  /** Pack 24B — Participant submitted suspension review request. */
  "participant_suspension_review_requested",
  /** Pack 25C — Member Badge Application payment confirmed. */
  "member_badge_order_paid",
  /** IM–HU.07E.4G.9 — accepted Integrity Media author chat reply. */
  "integrity_media_author_message",
  /** HU-RRP-06C — Regional Representative application submitted or resubmitted. */
  "rrp_application_submitted",
  /** HU-LOCALIZATION-AUTO-07B.2 — actionable administrative condition. */
  "admin_condition",
] as const;

export type AdminNotificationType = (typeof ADMIN_NOTIFICATION_TYPES)[number];

export type AdminNotificationSeverity = "warning" | "critical";

export interface AdminNotification {
  adminNotificationId: string;
  recipientAdminUserId: string;
  type: AdminNotificationType;
  createdAt: string;
  title: string;
  actorLabel?: string;
  targetLabel?: string;
  targetHref?: string;
  sourceEventId?: string;
  dedupeKey?: string;
  /** Pack 22E.3 / AUTO-07B.2 — ops and condition alerts. */
  severity?: AdminNotificationSeverity;
  /**
   * Pack 22E.3 — Mongo TTL bound (90 days). Cleared rows are hard-deleted;
   * uncleared rows expire via TTL index on this field.
   */
  expireAt?: string;
}

export interface AdminNotificationListResponse {
  notifications: AdminNotification[];
}

export interface AdminNotificationCountResponse {
  count: number;
}

/** Pack 22E.3 — operational incident keys (stable). */
export const ADMIN_OPS_DEDUPE_KEYS = [
  "ops:api-readiness",
  "ops:mongodb",
  "ops:outbox-failed",
  "ops:email",
] as const;

export type AdminOpsDedupeKey = (typeof ADMIN_OPS_DEDUPE_KEYS)[number];

/** AUTO-07B.2 — localization condition keys (stable). */
export const ADMIN_LOCALIZATION_DEDUPE_KEYS = [
  "loc:pricing",
  "loc:ui-issues",
  "loc:ui-reviews",
] as const;

export type AdminLocalizationDedupeKey = (typeof ADMIN_LOCALIZATION_DEDUPE_KEYS)[number];

/** AUTO-07B.4B — Search, WEB memory, and production SEO condition keys (stable). */
export const ADMIN_EXTENDED_DEDUPE_KEYS = [
  "search:google",
  "search:bing",
  "search:google-sitemaps",
  "web:memory",
  "seo:production-origin",
  "seo:production-indexing",
] as const;

export type AdminExtendedDedupeKey = (typeof ADMIN_EXTENDED_DEDUPE_KEYS)[number];

/** Extensible incident identity. Future sources add keys without a new store. */
export type AdminConditionDedupeKey =
  | AdminOpsDedupeKey
  | AdminLocalizationDedupeKey
  | AdminExtendedDedupeKey
  | (string & {});
