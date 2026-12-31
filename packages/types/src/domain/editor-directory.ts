/**
 * HU-EDITOR-PANEL-02 — Editor-safe territorial directory projection.
 * Never includes email, phone, IP, auth internals, messages, or Membership applications.
 */

export type EditorDirectoryMembershipDesignation = "participant" | "member";

export interface EditorDirectoryEntry {
  readonly displayName: string;
  readonly publicName?: string;
  readonly publicProfileHref?: string;
  readonly countryCode?: string;
  readonly regionCode?: string;
  readonly communityCode?: string;
  readonly countryLabel?: string;
  readonly regionLabel?: string;
  readonly communityLabel?: string;
  readonly membershipDesignation: EditorDirectoryMembershipDesignation;
}

export interface EditorDirectoryCounts {
  /** People listed under current visibility, geography, search, and filters. */
  readonly visibleDirectoryTotal: number;
  readonly visibleParticipants: number;
  readonly visibleMembers: number;
  /**
   * Existing public country population statistics.
   * Distinct from visible-directory counts; includes people who are not directory-visible.
   */
  readonly countryPopulationParticipants: number;
  readonly countryPopulationMembers: number;
}

export interface EditorDirectoryResponse {
  readonly countryCode: string;
  readonly items: readonly EditorDirectoryEntry[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
  readonly hasMore: boolean;
  readonly counts: EditorDirectoryCounts;
}

export interface EditorDirectoryQuery {
  readonly search?: string;
  readonly regionCode?: string;
  readonly communityCode?: string;
  readonly membership?: EditorDirectoryMembershipDesignation;
  readonly limit?: number;
  readonly offset?: number;
}
