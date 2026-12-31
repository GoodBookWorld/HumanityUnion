/**
 * Pack 12A — Delegated Editor grants.
 *
 * Editor is NOT an AuthUserAccountRole and NOT Admin Panel access.
 * Identity remains the canonical Participant (memberId).
 * One grant record per Participant; activate/deactivate without deleting.
 */

/** Stable capability IDs — never authorize by display labels. */
export type EditorCapabilityId =
  | "INITIATIVE_EDIT"
  | "INITIATIVE_MODERATE"
  | "PUBLIC_CHOICE_EDIT"
  | "PUBLIC_CHOICE_MODERATE"
  | "PUBLISHING_EDIT"
  | "MEDIA_RESOURCE_EDIT"
  | "COUNTRY_PEOPLE_EDIT"
  | "BETA_ACCESS_EDIT"
  | "ANALYTICS_TRAFFIC_READ"
  | "ANALYTICS_PAGES_READ"
  | "DIRECTORY_READ"
  | "CIVIC_ACTIVITY_READ"
  | "GEO_DEVELOPMENT_READ"
  | "EDITOR_NOTIFICATIONS_READ"
  | "RRP_OVERVIEW_READ"
  | "MODERATION_HISTORY_READ";

export const EDITOR_CAPABILITY_IDS: readonly EditorCapabilityId[] = [
  "INITIATIVE_EDIT",
  "INITIATIVE_MODERATE",
  "PUBLIC_CHOICE_EDIT",
  "PUBLIC_CHOICE_MODERATE",
  "PUBLISHING_EDIT",
  "MEDIA_RESOURCE_EDIT",
  "COUNTRY_PEOPLE_EDIT",
  "BETA_ACCESS_EDIT",
  "ANALYTICS_TRAFFIC_READ",
  "ANALYTICS_PAGES_READ",
  "DIRECTORY_READ",
  "CIVIC_ACTIVITY_READ",
  "GEO_DEVELOPMENT_READ",
  "EDITOR_NOTIFICATIONS_READ",
  "RRP_OVERVIEW_READ",
  "MODERATION_HISTORY_READ",
] as const;

/**
 * Production Completion Pack 01 — PUBLISHING_EDIT is assignable.
 * Compatibility bridge: ACTIVE Editor grants with PUBLISHING_EDIT grant BlogCapability
 * "editor" via resolveBlogCapabilities (legacy Blog editor/administrator grants remain valid).
 *
 * HU-EDITOR-PANEL-02 — later-task capabilities remain assignable contracts, but
 * unfinished features are not exposed as Editor Panel tools until activated.
 */
export const EDITOR_ASSIGNABLE_CAPABILITY_IDS: readonly EditorCapabilityId[] =
  EDITOR_CAPABILITY_IDS;

/** HU-EDITOR-PANEL-02 — initially supported for COUNTRY grants only. */
export const EDITOR_COUNTRY_ONLY_CAPABILITY_IDS: readonly EditorCapabilityId[] = [
  "ANALYTICS_TRAFFIC_READ",
  "ANALYTICS_PAGES_READ",
  "DIRECTORY_READ",
  "CIVIC_ACTIVITY_READ",
  "GEO_DEVELOPMENT_READ",
  "EDITOR_NOTIFICATIONS_READ",
  "RRP_OVERVIEW_READ",
  "MODERATION_HISTORY_READ",
] as const;

/**
 * Capabilities whose Editor Panel tools are activated in the current release.
 * Later-task IDs stay in the grant contract without becoming clickable tools.
 */
export const EDITOR_ACTIVATED_PANEL_CAPABILITY_IDS: readonly EditorCapabilityId[] = [
  "INITIATIVE_EDIT",
  "INITIATIVE_MODERATE",
  "PUBLIC_CHOICE_EDIT",
  "PUBLIC_CHOICE_MODERATE",
  "PUBLISHING_EDIT",
  "MEDIA_RESOURCE_EDIT",
  "COUNTRY_PEOPLE_EDIT",
  "BETA_ACCESS_EDIT",
  "DIRECTORY_READ",
  "ANALYTICS_TRAFFIC_READ",
  "ANALYTICS_PAGES_READ",
  "CIVIC_ACTIVITY_READ",
  "GEO_DEVELOPMENT_READ",
  "RRP_OVERVIEW_READ",
  "EDITOR_NOTIFICATIONS_READ",
  "MODERATION_HISTORY_READ",
] as const;

export const EDITOR_CAPABILITY_LABELS: Record<EditorCapabilityId, string> = {
  INITIATIVE_EDIT: "Initiatives",
  INITIATIVE_MODERATE: "Moderate Initiatives",
  PUBLIC_CHOICE_EDIT: "Public Choice",
  PUBLIC_CHOICE_MODERATE: "Moderate Public Choice",
  PUBLISHING_EDIT: "Edit publications",
  MEDIA_RESOURCE_EDIT: "Media Resources",
  COUNTRY_PEOPLE_EDIT: "Country Team & Partners",
  BETA_ACCESS_EDIT: "Beta Access",
  ANALYTICS_TRAFFIC_READ: "Traffic Analytics",
  ANALYTICS_PAGES_READ: "Page Analytics",
  DIRECTORY_READ: "Participants & Members",
  CIVIC_ACTIVITY_READ: "Civic Activity Analytics",
  GEO_DEVELOPMENT_READ: "Geographic Development",
  EDITOR_NOTIFICATIONS_READ: "Editor Notifications",
  RRP_OVERVIEW_READ: "Regional Development Program",
  MODERATION_HISTORY_READ: "Moderation History",
};

