import type { PublicInitiativeExperienceProjection } from "./public-initiative-experience.js";

/**
 * Admin Foundation Pack 02 — Canonical capability & audit types.
 *
 * Does not introduce a second Participant identity.
 * BlogCapability grants remain authoritative for Blog until migration completes.
 */

/** Canonical capability identifiers (dotted). */
export type PlatformCapabilityId =
  | "blog.author"
  | "blog.trusted_author"
  | "blog.review"
  | "blog.publish"
  | "blog.comment.moderate"
  | "blog.author_application.review"
  | "blog.capability.manage"
  | "media.review"
  | "membership.review"
  | "safety.review"
  | "platform.audit.read"
  | "platform.capability.manage"
  | "platform.settings.manage"
  | "platform.admin"
  | "platform.ops.health.read"
  | "beta.invite.manage"
  | "institution.moderate";

export const PLATFORM_CAPABILITY_IDS: readonly PlatformCapabilityId[] = [
  "blog.author",
  "blog.trusted_author",
  "blog.review",
  "blog.publish",
  "blog.comment.moderate",
  "blog.author_application.review",
  "blog.capability.manage",
  "media.review",
  "membership.review",
  "safety.review",
  "platform.audit.read",
  "platform.capability.manage",
  "platform.settings.manage",
  "platform.admin",
  "platform.ops.health.read",
  "beta.invite.manage",
  "institution.moderate",
] as const;

export type CapabilityScopeType =
  | "global"
  | "blog"
  | "initiative"
  | "institution"
  | "surface";

export interface CapabilityScope {
  readonly scopeType: CapabilityScopeType;
  /** Required when scopeType is not global (except blog default). */
  readonly scopeId?: string;
}

/** Generalized platform capability grant (dual-read alongside blog_capability_grants). */
export type PlatformCapabilityGrantSource =
  | "application"
  | "admin_console"
  | "bootstrap"
  | "migration"
  | "role_compat"
  | "system";

export interface PlatformCapabilityGrant {
  readonly grantId: string;
  readonly participantId: string;
  readonly capability: PlatformCapabilityId;
  readonly scopeType: CapabilityScopeType;
  readonly scopeId?: string;
  readonly grantedByParticipantId: string;
  readonly grantedAt: string;
  readonly expiresAt?: string;
  readonly revokedAt?: string;
  readonly revokedByParticipantId?: string;
  readonly reason?: string;
  readonly source: PlatformCapabilityGrantSource;
}

/** Ownership is separate from administrative capabilities. */
export type OwnershipRelation =
  | "blog_post_author"
  | "initiative_steward"
  | "self_profile"
  | "self_resource";

export interface OwnershipCheck {
  readonly relation: OwnershipRelation;
  readonly actorParticipantId: string;
  readonly ownerParticipantId: string;
}

