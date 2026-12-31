import type { LanguageActivationJobStatus } from "./language-activation-job.js";

export type LocalizationIssueType =
  | "catalog_parity_mismatch"
  | "source_unavailable"
  | "packaged_catalog_unavailable"
  | "published_catalog_missing"
  | "published_catalog_unavailable"
  | "missing_translations"
  | "stale_translations"
  | "unverified_translations"
  | "invalid_translations"
  | "prepared_unpublished"
  | "verified_prepared_unpublished"
  | "activation_incomplete"
  | "activation_unavailable"
  | "content_frozen"
  | "content_pending"
  | "content_failed"
  | "content_jobs_unavailable"
  | "content_coverage_gaps"
  | "content_coverage_incomplete";

export type LocalizationRecommendedOperation =
  | "synchronize_catalogs_and_deploy"
  | "check_source"
  | "check_packaged_catalog"
  | "review_first_publication"
  | "retry_diagnostics"
  | "prepare_translations"
  | "review_translation_evidence"
  | "review_invalid_values"
  | "publish_selected_keys"
  | "review_activation"
  | "review_content_configuration"
  | "wait_for_work"
  | "review_content_recovery";

export interface LocalizationSynchronizationIssue {
  readonly type: LocalizationIssueType;
  readonly locale: string;
  readonly resource:
    "ui_catalog" | "activation" | "content_translation" | "published_presentation" | "content";
  readonly reason: string;
  readonly operation: LocalizationRecommendedOperation;
  readonly nextAction: string;
  /** Null when the issue is not a catalog-key count or cannot be measured. */
  readonly keyCount: number | null;
  readonly sampleKeys?: readonly string[];
  readonly sourceRevision: string | null;
  readonly publishedRevision: number | null;
  /** Candidate for a future executor, not an authorization or executable plan. */
  readonly futureAutomationEligible: boolean;
  readonly translationGeneration: "not_required" | "may_be_required" | "unknown";
  readonly requiresAdministrator: boolean;
  readonly requiresDeployment: boolean;
}

export interface LocalizationCatalogCounts {
  readonly required: number;
  readonly current: number;
  /** Includes keys with packaged candidates that are still missing from publication. */
  readonly missing: number;
  readonly stale: number;
  readonly unverified: number;
  readonly invalid: number;
  readonly packagedCandidates: number;
  /** Null when there are packaged candidates but no verified publication count. */
  readonly readyToPublish: number | null;
}

export interface LocalizationTranslationOperationCounts {
  readonly inserted: number;
  readonly confirmed: number;
  readonly replaced: number;
}

export interface LocalizationPreparedPublicationPlan {
  readonly evidenceRevision: string;
  readonly eligibleCount: number;
  readonly reviewCount: number;
  readonly alreadyPublishedCount: number;
  readonly totalKeyCount: number;
  readonly blockers: readonly string[];
  /** Opaque snapshot identifier, not authorization. Null if not executable. */
  readonly planToken: string | null;
  readonly translationProviderCalls: 0;
  readonly operationCounts?: LocalizationTranslationOperationCounts;
  /** Approved keys still unpublished after this bounded batch. Absent on older servers. */
  readonly remainingApprovedCount?: number;
}

export interface LocalizationPreparedPublicationResult {
  readonly locale: string;
  readonly publishedKeyCount: number;
  readonly previousRevision: number;
  readonly publishedRevision: number;
  readonly publishedAt: string;
  readonly reviewCount: number;
  readonly translationProviderCalls: 0;
  readonly operationCounts?: LocalizationTranslationOperationCounts;
}

export type LocalizationTranslationReviewState = "review" | "approved" | "blocked" | "completed";

