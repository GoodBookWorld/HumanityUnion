/**
 * Canonical Catalogue event name constants (v1.0 subset).
 * Full registry: engineering/CANONICAL_EVENT_CATALOGUE.md
 *
 * Infrastructure-only — business modules import these when publishing.
 */

export const CATALOGUE_EVENTS = {
  memberRegistered: "MemberRegistered",
  memberAuthenticated: "MemberAuthenticated",
  sessionEnded: "SessionEnded",
  memberVerified: "MemberVerified",
  memberProfileUpdated: "MemberProfileUpdated",
  responsibilityProfileUpdated: "ResponsibilityProfileUpdated",
  workspaceInitialized: "WorkspaceInitialized",
  workspacePreferencesUpdated: "WorkspacePreferencesUpdated",
  activityCreated: "ActivityCreated",
  activityRevised: "ActivityRevised",
  activityClosed: "ActivityClosed",
  discussionCreated: "DiscussionCreated",
  discussionOpened: "DiscussionOpened",
  discussionClosed: "DiscussionClosed",
  contributionAdded: "ContributionAdded",
  evidenceContributed: "EvidenceContributed",
  proposalSubmitted: "ProposalSubmitted",
  proposalCreated: "ProposalCreated",
  proposalRevised: "ProposalRevised",
  proposalWithdrawn: "ProposalWithdrawn",
  petitionSigned: "PetitionSigned",
  // Recovery Task 32 — Initiative Decision Vote durable producer.
  initiativeDecisionVoteCast: "InitiativeDecisionVoteCast",
  initiativeDecisionVoteChanged: "InitiativeDecisionVoteChanged",
  decisionApproved: "DecisionApproved",
  decisionRejected: "DecisionRejected",
  decisionReturnedForRevision: "DecisionReturnedForRevision",
  decisionOpened: "DecisionOpened",
  implementationStarted: "ImplementationStarted",
  implementationSuspended: "ImplementationSuspended",
  implementationCompleted: "ImplementationCompleted",
  impactRecorded: "ImpactRecorded",
  notificationDelivered: "NotificationDelivered",
  notificationRead: "NotificationRead",
  // Initiative Lifecycle Part A — universal stage publication event.
  initiativeLifecycleStagePublished: "InitiativeLifecycleStagePublished",
  // Blog Implementation Pack 02 — publishing domain events.
  blogPostSubmittedForReview: "BlogPostSubmittedForReview",
  blogPostChangesRequested: "BlogPostChangesRequested",
  blogPostPublished: "BlogPostPublished",
  /** Pack 16C/17D — HU social distribution intent (outbox); not a delivery confirmation. */
  blogPostSocialDistributionRequested: "BlogPostSocialDistributionRequested",
  blogPostEditoriallyDeclined: "BlogPostEditoriallyDeclined",
  blogPostArchived: "BlogPostArchived",
  blogAuthorCapabilityGranted: "BlogAuthorCapabilityGranted",
  /** Pack 21E — Admin queued a selected-subscriber Blog message for durable fan-out. */
  blogAdminSubscriberMessageQueued: "BlogAdminSubscriberMessageQueued",
  /** Pack 22E.1 — Blog subscriber confirmed (not_confirmed → subscribed). */
  blogSubscriptionConfirmed: "BlogSubscriptionConfirmed",
  /** Pack 22E.1 — Initiative reached projected/public publish (not draft create). */
  initiativePublished: "InitiativePublished",
  initiativeSocialPreviewRequested: "InitiativeSocialPreviewRequested",
  // Admin Foundation Pack 02 — immutable audit outbox signal.
  administrationAuditRecorded: "AdministrationAuditRecorded",
  /** Pack 02G Task 04 — durable content-translation warm work (not TranslationPublished/Corrected). */
  contentTranslationWarmRequested: "ContentTranslationWarmRequested",
  /**
   * HU-RRP-06C — Regional Representative application submitted or resubmitted
   * (durable Outbox signal for Pack 22E Admin Notification projection).
   */
  rrpApplicationSubmitted: "RrpApplicationSubmitted",
} as const;

export type CatalogueEventName = (typeof CATALOGUE_EVENTS)[keyof typeof CATALOGUE_EVENTS];