/** Append-only administration audit record. */
export type AdministrationAuditAction =
  | "capability.grant"
  | "capability.revoke"
  | "blog.author_application.decide"
  | "blog.author_application.submit"
  | "blog.author_application.reconcile"
  | "blog.author_application.recovery_reset"
  | "member_badge.application.save"
  | "member_badge.payment.completed"
  | "member_badge.fulfillment.shipped_marked"
  | "member_badge.fulfillment.shipped_unmarked"
  | "member_badge.fulfillment.delivered_marked"
  | "member_badge.fulfillment.delivered_unmarked"
  | "member_badge.fulfillment.label_emailed"
  | "rrp.application.review"
  | "rrp.application.approve_and_appoint"
  | "rrp.appointment.revoke"
  | "blog.publication_review.reconcile"
  | "blog.publish"
  | "blog.publish_after_safety_review"
  | "blog.archive"
  | "blog.draft_discarded"
  | "blog.update_published"
  | "blog.published_correction_started"
  | "blog.comment.moderate"
  | "author.block"
  | "author.unblock"
  | "publication.block"
  | "publication.unblock"
  | "safety.override"
  | "administration.bootstrap"
  | "initiative.visibility.hide"
  | "initiative.visibility.restore"
  | "initiative.administrative.block"
  | "initiative.administrative.unblock"
  | "public_choice.candidate.block"
  | "public_choice.candidate.unblock"
  | "editor.moderation.block"
  | "editor.moderation.unblock"
  | "editor.initiative.update"
  | "editor.initiative.republish"
  | "editor.public_choice.update"
  | "editor.public_choice.republish"
  | "editor.public_choice.candidate.update"
  | "media_resource.create"
  | "media_resource.update"
  | "media_resource.activate"
  | "media_resource.deactivate"
  | "media_resource.delete"
  | "blog.category.create"
  | "blog.category.update"
  | "blog.category.activate"
  | "blog.category.deactivate"
  | "blog.category.delete"
  | "blog.category.reorder"
  | "blog.subscription_settings.update"
  | "blog.subscriber.remove"
  | "blog.subscriber.manual_add"
  | "blog.subscriber_message.queue"
  | "blog.author.trusted_publishing.enable"
  | "blog.author.trusted_publishing.disable"
  | "platform.social_account.update"
  | "platform.social_account.clear"
  | "language_registry.create"
  | "language_registry.update"
  | "language_registry.enable"
  | "language_registry.disable"
  | "localization.gemini_pricing.update"
  | "localization.scoped_recovery.approve"
  | "localization.grouped_recovery.approve"
  | "localization.web_ui_catalog.write"
  | "terminology_glossary.update"
  | "brand_localization.create"
  | "brand_localization.update"
  | "brand_localization.publish"
  | "legal_localization.create"
  | "legal_localization.update"
  | "legal_localization.publish"
  | "platform.support_link.update"
  | "platform.support_link.clear"
  | "seo.page_override.create"
  | "seo.page_override.update"
  | "seo.page_override.clear"
  | "country_affiliation.create"
  | "country_affiliation.update"
  | "country_affiliation.activate"
  | "country_affiliation.deactivate"
  | "country_affiliation.delete"
  | "editor.assign"
  | "editor.update_permissions"
  | "editor.update_scope"
  | "editor.activate"
  | "editor.deactivate"
  | "beta.invite.create"
  | "beta.invite.revoke"
  | "participant.suspend"
  | "participant.restore"
  | "participant.suspension_review.submit"
  | "account.deletion.requested"
  | "account.deletion.confirmed"
  | "account.deletion.cancelled"
  | "account.deletion.finalized"
  | "assistant.operational_settings.update";

export interface AdministrationAuditRecord {
  readonly auditId: string;
  readonly actorParticipantId: string;
  readonly action: AdministrationAuditAction;
  readonly targetType: string;
  readonly targetId: string;
  readonly scope: CapabilityScope;
  readonly reason?: string;
  readonly beforeSummary?: string;
  readonly afterSummary?: string;
  readonly createdAt: string;
  readonly correlationId?: string;
  /** HU-EDITOR-PANEL-04 — grant identity captured at action time. */
  readonly actorEditorGrantId?: string;
  /** HU-EDITOR-PANEL-04 — authoritative grant territory captured at action time. */
  readonly actionTimeScopeLevel?: "WORLD" | "COUNTRY" | "REGION" | "CITY";
  readonly actionTimeCountryCode?: string;
  readonly actionTimeRegionCode?: string;
  readonly actionTimeCommunityCode?: string;
}

export interface AdministrationAuditAppendInput {
  readonly actorParticipantId: string;
  readonly action: AdministrationAuditAction;
  readonly targetType: string;
  readonly targetId: string;
  readonly scope?: CapabilityScope;
  readonly reason?: string;
  readonly beforeSummary?: string;
  readonly afterSummary?: string;
  readonly correlationId?: string;
  readonly actorEditorGrantId?: string;
  readonly actionTimeScopeLevel?: "WORLD" | "COUNTRY" | "REGION" | "CITY";
  readonly actionTimeCountryCode?: string;
  readonly actionTimeRegionCode?: string;
  readonly actionTimeCommunityCode?: string;
}

