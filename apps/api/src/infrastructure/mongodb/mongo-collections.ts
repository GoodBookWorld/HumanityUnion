export const MONGO_COLLECTIONS = {
  initiatives: "initiatives",
  initiativeAnalyses: "initiative_analyses",
  initiativeImprovementProposals: "initiative_improvement_proposals",
  initiativeVersionRevisions: "initiative_version_revisions",
  initiativeRevisionDrafts: "initiative_revision_drafts",
  decisionSessions: "decision_sessions",
  initiativeCollectiveDecisions: "initiative_collective_decisions",
  initiativeDecisionVotes: "initiative_decision_votes",
  initiativeDecisionVoteHistory: "initiative_decision_vote_history",
  publicChoiceCandidates: "public_choice_candidates",
  publicChoiceElectionWriteBoundaries: "public_choice_election_write_boundaries",
  publicChoiceResultsSnapshots: "public_choice_results_snapshots",
  participationAreas: "participation_areas",
  participationAreaTransitions: "participation_area_transitions",
  civicActionPackages: "civic_action_packages",
  civicDeliveries: "civic_deliveries",
  civicDeliveryRecipients: "civic_delivery_recipients",
  officialResponses: "official_responses",
  officialResponseIdentities: "official_response_identities",
  officialResponseMetadata: "official_response_metadata",
  civicAccountabilities: "civic_accountabilities",
  civicAccountabilityEvents: "civic_accountability_events",
  initiativeImplementationCommitments: "initiative_implementation_commitments",
  initiativeImplementationTrackings: "initiative_implementation_trackings",
  implementationTrackingUpdates: "implementation_tracking_updates",
  initiativePublicImpacts: "initiative_public_impacts",
  publicImpactEvidence: "public_impact_evidence",
  publicCivicArchiveRecords: "public_civic_archive_records",
  publicNewsArticles: "public_news_articles",
  publicNewsSourceHealth: "public_news_source_health",
  publicNewsRefreshLease: "public_news_refresh_lease",
  mediaResources: "media_resources",
  mediaResourceTombstones: "media_resource_tombstones",
  countryAffiliations: "country_affiliations",
  civicCompatibilityReviews: "civic_compatibility_reviews",
  authUsers: "auth_users",
  authSessions: "auth_sessions",
  memberProfiles: "member_profiles",
  memberships: "memberships",
  membershipContributions: "membership_contributions",
  membershipWebhookEvents: "membership_webhook_events",
  memberBadgeContributions: "member_badge_contributions",
  memberBadgeApplications: "member_badge_applications",
  /** HU-RRP-02B — Regional Representative Program applications (private). */
  rrpApplications: "rrp_applications",
  /** HU-RRP-03C — country-scoped Representative appointments (private). */
  rrpAppointments: "rrp_appointments",
  /** HU-RRP-03C — durable post-approval Messages intents (idempotent). */
  rrpAppointmentMessageIntents: "rrp_appointment_message_intents",
  memberPreferences: "member_preferences",
  memberNotifications: "member_notifications",
  /** HU-NOTIF-02C.1 — durable email delivery intents for member_notifications. */
  memberNotificationEmailDeliveries: "member_notification_email_deliveries",
  /** HU-NOTIF-02C.1 — bounded gaps when notification/ledger dual-write is non-atomic. */
  memberNotificationEmailDeliveryGaps: "member_notification_email_delivery_gaps",
  /** HU-NOTIF-02C.4 — aggregate daily/weekly digest runs (stable digestId). */
  memberNotificationEmailDigestRuns: "member_notification_email_digest_runs",
  /** HU-NOTIF-02C.5 — multi-instance live send rate-limit counters. */
  memberNotificationEmailSendRateLimits: "member_notification_email_send_rate_limits",
  /** Pack 22E.1 — Admin Notification Center inbox (per-Admin projection rows). */
  adminNotifications: "admin_notifications",
  /** HU-EDITOR-PANEL-04 — isolated Country Editor notification inbox. */
  editorNotifications: "editor_notifications",
  /** Pack 22E.3 — operational incident state (separate from visible inbox rows). */
  adminOperationalIncidents: "admin_operational_incidents",
  memberReminders: "member_reminders",
  emailAuditRecords: "email_audit_records",
  emailVerificationTokens: "email_verification_tokens",
  emailConfirmationCodes: "email_confirmation_codes",
  emailConfirmationSendLog: "email_confirmation_send_log",
  betaInvites: "beta_invites",
  /** Pack 24B — Participant suspension records (review token hash only; never raw token). */
  participantSuspensions: "participant_suspensions",
  initiativeComments: "initiative_comments",
  initiativeCommentReactions: "initiative_comment_reactions",
  initiativeAnalysisReactions: "initiative_analysis_reactions",
  initiativeSupportRegisteredSignals: "initiative_support_registered_signals",
  initiativeSupportVisitorSignals: "initiative_support_visitor_signals",
  initiativeSupportBookmarks: "initiative_support_bookmarks",
  initiativeSupportViews: "initiative_support_views",
  civicNominations: "civic_nominations",
  civicNominationVotes: "civic_nomination_votes",
  civicNominationVoteHistory: "civic_nomination_vote_history",
  civicNominationVotingSessions: "civic_nomination_voting_sessions",
  members: "members",
  activities: "activities",
  discussions: "discussions",
  proposals: "proposals",
  decisions: "decisions",
  petitions: "petitions",
  petitionSignatures: "petition_signatures",
  outbox: "outbox",
  processedEvents: "processed_events",
  workspaceProjections: "workspace_projections",
  participantActions: "participant_actions",
  initiativeAllies: "initiative_allies",
  initiativeDiscussionProposalCandidates: "initiative_discussion_proposal_candidates",
  directConversations: "direct_conversations",
  directMessages: "direct_messages",
  initiativeCollaborationChannelMessages: "initiative_collaboration_channel_messages",
  initiativeCollaborationChannelReads: "initiative_collaboration_channel_reads",
  initiativeCollaborationSessions: "initiative_collaboration_sessions",
  initiativeCollaborationSessionAttendances: "initiative_collaboration_session_attendances",
  sharedDocuments: "shared_documents",
  mediaUploadRecords: "media_upload_records",
  initiativeSocialPreviews: "initiative_social_previews",
  initiativeImprovementProposalsCollections: "initiative_improvement_proposals_collections",
  initiativeProposalReactions: "initiative_proposal_reactions",
  initiativeRevisionReactions: "initiative_revision_reactions",
  initiativePetitionDrafts: "initiative_petition_drafts",
  /** HU-LC-05C.3 — independent Petition drafts keyed by draftId (many per Initiative). */
  initiativePetitionWorkingDrafts: "initiative_petition_working_drafts",
  /** HU-LC-05C.4A — at most three Petition slots (drafts + published Petitions) per Initiative. */
  initiativePetitionSlots: "initiative_petition_slots",
  initiativeDiscussionCompletions: "initiative_discussion_completions",

  initiativeDecisionSessionDrafts: "initiative_decision_session_drafts",
  initiativeDecisionSessionRecommendations: "initiative_decision_session_recommendations",
  initiativeCollectiveDecisionLifecycleDrafts: "initiative_collective_decision_lifecycle_drafts",
  initiativeImplementationCommitmentLifecycleDrafts: "initiative_implementation_commitment_lifecycle_drafts",
  initiativeImplementationCommitmentPackages: "initiative_implementation_commitment_packages",
  initiativeImplementationTrackingLifecycleDrafts: "initiative_implementation_tracking_lifecycle_drafts",
  initiativeImplementationTrackingPackages: "initiative_implementation_tracking_packages",
  initiativeOfficialResponseLifecycleDrafts: "initiative_official_response_lifecycle_drafts",
  initiativeOfficialResponsePackages: "initiative_official_response_packages",
  initiativeOfficialResponsePackageRecords: "initiative_official_response_package_records",
  initiativePublicImpactLifecycleDrafts: "initiative_public_impact_lifecycle_drafts",
  initiativePublicImpactReports: "initiative_public_impact_reports",
  initiativeCivicArchiveLifecycleDrafts: "initiative_civic_archive_lifecycle_drafts",
  initiativeCivicArchiveVersions: "initiative_civic_archive_versions",
  petitionVisitorSignals: "petition_visitor_signals",
  contentTranslations: "content_translations",
  /**
   * Reset 02 — current PUBLISHED pointer (unique entityType+entityId+locale).
   * Normal reads use this collection only — never history scans.
   */
  publishedLocalizedPresentationsCurrent: "published_localized_presentations_current",
  /** Reset 02 — BUILDING/FAILED/SUPERSEDED/history snapshots (not used by normal reads). */
  publishedLocalizedPresentationsHistory: "published_localized_presentations_history",
  /**
   * RESET 05C.1 — durable PLP auto-build work (pending/running/terminal).
   * Survives API restart; drain claims from this collection.
   */
  plpAutoBuildWork: "plp_auto_build_work",
  /**
   * RESET 05E.3 — durable thin_gemini provider cooldown / quota governor state.
   * Singleton per providerId; survives API restart.
   */
  plpThinGeminiProviderState: "plp_thin_gemini_provider_state",
  /** Pack 02B — Admin-managed Language Registry. */
  languageRegistry: "language_registry",
  /** Pack 02F — Canonical Terminology Glossary. */
  terminologyGlossary: "terminology_glossary",
  /** Pack 08I.2 — Admin-managed Brand Localization. */
  brandLocalization: "brand_localization",
  /** Pack 08I.5 — Admin-managed Legal Localization (counsel-approved). */
  legalLocalization: "legal_localization",
  /** Admin/persisted WEB_UI message packs for arbitrary Registry locales. */
  webUiMessagePacks: "web_ui_message_packs",
  /** Shared per-locale fence for catalog and fingerprint writes. */
  webUiCatalogWriteGuards: "web_ui_catalog_write_guards",
  /** Singleton WEB_UI discovery catalog baseline, advanced by verified API startup. */
  webUiDiscoveryBaseline: "web_ui_discovery_baseline",
  /** Singleton WEB_UI preparation ledger for runs, leases, reservations, and prepared outputs. */
  webUiPreparationLedger: "web_ui_preparation_ledger",
  webUiGeminiPricingPolicy: "web_ui_gemini_pricing_policy",
  /** Approved scoped CT/PLP runs and exact-identity concurrency fences; no queued payloads. */
  localizationRecoveryApprovals: "localization_recovery_approvals",
  /** Immutable WEB_UI translation review receipts, keyed by evidence digest. */
  webUiTranslationReviewApprovals: "web_ui_translation_review_approvals",
  /** Durable Admin language localization activation jobs (one active generation per locale). */
  languageActivationJobs: "language_activation_jobs",
  /** Step 15C — WEB_UI activation checkpoint manifests (child of activation job). */
  languageActivationWebUiCheckpoints: "language_activation_web_ui_checkpoints",
  /** Step 15C — WEB_UI activation per-batch translation results. */
  languageActivationWebUiBatches: "language_activation_web_ui_batches",
  blogPosts: "blog_posts",
  blogCategories: "blog_categories",
  blogSubscribers: "blog_subscribers",
  blogSubscriptionSettings: "blog_subscription_settings",
  /** EMAIL SECURITY 02B — durable Blog subscribe IP/email abuse counters (TTL). */
  blogSubscriptionAbuseCounters: "blog_subscription_abuse_counters",
  /** EMAIL SECURITY 02B — privacy-safe Blog subscribe security events (~90d TTL). */
  blogSubscriptionSecurityEvents: "blog_subscription_security_events",
  /** Pack 21D — (postId, subscriberId) publication email delivery ledger. */
  blogPublicationDeliveries: "blog_publication_deliveries",
  /** Pack 21E — Admin selected-subscriber message records. */
  blogAdminSubscriberMessages: "blog_admin_subscriber_messages",
  /** Pack 21E — (adminMessageId, subscriberId) delivery ledger. */
  blogAdminSubscriberMessageDeliveries: "blog_admin_subscriber_message_deliveries",
  blogCapabilityGrants: "blog_capability_grants",
  blogAuthorApplications: "blog_author_applications",
  blogComments: "blog_comments",
  blogReactions: "blog_reactions",
  // Admin Foundation Pack 02 — generalized grants + append-only audit.
  platformCapabilityGrants: "platform_capability_grants",
  administrationAuditLog: "administration_audit_log",
  // Pack 11C — first-party traffic analytics (stable names; 90d event TTL).
  trafficEvents: "traffic_events",
  trafficSessions: "traffic_sessions",
  // Pack 11D — long-lived daily aggregates + opaque visitor first-seen registry.
  trafficDailyAggregates: "traffic_daily_aggregates",
  trafficVisitorRegistry: "traffic_visitor_registry",
  // Pack 12A — delegated Editor grants (one record per Participant).
  editorGrants: "editor_grants",
  // Pack 17C — canonical Admin-managed official social account URLs (no credentials).
  platformSocialAccounts: "platform_social_accounts",
  // Production Completion Pack 01 — Admin-managed Support operational links (URLs only).
  platformSupportLinks: "platform_support_links",
  // SEO Pack 07 — sparse Admin page SEO overrides (non-Blog public pages).
  seoPageOverrides: "seo_page_overrides",
  // SEO-12B.1 — Google / Bing search performance (16-month daily TTL) and per-provider sync state.
  seoSearchDailyMetrics: "seo_search_daily_metrics",
  seoSearchSyncState: "seo_search_sync_state",
  // Integrity Media author ↔ Humanity Union member confirmation. Not profile data.
  externalAuthorLinks: "external_author_links",
  externalAuthorLinkResults: "external_author_link_results",
  externalAuthorLinkAudit: "external_author_link_audit",
  externalAuthorLinkRecoveryReceipts: "external_author_link_recovery_receipts",
  externalAuthorDisconnectEvents: "external_author_disconnect_events",
  externalAuthorDeletionReceipts: "external_author_deletion_receipts",
  externalAuthorDeletionTombstones: "external_author_deletion_tombstones",
  /** Same-author write fence shared by deletion and link creation. */
  externalAuthorDeletionGuards: "external_author_deletion_guards",
  externalAuthorProvisionAttempts: "external_author_provision_attempts",
  externalAuthorSsoGrants: "external_author_sso_grants",
  integrityMediaArticleDeliveries: "integrity_media_article_deliveries",
  // Integrity Media author-message delivery. Not the localization outbox.
  integrityMediaAuthorMessages: "integrity_media_author_messages",
  integrityMediaAuthorMessageAudit: "integrity_media_author_message_audit",
  // HU-MEM-04B — Web critical health events. Seven-day TTL plus a 100-document cap.
  webSystemHealthEvents: "web_system_health_events",
  /** HU-AI-06B — privacy-preserving Assistant daily aggregates. No raw interactions. */
  assistantAnalyticsDaily: "assistant_analytics_daily",
  /** HU-AI-06B — shared external-attempt reservations. Not an analytics record. */
  assistantExternalLimits: "assistant_external_limits",
} as const;

export type MongoCollectionName = (typeof MONGO_COLLECTIONS)[keyof typeof MONGO_COLLECTIONS];
