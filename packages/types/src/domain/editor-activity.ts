/**
 * HU-EDITOR-PANEL-04 — Editor notifications, moderation history, and Admin Editor Activity.
 *
 * Editor notifications use an isolated recipient model. Admin operational inbox rows
 * are never projected to Editors. History and activity are safe projections of
 * administration_audit_log; missing historical fields stay distinguishable.
 */

import type { AdministrationAuditAction } from "./administration.js";

export const EDITOR_NOTIFICATION_TYPES = [
  "initiative_published",
  "public_choice_published",
  "initiative_republished",
  "public_choice_republished",
  "country_people_changed",
] as const;

export type EditorNotificationType = (typeof EDITOR_NOTIFICATION_TYPES)[number];

export type EditorNotificationSeverity = "info" | "warning";

export interface EditorNotification {
  readonly editorNotificationId: string;
  readonly recipientParticipantId: string;
  readonly recipientGrantId: string;
  readonly countryCode: string;
  readonly type: EditorNotificationType;
  readonly createdAt: string;
  readonly title: string;
  readonly description?: string;
  readonly targetLabel?: string;
  readonly targetHref?: string;
  readonly requiredCapability?: string;
  readonly sourceEventId: string;
  readonly severity?: EditorNotificationSeverity;
  readonly dismissedAt?: string;
  readonly expireAt?: string;
}

export interface EditorNotificationListResponse {
  readonly notifications: readonly EditorNotification[];
  readonly countryCode: string;
}

export interface EditorNotificationCountResponse {
  readonly count: number;
  readonly countryCode: string;
}

export const EDITOR_ACTIVITY_ACTIONS: readonly AdministrationAuditAction[] = [
  "editor.moderation.block",
  "editor.moderation.unblock",
  "editor.initiative.update",
  "editor.initiative.republish",
  "editor.public_choice.update",
  "editor.public_choice.republish",
  "editor.public_choice.candidate.update",
  "country_affiliation.create",
  "country_affiliation.update",
  "country_affiliation.activate",
  "country_affiliation.deactivate",
  "country_affiliation.delete",
  "media_resource.create",
  "media_resource.update",
  "media_resource.activate",
  "media_resource.deactivate",
  "media_resource.delete",
  "beta.invite.create",
  "beta.invite.revoke",
  "blog.publish",
  "blog.publish_after_safety_review",
  "blog.archive",
  "blog.draft_discarded",
  "blog.update_published",
  "blog.published_correction_started",
  "blog.comment.moderate",
  "author.block",
  "author.unblock",
  "publication.block",
  "publication.unblock",
] as const;

export interface EditorModerationHistoryItem {
  readonly auditId: string;
  readonly createdAt: string;
  readonly action: AdministrationAuditAction;
  readonly actionLabel: string;
  readonly targetType: string;
  readonly targetId: string;
  readonly targetLabel: string;
  readonly targetHref: string | null;
  readonly reason: string | null;
  readonly outcome: string | null;
  readonly countryCode: string | null;
  readonly territoryRecorded: boolean;
  readonly grantId: string | null;
}

export interface EditorModerationHistoryResponse {
  readonly items: readonly EditorModerationHistoryItem[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
  readonly hasMore: boolean;
  readonly countryCode: string;
  readonly availableActions: readonly AdministrationAuditAction[];
}

export interface AdminEditorActivityItem {
  readonly auditId: string;
  readonly createdAt: string;
  readonly editorParticipantId: string;
  readonly editorLabel: string;
  readonly action: AdministrationAuditAction;
  readonly actionLabel: string;
  readonly targetType: string;
  readonly targetId: string;
  readonly targetLabel: string;
  readonly targetHref: string | null;
  readonly reason: string | null;
  readonly outcome: string | null;
  readonly countryCode: string | null;
  readonly territoryRecorded: boolean;
  readonly grantId: string | null;
  readonly grantStatusAtRead: "ACTIVE" | "INACTIVE" | "missing";
}

export interface AdminEditorActivityResponse {
  readonly items: readonly AdminEditorActivityItem[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
  readonly hasMore: boolean;
  readonly availableActions: readonly AdministrationAuditAction[];
}
