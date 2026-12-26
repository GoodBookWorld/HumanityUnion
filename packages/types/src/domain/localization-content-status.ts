import type { LanguageActivationJobStatus } from "./language-activation-job.js";

export type LocalizationContentOwner = "ct" | "plp";

export interface LocalizationRecoveryIdentity {
  readonly owner: LocalizationContentOwner;
  readonly locale: string;
  readonly kind: string;
  readonly sourceId: string;
  readonly version: string;
  readonly schemaVersion?: string;
}

export interface LocalizationRecoveryPreview {
  readonly state: "ready" | "excluded" | "unavailable";
  readonly reason: string;
  readonly identity: LocalizationRecoveryIdentity;
  readonly token?: string;
  readonly expiresAt?: string;
  readonly operations?: readonly string[];
  readonly model?: string;
  readonly estimatedRequests?: number;
  readonly maxRequests?: number;
  readonly maxRetries?: number;
  readonly estimatedInputTokens?: number;
  readonly maxOutputTokens?: number;
  readonly maxRequestBytes?: number;
  readonly providerTimeoutMs?: number;
  readonly executionWindowSeconds?: number;
  readonly estimatedUsdMicros?: number;
  readonly classification?: string;
  readonly pricingRevision?: string;
  readonly executionExpiresAt?: string;
}

export interface LocalizationRecoveryRun {
  readonly id: string;
  readonly identity: LocalizationRecoveryIdentity;
  readonly state: "queued" | "running" | "succeeded" | "skipped" | "failed" | "uncertain";
  readonly reason: string;
  readonly requests: number;
  readonly maxRequests: number;
  readonly inputTokens: number | null;
  readonly generatedTokens: number | null;
  readonly estimatedUsdMicros: number;
  /** Cost computed from the provider's reported usage, not an invoice. */
  readonly observedUsdMicros: number | null;
  readonly updatedAt: string;
}

export type LocalizationRecoveryPlanDiscovery = "complete" | "incomplete";

export type LocalizationRecoveryPlanState =
  | "offered"
  | "approved"
  | "running"
  | "completed"
  | "stopped"
  | "expired";

export type LocalizationRecoveryPlanItemState =
  | "pending"
  | "running"
  | "succeeded"
  | "skipped"
  | "failed"
  | "uncertain"
  | "stopped";

export interface LocalizationRecoveryPlanItem {
  readonly key: string;
  readonly languageId: string;
  readonly identity: LocalizationRecoveryIdentity;
  readonly classification: string;
  readonly reason: string;
  readonly maxRequests: number;
  readonly estimatedUsdMicros: number;
  readonly state: LocalizationRecoveryPlanItemState;
  readonly skipReason?: string;
  readonly runId?: string;
  readonly requests: number;
  readonly observedUsdMicros: number | null;
  readonly reassessedState?: string;
}

export interface LocalizationRecoveryPlanExclusion {
  readonly locale: string;
  readonly owner: LocalizationContentOwner | "unknown";
  readonly kind: string;
  readonly sourceId: string;
  readonly version: string | null;
  readonly reason: string;
}

export interface LocalizationRecoveryPlan {
  readonly id: string;
  readonly state: LocalizationRecoveryPlanState;
  readonly discovery: LocalizationRecoveryPlanDiscovery;
  readonly languageIds: readonly string[];
  readonly locales: readonly string[];
  readonly items: readonly LocalizationRecoveryPlanItem[];
  readonly exclusions: readonly LocalizationRecoveryPlanExclusion[];
  readonly ctCount: number;
  readonly plpCount: number;
  readonly maxRequests: number;
  readonly estimatedUsdMicros: number;
  readonly consumedRequests: number;
  readonly observedUsdMicros: number | null;
  readonly pricingRevision: string;
  readonly model: string;
  readonly expiresAt: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly stopReason?: string;
  readonly approvedAt?: string;
}

export interface LocalizationActivationReconciliation {
  readonly locale: string;
  readonly state:
    | "ready"
    | "completed"
    | "gap"
    | "active"
    | "insufficient"
    | "concurrent";
  readonly reason: string;
  readonly checkedAt: string;
  readonly token?: string;
}

export interface LocalizationContentStatusOwner {
  readonly owner: LocalizationContentOwner;
  /** Complete only when the full source scope was measured on this check. */
  readonly measurement: "complete" | "partial" | "unavailable" | "not_applicable";
  readonly checked: number;
  readonly current: number;
  readonly gaps: number;
  readonly potential: number;
  readonly ineligible: number;
  readonly unknown: number;
  readonly pending: number;
  readonly running: number;
  readonly historicalFailures: number;
  readonly satisfied: number;
  readonly obsolete: number;
  readonly unmeasured: readonly string[];
}

export interface LocalizationContentStatusEntry {
  readonly owner: LocalizationContentOwner;
  readonly kind: string;
  readonly sourceId: string;
  readonly locale: string;
  /** An observed historical version or the exact live version, depending on state. */
  readonly version: string | null;
  readonly schemaVersion?: string;
  readonly state:
    | "gap"
    | "potential"
    | "pending"
    | "running"
    | "historical_failure"
    | "satisfied"
    | "obsolete"
    | "ineligible"
    | "unknown";
  readonly reason: string;
  /** A read-only recovery candidate, never an executable offer. */
  readonly recoveryCandidate?: true;
}

export interface LocalizationContentStatus {
  readonly locale: string;
  readonly checkedAt: string;
  readonly expiresAt: string;
  readonly nextCursor: string | null;
  readonly activation: {
    readonly status: LanguageActivationJobStatus | "not_recorded" | "unavailable";
    readonly updatedAt: string | null;
    /** A screening result, not a completion decision or permission to write. */
    readonly reconciliation: "candidate" | "requires_more_evidence" | "not_applicable";
  };
  readonly owners: readonly LocalizationContentStatusOwner[];
  readonly entries: readonly LocalizationContentStatusEntry[];
}
