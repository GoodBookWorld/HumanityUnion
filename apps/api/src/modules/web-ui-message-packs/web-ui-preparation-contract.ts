import type { LocalizationRuntimeReviewSnapshot } from "@hu/types";

export const WEB_UI_PREPARATION_VALIDATION_VERSION = 1;
export const WEB_UI_PREPARATION_MAX_RUNS = 128;
export const WEB_UI_PREPARATION_MAX_OUTPUTS = WEB_UI_PREPARATION_MAX_RUNS * 3;

export type WebUiMissingPreparation = {
  readonly locale: string;
  readonly path: string;
  readonly source: string;
  readonly sourceFingerprint: string;
  readonly packagedFingerprint: string | null;
  readonly snapshot: LocalizationRuntimeReviewSnapshot;
};

export type WebUiPreparationBatch = {
  readonly locale: string;
  readonly context: string;
  readonly glossaryVersion: string;
  readonly items: readonly WebUiMissingPreparation[];
};

export type WebUiPreparationUsage = {
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
  readonly thinkingTokens: number | null;
};

export type WebUiPreparationCount = {
  readonly countedTokens: number;
  /** null explicitly records that estimated mode has no bound for omitted input. */
  readonly uncountedTokenUpperBound: number | null;
};

export type WebUiPreparationAttempt = {
  readonly items: readonly string[];
  readonly reservedAt: number;
  readonly reservedMicros: number;
  readonly status: "counting" | "counted" | "reserved" | "responded" | "uncertain";
  readonly usage: WebUiPreparationUsage | null;
  readonly requestDigest?: string;
  readonly count?: WebUiPreparationCount | null; // absent: no count needed; null: count reserved, no result yet
};

export type WebUiPreparationRun = {
  readonly id: string;
  readonly approvedBy: string;
  readonly approvedAt: number;
  readonly expiresAt: number;
  readonly leaseUntil: number;
  readonly catalogIdentity: string;
  readonly model: string;
  readonly priceBasis: string;
  readonly priceExpiresAt?: number;
  readonly priceRevision?: string;
  readonly inputAccountingVersion?: string;
  readonly costMode?: "estimated-allowance";
  readonly maxCountRequests?: number;
  readonly inputTokenLimit: number;
  readonly outputTokenLimit: number;
  readonly thinkingTokenLimit: number;
  readonly validationVersion: number;
  readonly maxAttempts: number;
  readonly maxCostMicros: number;
  readonly estimatedCostMicros: number | null;
  readonly batches: readonly WebUiPreparationBatch[];
  readonly attempts: readonly WebUiPreparationAttempt[];
  readonly status: "running" | "complete" | "failed" | "uncertain";
};

export type WebUiPreparedOutput = {
  readonly key: string;
  readonly locale: string;
  readonly path: string;
  readonly source: string;
  readonly target: string;
  readonly model: string;
  readonly glossaryVersion: string;
  readonly validationVersion: number;
  readonly runId: string;
};

export interface WebUiPreparationLedger {
  readonly revision: number;
  readonly active: WebUiPreparationRun | null;
  readonly history: readonly WebUiPreparationRun[];
  readonly outputs: readonly WebUiPreparedOutput[];
}