export interface LocalizationTranslationReviewEntry {
  readonly locale: string;
  readonly path: string;
  readonly operation: "insert" | "confirm" | "replace";
  readonly source: string;
  readonly previousSource?: string;
  readonly expectedTarget: string | null;
  readonly target: string;
  readonly sourceFingerprint: string;
  readonly targetFingerprint: string;
  readonly validation: "passed" | "failed";
  readonly state: LocalizationTranslationReviewState;
  readonly reason: string | null;
  /** Present only for runtime-discovered entries. Binds the exact packaged input. */
  readonly packagedFingerprint?: string | null;
  /** Packaged wording identical to English; requires explicit language-neutral confirmation. */
  readonly languageNeutral?: true;
}

export interface LocalizationRuntimeReviewSnapshot {
  readonly packId: string;
  readonly revision: number;
  readonly updatedAt: string;
}

export interface LocalizationTranslationReviewBatch {
  readonly id: string;
  readonly title: string;
  readonly reviewNote?: string;
  readonly state: LocalizationTranslationReviewState;
  readonly evidenceDigest: string;
  readonly reviewToken: string | null;
  readonly approvedAt: string | null;
  readonly entries: readonly LocalizationTranslationReviewEntry[];
  readonly origin?: "discovered";
  readonly runtimeSnapshot?: LocalizationRuntimeReviewSnapshot;
}

export interface LocalizationRuntimeDiscoveryCounts {
  readonly ready: number;
  readonly confirm: number;
  readonly replace: number;
  readonly packaged: number;
  readonly languageNeutral: number;
  readonly needsPreparation: number;
  readonly blocked: number;
  readonly historical: number;
}

export interface LocalizationBulkReviewLanguage {
  readonly locale: string;
  readonly eligibleInsert: number;
  readonly eligibleReplace: number;
  readonly eligibleConfirm: number;
  readonly languageNeutral: number;
  readonly needsPreparation: number;
  readonly blocked: number;
  readonly validationFailures: number;
  readonly conflicts: number;
}

export interface LocalizationBulkReview {
  /** Opaque snapshot of the exact currently reviewable set. Null when nothing is eligible. */
  readonly reviewToken: string | null;
  readonly languageNeutralConfirmationRequired: boolean;
  readonly languages: readonly LocalizationBulkReviewLanguage[];
  readonly totals: LocalizationBulkReviewLanguage;
  readonly translationProviderCalls: 0;
}

export interface LocalizationRuntimeDiscovery {
  readonly baseline: "ready" | "unregistered" | "unavailable" | "mismatch";
  readonly catalogIdentity: string | null;
  readonly languages: readonly {
    readonly locale: string;
    readonly counts: LocalizationRuntimeDiscoveryCounts;
  }[];
}

export interface LocalizationGeminiPreparation {
  readonly status: "unavailable" | "idle" | "running" | "complete" | "failed" | "uncertain";
  readonly offer?: {
    readonly token: string;
    readonly languages: readonly { locale: string; count: number }[];
    readonly model: string;
    readonly inputTokenLimit: number;
    readonly outputTokenLimit: number;
    readonly thinkingTokenLimit: number;
    readonly maxAttempts: number;
    readonly maxCountRequests?: number;
    readonly costMode?: "estimated-allowance";
    /** Modeled for all offered attempts at the counted-input and generation limits; not a billing cap. */
    readonly modeledMaxCostMicros?: number;
    readonly maxCostMicros: number;
    readonly estimatedCostMicros: number | null;
    readonly priceBasis: string;
    readonly expiresAt: string;
  };
  readonly result?: {
    readonly completed: number;
    readonly attempts: number;
    readonly countRequestsReserved?: number;
    readonly costMode?: "estimated-allowance";
    readonly reservedMicros: number;
    readonly reportedUsage: {
      inputTokens: number | null;
      outputTokens: number | null;
      thinkingTokens: number | null;
    } | null;
    readonly actualCostMicros: number | null;
  };
}

export interface LocalizationGeminiPricingPolicy {
  readonly model: string;
  readonly inputMicrosPerMillion: number;
  /** Includes visible output and thinking tokens. */
  readonly generatedMicrosPerMillion: number;
  readonly sourceUrl: string;
  readonly verifiedOn: string;
  /** Calendar date when the policy expires, at 00:00 UTC. */
  readonly verifyBy: string;
}

