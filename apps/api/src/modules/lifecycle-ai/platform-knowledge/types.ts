import type { HumanityUnionAssistantSurfaceId } from "@hu/types";

/**
 * Pack 05 / HU-AI-02C — canonical Humanity Union Platform Knowledge model.
 * Structured, versionable modules; never one enormous hardcoded dump.
 *
 * Visibility and audience fields describe who a future Assistant may address.
 * Retrieval in this phase does not enforce them.
 */

export const PLATFORM_KNOWLEDGE_INTENT_IDS = [
  "explain_platform",
  "explain_society",
  "explain_institutions",
  "explain_participant_member",
  "explain_membership",
  "register_account",
  "verify_email",
  "sign_in",
  "sign_out",
  "recover_password",
  "change_password",
  "change_email",
  "review_suspension",
  "delete_account",
  "restore_account",
  "manage_profile",
  "manage_preferences",
  "explain_workspace",
  "explain_initiatives",
  "explain_discussion",
  "explain_collaboration",
  "explain_allies",
  "explain_messages",
  "explain_community_intelligence",
  "explain_notifications",
  "explain_reminders",
  "explain_privacy",
  "explain_media",
  "explain_safety",
  "explain_assistant",
  "explain_lifecycle",
  "explain_revision_history",
  "submit_improvement_proposal",
  "explain_petition",
  "sign_petition",
  "explain_public_choice",
  "vote_public_choice",
  "recall_public_choice",
  "become_author",
  "manage_publication",
  "discard_publication_draft",
  "connect_integrity_media",
  "apply_regional_program",
  "volunteer",
  "contact_support",
  "search_platform",
  "explain_knowledge_center",
  "explain_participation",
] as const;

export type PlatformKnowledgeIntentId = (typeof PLATFORM_KNOWLEDGE_INTENT_IDS)[number];

export type PlatformKnowledgeVisibility = "public" | "participant";

export type PlatformKnowledgeAudience =
  | "anonymous"
  | "participant"
  | "author"
  | "trusted_author"
  | "editor"
  | "steward"
  | "administrator";

export type PlatformKnowledgeAuthentication = "anonymous" | "authenticated" | "either";

export type PlatformKnowledgeSourceKind =
  | "registry"
  | "route"
  | "catalog_key"
  | "implementation"
  | "product_doc";

export type PlatformKnowledgeStatus = "active" | "deprecated";

export type PlatformKnowledgeLifecycleProfile = "STANDARD" | "PUBLIC_CHOICE";

export type PlatformKnowledgeCategory =
  | "platform_identity"
  | "participant_member"
  | "workspace"
  | "profile"
  | "preferences"
  | "initiatives"
  | "discussion"
  | "collaboration"
  | "allies"
  | "messages"
  | "notifications"
  | "reminders"
  | "lifecycle"
  | "participation"
  | "privacy"
  | "media"
  | "safety"
  | "civic_archive"
  | "assistant_capabilities"
  | "commitments_tracking"
  | "community_intelligence"
  | "blog"
  | "account"
  | "public_participation"
  | "integrity_media";

export interface PlatformKnowledgeSourceRef {
  readonly kind: PlatformKnowledgeSourceKind;
  readonly ref: string;
}

export const PLATFORM_KNOWLEDGE_FACT_KINDS = [
  "definition",
  "permission",
  "restriction",
  "procedure",
  "route",
] as const;

export type PlatformKnowledgeFactKind = (typeof PLATFORM_KNOWLEDGE_FACT_KINDS)[number];

export type PlatformKnowledgeFactCoverage = "authoritative" | "legacy";

/**
 * One editable sentence inside a workflow.
 * A fact references clauseId. It does not store a second copy of text.
 */
export interface PlatformKnowledgeClause {
  readonly clauseId: string;
  readonly text: string;
}

export type PlatformKnowledgeWorkflowText = string | PlatformKnowledgeClause;

export interface PlatformKnowledgeWorkflow {
  readonly workflowId: string;
  readonly intentId: PlatformKnowledgeIntentId;
  readonly authentication: PlatformKnowledgeAuthentication;
  readonly audiences: readonly PlatformKnowledgeAudience[];
  readonly startRoute: string;
  readonly steps: readonly string[];
  readonly result: string;
  readonly restrictions: readonly string[];
  /** Existing WEB_UI keys for controls named in the steps. */
  readonly labelKeys: readonly string[];
}