export const EDITOR_CAPABILITY_GROUPS: readonly {
  readonly id: "editing" | "territorial-read";
  readonly capabilityIds: readonly EditorCapabilityId[];
}[] = [
  {
    id: "editing",
    capabilityIds: [
      "INITIATIVE_EDIT",
      "INITIATIVE_MODERATE",
      "PUBLIC_CHOICE_EDIT",
      "PUBLIC_CHOICE_MODERATE",
      "PUBLISHING_EDIT",
      "MEDIA_RESOURCE_EDIT",
      "COUNTRY_PEOPLE_EDIT",
      "BETA_ACCESS_EDIT",
    ],
  },
  {
    id: "territorial-read",
    capabilityIds: EDITOR_COUNTRY_ONLY_CAPABILITY_IDS,
  },
] as const;

export function isEditorCountryOnlyCapability(
  capability: EditorCapabilityId,
): boolean {
  return (EDITOR_COUNTRY_ONLY_CAPABILITY_IDS as readonly string[]).includes(capability);
}

export function isEditorActivatedPanelCapability(
  capability: EditorCapabilityId,
): boolean {
  return (EDITOR_ACTIVATED_PANEL_CAPABILITY_IDS as readonly string[]).includes(capability);
}

export type EditorGrantStatus = "ACTIVE" | "INACTIVE";

export type EditorGeographicScopeLevel = "WORLD" | "COUNTRY" | "REGION" | "CITY";

/** Canonical geographic editing scope (codes from @hu/geography). */
export interface EditorGeographicScope {
  readonly level: EditorGeographicScopeLevel;
  readonly countryCode?: string;
  readonly regionCode?: string;
  /** Canonical community slug when level is CITY. */
  readonly communityCode?: string;
}

/** Safe presentation of scope for Workspace / Admin (no internal audit IDs). */
export interface EditorGeographicScopePresentation extends EditorGeographicScope {
  readonly levelLabel: string;
  readonly summary: string;
  readonly detail: string;
}

/**
 * Persisted Editor grant — no duplicated profile/auth fields.
 * Resolve displayName/avatar from Participant Profile.
 */
export interface EditorGrantRecord {
  readonly editorGrantId: string;
  readonly participantId: string;
  readonly status: EditorGrantStatus;
  readonly capabilities: readonly EditorCapabilityId[];
  readonly geographicScope: EditorGeographicScope;
  readonly assignedByAdminParticipantId: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly activatedAt?: string;
  readonly deactivatedAt?: string;
}

/** Admin table / detail row with Profile identity resolved. */
export interface AdminEditorDirectoryItem {
  readonly editorGrantId: string;
  readonly participantId: string;
  readonly displayName: string;
  readonly uniqueName?: string;
  readonly email: string;
  readonly avatarUrl?: string;
  readonly status: EditorGrantStatus;
  readonly capabilities: readonly EditorCapabilityId[];
  readonly capabilityLabels: readonly string[];
  readonly geographicScope: EditorGeographicScopePresentation;
  readonly assignedByAdminParticipantId: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly activatedAt?: string;
  readonly deactivatedAt?: string;
}

/**
 * Pack 12E2 — Admin assign/update/activate/deactivate response.
 * Grant persistence is primary; notificationDelivered reports best-effort notify.
 */
export interface AdminEditorMutationResult extends AdminEditorDirectoryItem {
  readonly notificationDelivered: boolean;
}

export interface AdminEditorDirectoryResponse {
  readonly editors: readonly AdminEditorDirectoryItem[];
  readonly total: number;
  readonly activeCount: number;
  readonly limit: number;
  readonly offset: number;
  readonly hasMore: boolean;
}

export interface AdminEditorSummary {
  readonly total: number;
  readonly activeCount: number;
  readonly inactiveCount: number;
}

export interface AssignEditorGrantInput {
  readonly participantId: string;
  readonly capabilities: readonly EditorCapabilityId[];
  readonly geographicScope: EditorGeographicScope;
  readonly status?: EditorGrantStatus;
}

export interface UpdateEditorGrantInput {
  readonly capabilities?: readonly EditorCapabilityId[];
  readonly geographicScope?: EditorGeographicScope;
  readonly status?: EditorGrantStatus;
}

/**
 * Safe viewer projection for authenticated /me (no assignedBy / audit internals).
 * Present when the Participant has an Editor grant record (active or inactive).
 */
export interface EditorViewerProjection {
  readonly isEditor: true;
  readonly status: EditorGrantStatus;
  readonly capabilities: readonly EditorCapabilityId[];
  readonly geographicScope: EditorGeographicScopePresentation;
}

export interface NonEditorViewerProjection {
  readonly isEditor: false;
}

export type EditorViewerState = EditorViewerProjection | NonEditorViewerProjection;