/** Pack 23E.3 — derived audit browser category (not persisted). */
export type AdminAuditCategory =
  | "participants"
  | "initiatives"
  | "publishing"
  | "subscribers"
  | "seo"
  | "membership"
  | "beta_access"
  | "platform"
  | "public_choice"
  | "administration"
  | "other";

/** Pack 23E.3 — safe Admin Audit browser row (no secrets / raw payloads). */
export interface AdminAuditBrowserItem {
  readonly auditId: string;
  readonly createdAt: string;
  readonly action: AdministrationAuditAction;
  readonly category: AdminAuditCategory;
  readonly actorLabel: string;
  readonly targetType: string;
  readonly targetId: string;
  readonly targetLabel: string;
  readonly targetHref: string | null;
  readonly safeSummary: string;
}

export interface AdminAuditBrowserResponse {
  readonly items: readonly AdminAuditBrowserItem[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
  readonly hasMore: boolean;
  /**
   * True when `q` forced a bounded newest-first scan (max 500) rather than a
   * full-collection search. Retention policy remains governance-owned (no TTL).
   */
  readonly searchBounded?: boolean;
}

/** Admin Panel Pack 03 — safe Participant directory row (never includes secrets). */
export interface AdminParticipantDirectoryItem {
  readonly userId: string;
  readonly memberId: string;
  readonly email: string;
  readonly displayName: string;
  readonly role: "member" | "admin";
  readonly status: "active" | "disabled";
  readonly emailVerificationStatus: string;
  readonly createdAt: string;
  readonly lastLoginAt?: string;
  readonly uniqueName?: string;
  readonly memberRecordStatus?: string;
  readonly verificationLevel?: string;
  readonly publicName?: string;
  readonly profileDisplayName?: string;
  readonly avatarUrl?: string;
  readonly membership?: {
    readonly cohortLabel: "Participant" | "Member";
    readonly status: string;
    readonly applicationStatus: string;
    readonly memberNumber: string | null;
  };
  /** Pack 25D — present when Membership filter is Member Badge Orders. */
  readonly memberBadgeOrder?: {
    readonly applicationId: string;
    readonly paymentStatus: string;
    readonly fulfillmentStatus: string;
    readonly shipped: boolean;
    readonly delivered: boolean;
    readonly paidAt: string | null;
    readonly updatedAt: string;
  };
  /** Pack 24B — present when account is suspended (auth status disabled). */
  readonly suspension?: AdminParticipantSuspensionSummary;
  /**
   * HU-RRP-03C — derived Applicant/Representative classifications.
   * Never includes DOB, funding amounts, or narrative fields.
   */
  readonly rrpSummary?: import("./rrp-appointment.js").AdminParticipantRrpSummary;
}

/** Pack 24B — three standard suspension reason codes. */
export const PARTICIPANT_SUSPENSION_REASON_CODES = [
  "community_standards_violation",
  "spam_or_abusive_activity",
  "security_or_account_integrity",
] as const;

export type ParticipantSuspensionReasonCode =
  (typeof PARTICIPANT_SUSPENSION_REASON_CODES)[number];

export type ParticipantSuspensionRecordStatus = "active" | "restored";

export type ParticipantSuspensionReviewRequestStatus = "pending" | "resolved";

export interface AdminParticipantSuspensionSummary {
  readonly suspensionId: string;
  readonly reasonCode: ParticipantSuspensionReasonCode;
  readonly suspendedAt: string;
  readonly hasPendingReview: boolean;
  readonly reviewRequestId?: string;
  readonly reviewExplanation?: string;
  readonly reviewSubmittedAt?: string;
}

export interface AdminParticipantSuspendInput {
  readonly reasonCode: ParticipantSuspensionReasonCode;
}

export interface AdminParticipantSuspendResult {
  readonly participantId: string;
  readonly suspensionId: string;
  readonly status: "disabled";
  readonly emailQueued: boolean;
  readonly emailWarning?: string;
}

export interface AdminParticipantRestoreResult {
  readonly participantId: string;
  readonly suspensionId: string;
  readonly status: "active";
  readonly emailQueued: boolean;
  readonly emailWarning?: string;
}

export interface ParticipantSuspensionReviewPublic {
  readonly displayName: string;
  readonly reasonLabel: string;
  readonly suspendedAt: string;
  readonly alreadySubmitted: boolean;
}

export interface ParticipantSuspensionReviewSubmitInput {
  readonly token: string;
  readonly explanation: string;
}

export interface ParticipantSuspensionReviewSubmitResult {
  readonly requestId: string;
  readonly status: "pending";
}

export interface AdminParticipantDirectoryResponse {
  readonly participants: readonly AdminParticipantDirectoryItem[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
  readonly hasMore: boolean;
}

/**
 * Pack 24A — Admin-only public-profile resolve result.
 * Never includes email, private fields, or Member.uniqueName.
 */
export interface AdminParticipantPublicProfileResolve {
  readonly publicName: string;
  readonly publicHref: string;
}

/** Admin Panel Pack 05 — safe Initiative directory row. */
export interface AdminInitiativeDirectoryItem {
  readonly initiativeId: string;
  readonly title: string;
  readonly stewardId: string;
  readonly stewardDisplayName: string;
  readonly stewardUniqueName?: string;
  readonly lifecyclePhase: string;
  readonly status: string;
  readonly visibility: "steward_only" | "public";
  readonly geography: {
    readonly region: string;
    readonly countrySlug?: string;
    readonly regionSlug?: string;
    readonly communitySlug?: string;
  };
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly publiclyProjected: boolean;
  readonly proposalCount: number;
  readonly decisionSummary: string | null;
  readonly civicArchiveState: "none" | "present";
  readonly integrityStatus: "ok" | "warning";
  /** Fix 08C / Pack 12C — soft-block with ADMIN|EDITOR provenance. */
  readonly administrativelyBlocked: boolean;
  readonly blockAuthority?: "ADMIN" | "EDITOR" | null;
  readonly blockLabel?: string | null;
}

export interface AdminInitiativeDirectoryAggregates {
  readonly total: number;
  readonly public: number;
  readonly nonPublic: number;
  readonly activeLifecycle: number;
  readonly archived: number;
  readonly proposals: number;
}

export interface AdminInitiativeDirectoryResponse {
  readonly initiatives: readonly AdminInitiativeDirectoryItem[];
  readonly aggregates: AdminInitiativeDirectoryAggregates;
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
  readonly hasMore: boolean;
}

export type AdminInitiativeLifecycleStageId =
  | "initiative"
  | "discussion"
  | "collaborative_analysis"
  | "improvement_proposals"
  | "revision"
  | "petition"
  | "decision_session"
  | "collective_decision"
  | "implementation_commitments"
  | "implementation_tracking"
  | "official_responses"
  | "public_impact"
  | "civic_archive";

export type AdminInitiativeLifecycleStageState =
  | "present"
  | "current"
  | "not_reached";

export interface AdminInitiativeLifecycleStage {
  readonly stageId: AdminInitiativeLifecycleStageId;
  readonly label: string;
  readonly state: AdminInitiativeLifecycleStageState;
  readonly evidence: string;
}

export interface AdminInitiativeIntegrityFinding {
  readonly code: string;
  readonly severity: "info" | "warning";
  readonly message: string;
}

export interface AdminInitiativeCivicRelationships {
  readonly proposalCount: number;
  readonly analysisCount: number;
  readonly revisionCount: number;
  readonly petitionStatus: string | null;
  readonly decisionSessionCount: number;
  readonly collectiveDecisionSummary: string | null;
  readonly commitmentCount: number;
  readonly trackingCount: number;
  readonly officialResponseCount: number;
  readonly publicImpactCount: number;
  readonly civicArchiveCount: number;
}

export interface AdminInitiativeDetail {
  readonly initiativeId: string;
  readonly title: string;
  /** Full stored description. Admin detail must not summarize this field. */
  readonly description: string;
  readonly descriptionPreview: string;
  readonly lifecycleProfile?: string;
  readonly stewardId: string;
  readonly stewardDisplayName: string;
  readonly stewardUniqueName?: string;
  readonly geography: AdminInitiativeDirectoryItem["geography"];
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly lifecyclePhase: string;
  readonly status: string;
  readonly visibility: "steward_only" | "public";
  readonly publiclyProjected: boolean;
  readonly publicUrl: string | null;
  readonly lifecycleStages: readonly AdminInitiativeLifecycleStage[];
  readonly relationships: AdminInitiativeCivicRelationships;
  readonly integrity: readonly AdminInitiativeIntegrityFinding[];
  /** Explicit admin visibility moderation availability. */
  readonly adminActions: {
    readonly canHideFromPublic: boolean;
    readonly canRestorePublicVisibility: boolean;
    readonly canBlock: boolean;
    readonly canUnblock: boolean;
  };
  /** Fix 08C — soft-block. */
  readonly administrativelyBlocked: boolean;
  readonly blockAuthority?: "ADMIN" | "EDITOR" | null;
  readonly blockLabel?: string | null;
}

/**
 * Administrator-only full-page read.
 * `administrativeBlockReason` is the stored internal reason, or null when none was recorded.
 * It is not part of the public Initiative projection.
 */
export interface AdminInitiativeExperienceView {
  readonly experience: PublicInitiativeExperienceProjection;
  readonly administrativelyBlocked: boolean;
  readonly administrativeBlockReason: string | null;
}

export interface AdminInitiativeVisibilityCommandResult {
  readonly initiativeId: string;
  readonly visibility: "steward_only" | "public";
  readonly publiclyProjected: boolean;
  readonly auditId: string;
}

export interface AdminInitiativeBlockCommandResult {
  readonly initiativeId: string;
  readonly administrativelyBlocked: boolean;
  readonly auditId: string;
}

/** Fix 08C — Admin Public Choice election directory row. */
export interface AdminPublicChoiceDirectoryItem {
  readonly initiativeId: string;
  readonly electionTitle: string;
  readonly countrySlug?: string;
  readonly stewardId: string;
  readonly stewardDisplayName: string;
  readonly stewardUniqueName?: string;
  readonly votingStatus: string;
  readonly openedAt?: string;
  readonly closesAt?: string;
  readonly closedAt?: string;
  readonly candidateCount: number;
  readonly effectiveVoterCount: number | null;
  readonly administrativelyBlocked: boolean;
  readonly blockAuthority?: "ADMIN" | "EDITOR" | null;
  readonly blockLabel?: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface AdminPublicChoiceDirectoryResponse {
  readonly elections: readonly AdminPublicChoiceDirectoryItem[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
  readonly hasMore: boolean;
}

export interface AdminPublicChoiceCandidateRow {
  readonly candidateId: string;
  readonly name: string;
  readonly photoUrl?: string;
  readonly campaignPageUrl?: string;
  readonly voteCount: number;
  readonly isBlocked: boolean;
  readonly blockAuthority?: "ADMIN" | "EDITOR" | null;
  readonly blockLabel?: string | null;
  readonly sortOrder: number;
}

export interface AdminPublicChoiceDetail {
  readonly initiativeId: string;
  readonly electionTitle: string;
  readonly descriptionPreview: string;
  readonly stewardId: string;
  readonly stewardDisplayName: string;
  readonly stewardUniqueName?: string;
  readonly countrySlug?: string;
  readonly votingStatus: string;
  readonly openedAt?: string;
  readonly closesAt?: string;
  readonly closedAt?: string;
  readonly decisionId: string | null;
  readonly candidateCount: number;
  readonly effectiveVoterCount: number | null;
  readonly administrativelyBlocked: boolean;
  readonly blockAuthority?: "ADMIN" | "EDITOR" | null;
  readonly blockLabel?: string | null;
  readonly publicUrl: string;
  readonly candidates: readonly AdminPublicChoiceCandidateRow[];
  readonly resultSummary: {
    readonly ballotMode: string;
    readonly totalEffectiveVoters: number | null;
    /** Support/oppose counts are null for candidate ballots. */
    readonly supportCount: number | null;
    readonly oppositionCount: number | null;
    readonly abstainCount: number | null;
    /** Present only for multi-candidate ballots whose aggregates were read. */
    readonly totalCandidateSelections?: number;
  };
}
