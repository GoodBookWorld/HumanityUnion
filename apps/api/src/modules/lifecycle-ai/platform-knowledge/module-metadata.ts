import type {
  PlatformKnowledgeAudience,
  PlatformKnowledgeIntentId,
  PlatformKnowledgeModuleMetadata,
  PlatformKnowledgeSourceKind,
  PlatformKnowledgeVisibility,
} from "./types.js";

/**
 * Explicit metadata for every active module.
 * Visibility is descriptive. Retrieval does not enforce it.
 */
function meta(input: {
  readonly intentIds: readonly PlatformKnowledgeIntentId[];
  readonly visibility: PlatformKnowledgeVisibility;
  readonly audiences: readonly PlatformKnowledgeAudience[];
    readonly sources: ReadonlyArray<readonly [PlatformKnowledgeSourceKind, string]>;
  readonly revision: number;
}): PlatformKnowledgeModuleMetadata {
  return {
    intentIds: input.intentIds,
    visibility: input.visibility,
    audiences: input.audiences,
    sourceRefs: input.sources.map(([kind, ref]) => ({ kind, ref })),
    revision: input.revision,
    status: "active",
  };
}

const publicAudience = ["anonymous", "participant"] as const;
const signedIn = ["participant"] as const;

export const PLATFORM_KNOWLEDGE_MODULE_METADATA: Readonly<
  Record<string, PlatformKnowledgeModuleMetadata>