export interface PlatformKnowledgeWorkflowDraft
  extends Omit<PlatformKnowledgeWorkflow, "steps" | "result" | "restrictions"> {
  readonly steps: readonly PlatformKnowledgeWorkflowText[];
  readonly result: PlatformKnowledgeWorkflowText;
  readonly restrictions: readonly PlatformKnowledgeWorkflowText[];
}

/**
 * Authored fact. A clause reference resolves its statement from the workflow.
 * A module statement is used only when the sentence is not already a workflow clause.
 */
export interface PlatformKnowledgeFactDraft {
  readonly factId: string;
  readonly kind: PlatformKnowledgeFactKind;
  readonly statement?: string;
  readonly workflowId?: string;
  readonly clauseId?: string;
  readonly route?: string;
  readonly labelKey?: string;
  readonly requiresFactIds?: readonly string[];
}

export interface PlatformKnowledgeFact {
  readonly factId: string;
  readonly kind: PlatformKnowledgeFactKind;
  readonly statement: string;
  readonly moduleId: string;
  readonly workflowId?: string;
  readonly clauseId?: string;
  readonly route?: string;
  readonly labelKey: string;
  readonly requiresFactIds: readonly string[];
  readonly source: "workflow_clause" | "module_statement";
  /** SHA-256 of the canonical English statement. Future publication uses this as sourceVersion. */
  readonly statementDigest: string;
}

/** Content authored beside the catalog. Metadata is bound before export. */
export interface PlatformKnowledgeModuleDraft {
  readonly moduleId: string;
  readonly category: PlatformKnowledgeCategory;
  readonly label: string;
  /** Short label for session UI topic lists. */
  readonly topicLabel: string;
  readonly keywords: readonly string[];
  /** Surfaces that should bias retrieval toward this module. */
  readonly surfaces: readonly HumanityUnionAssistantSurfaceId[] | "all";
  /**
   * Legacy prose. Authoritative modules omit this field.
   * Their content is derived from facts at bind time.
   */
  readonly content?: string;
  readonly relatedModuleIds?: readonly string[];
  readonly workflows?: readonly PlatformKnowledgeWorkflowDraft[];
  readonly facts?: readonly PlatformKnowledgeFactDraft[];
  /**
   * Set only after factual coverage for the module has been verified.
   * A nonempty facts array is not itself proof of migration.
   */
  readonly factCoverage?: "authoritative";
  readonly stageIds?: readonly string[];
  readonly lifecycleProfiles?: readonly PlatformKnowledgeLifecycleProfile[];
  readonly labelKeys?: readonly string[];
}

export interface PlatformKnowledgeModuleMetadata {
  readonly intentIds: readonly PlatformKnowledgeIntentId[];
  readonly visibility: PlatformKnowledgeVisibility;
  readonly audiences: readonly PlatformKnowledgeAudience[];
  readonly sourceRefs: readonly PlatformKnowledgeSourceRef[];
  readonly revision: number;
  readonly status: PlatformKnowledgeStatus;
  readonly replacedByModuleId?: string;
}

export interface PlatformKnowledgeModule
  extends Omit<PlatformKnowledgeModuleDraft, "content" | "workflows" | "facts" | "factCoverage">,
    PlatformKnowledgeModuleMetadata {
  readonly content: string;
  readonly workflows?: readonly PlatformKnowledgeWorkflow[];
  readonly facts: readonly PlatformKnowledgeFact[];
  readonly factCoverage: PlatformKnowledgeFactCoverage;
}

export interface RetrievePlatformKnowledgeInput {
  readonly instructions?: string;
  readonly surfaceId?: string;
  readonly stageId?: string | null;
  readonly operation?: string;
  /** Hard cap on modules attached to a single prompt. */
  readonly maxModules?: number;
  /** Server-resolved caller. Client role claims are ignored. */
  readonly actor?: {
    readonly authenticated: boolean;
    readonly roles?: readonly string[];
  };
  /**
   * Locale-normalized page hint. Used only when the question does not name
   * another module. Never an authorization decision.
   */
  readonly pageModuleIds?: readonly string[];
}

export interface RetrievedPlatformKnowledge {
  readonly platformKnowledgeVersion: string;
  readonly modules: readonly PlatformKnowledgeModule[];
  readonly moduleIds: readonly string[];
  /** Bounded text block for the system prompt. */
  readonly promptBlock: string;
  readonly disposition: "sufficient" | "ambiguous" | "insufficient" | "unsupported";
  readonly primaryModuleId: string | null;
  readonly matchScores: readonly { readonly moduleId: string; readonly score: number }[];
  /** True when the page hint selected the primary module. */
  readonly pageHintApplied: boolean;
}