export interface LocalizationGeminiPricingSettings {
  readonly revision: string | null;
  readonly status: "current" | "expired" | "missing" | "invalid";
  /** Previously verified values are shown as defaults when no valid policy is stored. */
  readonly policy: LocalizationGeminiPricingPolicy;
}

export interface LocalizationGeminiPricingUpdate extends Omit<LocalizationGeminiPricingPolicy, "model"> {
  readonly revision: string | null;
  readonly confirmedVerification: true;
}

export interface LocalizationCoverageRow {
  readonly kind: string;
  readonly owner: "content_translation" | "published_presentation";
  readonly counts: {
    readonly current: number;
    readonly pending: number;
    readonly activeWork?: number;
    readonly failed: number;
    readonly missing: number;
    readonly stale: number;
    readonly invalid: number;
    readonly preflightBlocked?: number;
  } | null;
}

/** Catalog write ownership is independent of coverage and parent activation progress. */
export type LocalizationCatalogWriteAvailability =
  | { readonly mode: "legacy"; readonly state: "available" | "activation_blocked" | "unknown" }
  | { readonly mode: "guarded"; readonly state: "available" | "activation_owned" | "unknown" | "frozen" }
  | { readonly mode: "frozen"; readonly state: "frozen" }
  | { readonly mode: "not_applicable"; readonly state: "not_applicable" };

export interface LocalizationLanguagePlan {
  readonly languageId: string;
  readonly locale: string;
  readonly englishName: string;
  readonly health: "up_to_date" | "attention" | "undetermined";
  readonly catalog: {
    readonly publication: "canonical_source" | "published" | "missing" | "unavailable";
    readonly packaged: "available" | "missing" | "unavailable";
    readonly publishedRevision: number | null;
    readonly publishedUpdatedAt: string | null;
    readonly counts: LocalizationCatalogCounts | null;
    /** Absent on synchronization responses from older servers. */
    readonly writeAvailability?: LocalizationCatalogWriteAvailability;
    readonly preparedPublication?: LocalizationPreparedPublicationPlan;
  };
  readonly activation: {
    readonly status:
      LanguageActivationJobStatus | "not_recorded" | "unavailable" | "not_applicable";
    readonly updatedAt: string | null;
    readonly lastRecordedContentWork: {
      readonly ct: { readonly pending: number; readonly failed: number };
      readonly plp: { readonly pending: number; readonly failed: number };
    } | null;
  };
  readonly searchEnabled: boolean;
  readonly content: {
    readonly status:
      | "not_checked"
      | "disabled"
      | "frozen"
      | "measured"
      | "partial"
      | "unavailable"
      | "not_applicable";
    readonly coverage: readonly LocalizationCoverageRow[];
    /** A bounded PLP work sample, not the size of the queue. */
    readonly plpJobs?: {
      readonly sampled: number;
      readonly pending: number;
      readonly running: number;
      readonly failed: number;
    } | null;
  };
  readonly issues: readonly LocalizationSynchronizationIssue[];
}

export interface LocalizationSynchronizationPlan {
  readonly checkedAt: string;
  readonly health: LocalizationLanguagePlan["health"];
  readonly source: {
    readonly basis: "checkout_web_english" | "api_packaged_english" | "unavailable";
    readonly revision: string | null;
    readonly scope: "public_and_participant";
  };
  readonly parity: {
    readonly checkout: "match" | "mismatch" | "unavailable";
    /** A checkout comparison does not attest to separately deployed artifacts. */
    readonly deployment: "unverified";
  };
  readonly languages: readonly LocalizationLanguagePlan[];
  readonly reviewBatches?: readonly LocalizationTranslationReviewBatch[];
  readonly reviewUnavailable?: string;
  readonly runtimeDiscovery?: LocalizationRuntimeDiscovery;
  readonly bulkReview?: LocalizationBulkReview;
  readonly geminiPreparation?: LocalizationGeminiPreparation;
}