> = {
  platform_identity: meta({
    intentIds: ["explain_platform"],
    visibility: "public",
    audiences: publicAudience,
    revision: 2,
    sources: [
      ["product_doc", "apps/api/src/modules/lifecycle-ai/platform-knowledge/modules/identity-workspace.ts"],
      ["catalog_key", "regionalProgramPublic.principles.legal"],
    ],
  }),
  society_identity: meta({
    intentIds: ["explain_society"],
    visibility: "public",
    audiences: publicAudience,
    revision: 1,
    sources: [["catalog_key", "regionalProgramPublic.principles.legal"]],
  }),
  institutions: meta({
    intentIds: ["explain_institutions"],
    visibility: "public",
    audiences: publicAudience,
    revision: 1,
    sources: [
      ["route", "/institutions"],
      ["catalog_key", "institutionsPublic.banner"],
    ],
  }),
  participant_member: meta({
    intentIds: ["explain_participant_member"],
    visibility: "public",
    audiences: publicAudience,
    revision: 5,
    sources: [["catalog_key", "membershipPublic.application.declareVoteWeight"]],
  }),
  membership: meta({
    intentIds: ["explain_membership"],
    visibility: "participant",
    audiences: signedIn,
    revision: 2,
    sources: [
      ["route", "/membership"],
      ["catalog_key", "membershipPublic.application.submit"],
    ],
  }),
  workspace: meta({
    intentIds: ["explain_workspace"],
    visibility: "participant",
    audiences: signedIn,
    revision: 2,
    sources: [
      ["route", "/workspace"],
      ["implementation", "apps/web/src/features/initiatives/components/WorkspaceNavigation.tsx"],
    ],
  }),
  profile: meta({
    intentIds: ["manage_profile"],
    visibility: "participant",
    audiences: signedIn,
    revision: 4,
    sources: [
      ["route", "/profile"],
      ["route", "/member"],
      ["implementation", "apps/web/src/features/member-profile/components/OwnerProfilePreview.tsx"],
      ["catalog_key", "memberProfile.sections.participation-area"],
    ],
  }),
  preferences: meta({
    intentIds: ["manage_preferences"],
    visibility: "participant",
    audiences: signedIn,
    revision: 2,
    sources: [["route", "/preferences"]],
  }),
  initiatives: meta({
    intentIds: ["explain_initiatives"],
    visibility: "public",
    audiences: publicAudience,
    revision: 3,
    sources: [
      ["registry", "packages/types/src/domain/initiative-lifecycle-stage.ts"],
      ["route", "/initiatives/create"],
      ["route", "/workspace/initiatives"],
      ["implementation", "apps/web/src/features/initiatives/components/StartNewInitiativeButton.tsx"],
      ["catalog_key", "initiativeExperience.manage.actions.publish"],
    ],
  }),
  discussion: meta({
    intentIds: ["explain_discussion"],
    visibility: "public",
    audiences: publicAudience,
    revision: 1,
    sources: [["registry", "packages/types/src/domain/initiative-lifecycle-stage.ts#discussion"]],
  }),
  collaboration: meta({
    intentIds: ["explain_collaboration"],
    visibility: "participant",
    audiences: signedIn,
    revision: 2,
    sources: [
      ["implementation", "apps/api/src/modules/shared-documents/shared-documents.validators.ts"],
      ["implementation", "apps/api/src/modules/shared-documents/shared-documents-access.ts"],
      ["catalog_key", "initiativeExperience.documents.hint"],
    ],
  }),
  allies: meta({
    intentIds: ["explain_allies"],
    visibility: "participant",
    audiences: signedIn,
    revision: 2,
    sources: [["implementation", "apps/api/src/modules/lifecycle-ai/platform-knowledge/modules/initiatives-collaboration.ts"]],
  }),
  messages: meta({
    intentIds: ["explain_messages"],
    visibility: "participant",
    audiences: signedIn,
    revision: 1,
    sources: [["route", "/workspace/messages"]],
  }),
  community_intelligence: meta({
    intentIds: ["explain_community_intelligence"],
    visibility: "public",
    audiences: publicAudience,
    revision: 1,
    sources: [["implementation", "apps/api/src/modules/lifecycle-ai/platform-knowledge/modules/initiatives-collaboration.ts"]],
  }),
  notifications: meta({
    intentIds: ["explain_notifications"],
    visibility: "participant",
    audiences: signedIn,
    revision: 1,
    sources: [["route", "/notifications"]],
  }),
  reminders: meta({
    intentIds: ["explain_reminders"],
    visibility: "participant",
    audiences: signedIn,
    revision: 2,
    sources: [["implementation", "apps/api/src/modules/lifecycle-ai/platform-knowledge/modules/notifications-privacy-safety.ts"]],
  }),
  privacy: meta({
    intentIds: ["explain_privacy"],
    visibility: "public",
    audiences: publicAudience,
    revision: 1,
    sources: [["route", "/privacy"]],
  }),
  media: meta({
    intentIds: ["explain_media"],
    visibility: "public",
    audiences: publicAudience,
    revision: 3,
    sources: [
      ["implementation", "apps/api/src/modules/media-upload/media-upload.validation.ts"],
      ["implementation", "apps/web/src/features/media-upload/media-upload-api.ts"],
      ["implementation", "apps/api/src/modules/media-upload/media-upload.routes.ts"],
    ],
  }),
  safety: meta({
    intentIds: ["explain_safety"],
    visibility: "public",
    audiences: publicAudience,
    revision: 1,
    sources: [["implementation", "apps/api/src/modules/lifecycle-ai/platform-knowledge/modules/notifications-privacy-safety.ts"]],
  }),
  assistant_capabilities: meta({
    intentIds: ["explain_assistant"],
    visibility: "public",
    audiences: publicAudience,
    revision: 2,
    sources: [["implementation", "apps/api/src/modules/lifecycle-ai/platform-knowledge/version.ts"]],
  }),
  lifecycle_overview: meta({
    intentIds: ["explain_lifecycle"],
    visibility: "public",
    audiences: publicAudience,
    revision: 3,
    sources: [
      ["registry", "packages/types/src/domain/initiative-lifecycle-profile.ts"],
      ["registry", "packages/types/src/domain/initiative-lifecycle-stage.ts"],
    ],
  }),
  lifecycle_initiative: meta({
    intentIds: ["explain_lifecycle"],
    visibility: "public",
    audiences: publicAudience,
    revision: 2,
    sources: [["registry", "packages/types/src/domain/initiative-lifecycle-stage.ts#initiative"]],
  }),
  lifecycle_discussion: meta({
    intentIds: ["explain_discussion"],
    visibility: "public",
    audiences: publicAudience,
    revision: 2,
    sources: [["registry", "packages/types/src/domain/initiative-lifecycle-profile.ts"]],
  }),
  lifecycle_analysis: meta({
    intentIds: ["explain_lifecycle"],
    visibility: "public",
    audiences: publicAudience,
    revision: 2,
    sources: [["registry", "packages/types/src/domain/initiative-lifecycle-stage.ts#analysis"]],
  }),
  lifecycle_proposal: meta({
    intentIds: ["submit_improvement_proposal"],
    visibility: "participant",
    audiences: ["participant", "steward"],
    revision: 2,
    sources: [
      ["registry", "packages/types/src/domain/initiative-lifecycle-stage.ts#proposal"],
      ["implementation", "apps/web/src/features/initiative-improvement-proposal/components/InitiativeImprovementProposalEditor.tsx"],
      ["implementation", "apps/web/src/features/initiative-improvement-proposal/components/InitiativeImprovementProposalStewardPanel.tsx"],
    ],
  }),
  lifecycle_revision: meta({
    intentIds: ["explain_revision_history"],
    visibility: "public",
    audiences: publicAudience,
    revision: 2,
    sources: [["registry", "packages/types/src/domain/initiative-lifecycle-profile.ts"]],
  }),
  lifecycle_petition: meta({
    intentIds: ["explain_petition", "sign_petition"],
    visibility: "public",
    audiences: publicAudience,
    revision: 5,
    sources: [
      ["implementation", "apps/api/src/modules/initiative-petition-slots/petition-slot.service.ts"],
      ["implementation", "apps/api/src/modules/petition/petition.helpers.ts"],
      ["catalog_key", "initiativeExperience.petitionSignature.withdraw"],
      ["implementation", "apps/web/src/features/petition/api.ts"],
    ],
  }),
  lifecycle_decision_session: meta({
    intentIds: ["explain_lifecycle"],
    visibility: "public",
    audiences: publicAudience,
    revision: 2,
    sources: [["registry", "packages/types/src/domain/initiative-lifecycle-stage.ts#decision_session"]],
  }),
  lifecycle_collective_decision: meta({
    intentIds: ["explain_lifecycle"],
    visibility: "public",
    audiences: publicAudience,
    revision: 2,
    sources: [["registry", "packages/types/src/domain/initiative-lifecycle-profile.ts"]],
  }),
  commitments: meta({
    intentIds: ["explain_lifecycle"],
    visibility: "participant",
    audiences: signedIn,
    revision: 1,
    sources: [["registry", "packages/types/src/domain/initiative-lifecycle-stage.ts#commitment"]],
  }),
  tracking: meta({
    intentIds: ["explain_lifecycle"],
    visibility: "participant",
    audiences: signedIn,
    revision: 2,
    sources: [["registry", "packages/types/src/domain/initiative-lifecycle-stage.ts#tracking"]],
  }),
  lifecycle_official_response: meta({
    intentIds: ["explain_lifecycle"],
    visibility: "public",
    audiences: publicAudience,
    revision: 3,
    sources: [["registry", "packages/types/src/domain/initiative-lifecycle-stage.ts#official_response"]],
  }),
  lifecycle_public_impact: meta({
    intentIds: ["explain_lifecycle"],
    visibility: "public",
    audiences: publicAudience,
    revision: 2,
    sources: [["registry", "packages/types/src/domain/initiative-lifecycle-stage.ts#public_impact"]],
  }),
  civic_archive: meta({
    intentIds: ["explain_lifecycle"],
    visibility: "public",
    audiences: publicAudience,
    revision: 2,
    sources: [
      ["route", "/civic-archive"],
      ["registry", "packages/types/src/domain/initiative-lifecycle-stage.ts#archive"],
    ],
  }),
  participation_representative: meta({
    intentIds: ["explain_participation"],
    visibility: "public",
    audiences: publicAudience,
    revision: 2,
    sources: [["implementation", "apps/api/src/modules/lifecycle-ai/platform-knowledge/modules/lifecycle-participation.ts"]],
  }),
  blog_publishing: meta({
    intentIds: ["manage_publication", "discard_publication_draft"],
    visibility: "participant",
    audiences: ["anonymous", "participant", "author", "trusted_author", "editor"],
    revision: 4,
    sources: [
      ["route", "/blog"],
      ["route", "/workspace/publishing"],
      ["catalog_key", "blogPublic.pageSubtitle"],
      ["implementation", "apps/api/src/modules/blog/blog.routes.ts"],
      ["registry", "packages/types/src/domain/blog.ts#BLOG_CATEGORIES"],
    ],
  }),
  blog_author_access: meta({
    intentIds: ["become_author"],
    visibility: "participant",
    audiences: ["participant", "author", "editor"],
    revision: 3,
    sources: [
      ["route", "/workspace/authoring"],
      ["route", "/workspace/editorial"],
      ["catalog_key", "authoringPage.application.submit"],
      ["registry", "packages/types/src/domain/blog.ts"],
    ],
  }),
  account_access: meta({
    intentIds: ["register_account", "verify_email", "sign_in", "sign_out"],
    visibility: "public",
    audiences: publicAudience,
    revision: 1,
    sources: [
      ["route", "/register"],
      ["route", "/login"],
      ["route", "/verify-email"],
      ["catalog_key", "auth.createAccount"],
    ],
  }),
  account_security: meta({
    intentIds: [
      "recover_password",
      "change_password",
      "change_email",
      "review_suspension",
      "delete_account",
      "restore_account",
    ],
    visibility: "public",
    audiences: publicAudience,
    revision: 2,
    sources: [
      ["route", "/password-reset"],
      ["route", "/account"],
      ["route", "/account/deletion/cancel"],
      ["route", "/account/suspension-review"],
      ["catalog_key", "auth.deleteAccountIntro"],
    ],
  }),
  public_choice: meta({
    intentIds: ["explain_public_choice", "vote_public_choice", "recall_public_choice"],
    visibility: "public",
    audiences: publicAudience,
    revision: 5,
    sources: [
      ["registry", "packages/types/src/domain/initiative-lifecycle-profile.ts"],
      ["registry", "packages/types/src/domain/public-choice-ballot-mode.ts"],
      ["registry", "packages/types/src/domain/public-choice-results-retention.ts"],
      ["implementation", "apps/api/src/modules/initiative-decision-vote/initiative-decision-vote.service.ts"],
      ["catalog_key", "initiativeExperience.publicChoice.candidateIntake.recall"],
      ["catalog_key", "initiativeExperience.publicChoice.results.disclaimerBody"],
      ["catalog_key", "initiativeExperience.publicChoice.election.resultsExpiredBody"],
    ],
  }),
  volunteer: meta({
    intentIds: ["volunteer"],
    visibility: "public",
    audiences: publicAudience,
    revision: 2,
    sources: [
      ["route", "/volunteer"],
      ["catalog_key", "volunteerPublic.lead"],
    ],
  }),
  regional_program: meta({
    intentIds: ["apply_regional_program"],
    visibility: "participant",
    audiences: publicAudience,
    revision: 4,
    sources: [
      ["route", "/regional-program"],
      ["catalog_key", "regionalProgramPublic.description"],
      ["catalog_key", "regionalProgramPublic.cta.joinDisclaimer"],
      ["implementation", "apps/api/src/modules/rrp-application/rrp-admin-conversation.resolution.ts"],
      ["catalog_key", "rrpApplication.intro"],
      ["catalog_key", "regionalProgramPublic.development.steps.team.body"],
      ["implementation", "apps/api/src/modules/rrp-application/rrp-application.constants.ts"],
    ],
  }),
  support: meta({
    intentIds: ["contact_support"],
    visibility: "public",
    audiences: publicAudience,
    revision: 1,
    sources: [
      ["route", "/support"],
      ["catalog_key", "supportPublic.statement"],
    ],
  }),
  search: meta({
    intentIds: ["search_platform"],
    visibility: "public",
    audiences: publicAudience,
    revision: 1,
    sources: [
      ["route", "/search"],
      ["catalog_key", "search.meta.description"],
    ],
  }),
  knowledge_center: meta({
    intentIds: ["explain_knowledge_center"],
    visibility: "public",
    audiences: publicAudience,
    revision: 1,
    sources: [
      ["route", "/knowledge"],
      ["catalog_key", "knowledgePublic.pageIntro"],
    ],
  }),
  integrity_media: meta({
    intentIds: ["connect_integrity_media"],
    visibility: "public",
    audiences: publicAudience,
    revision: 1,
    sources: [
      ["route", "/connect/integrity-media"],
      ["implementation", "apps/web/src/features/external-author-link/integrity-media-link-confirm-model.ts"],
    ],
  }),
};
