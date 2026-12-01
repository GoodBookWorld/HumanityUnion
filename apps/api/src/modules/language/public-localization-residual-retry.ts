/**
 * Pack 08K.2.2 — gated residual localization retry operator.
 *
 * Selects work exclusively via retry preflight (ready === true).
 * Never falls back to full-corpus reconciliation selection.
 * Locale-precise: enqueue carries targetLocales for ready identities only.
 *
 * Dry-run default: zero provider calls, zero writes.
 * Execute: enqueue only — materialization requires live outbox consumer.
 */

import type { LanguageCode } from "@hu/types";

import { CONTENT_TRANSLATION_ARCHITECTURE_RETRY_BASIS } from "./content-translation-failure-metadata.js";
import {
  enqueueContentTranslationWarmRequested,
  type ContentTranslationWarmEnqueueResult,
} from "./content-translation-warm-enqueue.js";
import type { StagingWarmDiscoveryDeps, StagingWarmSourceKind } from "./content-translation-staging-warm-backfill.js";
import {
  auditPublicLocalizationCorpus,
  discoverPublicLocalizationCorpus,
  type PublicLocalizationCorpusAudit,
  type PublicLocalizationWorkItem,
} from "./public-localization-corpus.js";
import {
  explainPublicLocalizationResidualsWithPreflight,
  selectReadyPresentationsForResidualRetry,
  selectedReadyWorkItemsFromResiduals,
  type PublicLocalizationResidualWithPreflight,
  type PublicLocalizationRetrySelection,
  type ResidualRetryPresentationSchedule,
} from "./public-localization-retry-preflight.js";
import { loadTranslatableSource } from "./content-translation.service.js";
import {
  planLocalizationReconciliationItem,
  type LocalizationReconciliationPlanItem,
} from "./localization-reconciliation-planner.js";
import type { ContentTranslationReconciliationState } from "./content-translation-validity.js";

function residualReconciliationState(
  row: PublicLocalizationResidualWithPreflight,
): ContentTranslationReconciliationState {
  if (row.retryPreflight.liveTranslationInvalid) {
    return "INVALID";
  }
  if (row.retryPreflight.liveTranslationStale) {
    return "STALE";
  }
  const state = String(row.translationState).toUpperCase();
  if (state.includes("STALE")) {
    return "STALE";
  }
  if (state.includes("INVALID")) {
    return "INVALID";
  }
  return "MISSING";
}

/** Gate C — deterministic INVALID → STALE → MISSING order (language-agnostic). */
export function sortResidualsByReconciliationPriority(
  rows: readonly PublicLocalizationResidualWithPreflight[],
): PublicLocalizationResidualWithPreflight[] {
  const keyed: Array<{
    row: PublicLocalizationResidualWithPreflight;
    plan: LocalizationReconciliationPlanItem;
  }> = rows.map((row) => ({
    row,
    plan: planLocalizationReconciliationItem({
      owner: "CT",
      entityType: row.family,
      entityId: row.presentationIdentity.sourceRecordId,
      targetLocale: row.targetLocale,
      reconciliationState: residualReconciliationState(row),
    }),
  }));
  keyed.sort((a, b) => {
    if (a.plan.priority !== b.plan.priority) {
      return a.plan.priority - b.plan.priority;
    }
    const type = a.plan.entityType.localeCompare(b.plan.entityType);
    if (type !== 0) {
      return type;
    }
    const id = a.plan.entityId.localeCompare(b.plan.entityId);
    if (id !== 0) {
      return id;
    }
    return a.plan.targetLocale.localeCompare(b.plan.targetLocale);
  });
  return keyed.map((entry) => entry.row);
}

/**
 * F.3.19 — priority among identities that may be attempted now.
 * A semantic defer skips the identity for this pass. It stays residual work
 * and returns to this order when retryEligibleAt arrives, or sooner when the
 * source version or localization input version changes.
 * An unsplit truncation hold uses the same flag with no eligible time.
 * A capable chunk plan does not clear it. Only an explicit one-time
 * authorization can start the provider, and that path does not rewrite history.
 */
export function selectCurrentlyRetryEligibleResiduals(
  rows: readonly PublicLocalizationResidualWithPreflight[],
): PublicLocalizationResidualWithPreflight[] {
  return sortResidualsByReconciliationPriority(rows).filter(
    (row) => row.retryPreflight.semanticRetryDeferred !== true,
  );
}

export type PublicLocalizationResidualRetryMode = "dry-run" | "execute";

export type PublicLocalizationResidualRetryResult = {
  readonly mode: PublicLocalizationResidualRetryMode;
  /** Pre-execution corpus audit (not post-materialization). */
  readonly preAudit: PublicLocalizationCorpusAudit;
  readonly selection: PublicLocalizationRetrySelection;
  readonly RETRY_READY_IDENTITIES: number;
  readonly RETRY_BLOCKED_IDENTITIES: number;
  readonly RETRY_SELECTED_IDENTITIES: number;
  readonly selectedIdentities: readonly {
    readonly family: string;
    readonly sourceRecordId: string;
    readonly targetLocale: LanguageCode;
    readonly architectureRetryBasis: string | null;
    readonly failureReasonCode: string | null;
  }[];
  readonly blockedIdentities: readonly {
    readonly family: string;
    readonly sourceRecordId: string;
    readonly targetLocale: LanguageCode;
    readonly blockReason: string | null;
    readonly failureReasonCode: string | null;
  }[];
  readonly schedule: readonly ResidualRetryPresentationSchedule[];
  /** Presentation enqueue count may be < selected identities (locale grouping). */
  readonly presentationsToEnqueue: number;
  readonly presentationGroupingExplained: boolean;
  readonly selectedWorkItems: readonly PublicLocalizationWorkItem[];
  readonly presentationsScheduled: number;
  readonly presentationsDeduped: number;
  readonly presentationsFailed: number;
  readonly enqueueResults: readonly ContentTranslationWarmEnqueueResult[];
  readonly abortReason: string | null;
};

function summarizeIdentity(row: PublicLocalizationResidualWithPreflight) {
  return {
    family: row.family,
    sourceRecordId: row.presentationIdentity.sourceRecordId,
    targetLocale: row.targetLocale,
    architectureRetryBasis: row.retryPreflight.architectureRetryBasis,
    failureReasonCode: row.failureReasonCode,
  };
}

function summarizeBlocked(row: PublicLocalizationResidualWithPreflight) {
  return {
    family: row.family,
    sourceRecordId: row.presentationIdentity.sourceRecordId,
    targetLocale: row.targetLocale,
    blockReason: row.retryPreflight.blockReason,
    failureReasonCode: row.failureReasonCode,
  };
}

/**
 * Recompute preflight and (optionally) enqueue only ready residual identities.
 * Selection is exclusive to retry-ready identities (no full-corpus enqueue helper).
 */
export async function runPublicLocalizationResidualRetry(input: {
  readonly execute: boolean;
  readonly kinds?: readonly StagingWarmSourceKind[];
  readonly deps?: StagingWarmDiscoveryDeps;
  readonly targetLocales?: readonly LanguageCode[];
  /**
   * Gate C.2 — bounded enqueue per pass. Remaining ready identities stay
   * rediscoverable on the next driver continuation.
   */
  readonly maxPresentations?: number;
  /** Optional. The operator CLI omits this and still audits the discovered corpus. */
  readonly maxCandidates?: number;
  /**
   * Optional preselected discovery. Admin recovery uses it so residual
   * retry stays inside the batch just classified.
   */
  readonly discovery?: Awaited<ReturnType<typeof discoverPublicLocalizationCorpus>>;
}): Promise<PublicLocalizationResidualRetryResult> {
  const discovery =
    input.discovery ??
    (await discoverPublicLocalizationCorpus({
      kinds: input.kinds,
      deps: input.deps,
      maxCandidates: input.maxCandidates,
    }));

  const preAudit = await auditPublicLocalizationCorpus({
    kinds: input.kinds,
    deps: input.deps,
    targetLocales: input.targetLocales,
    discovery,
  });

  // Immediate preflight recompute (authoritative selection gate).
  const explained = await explainPublicLocalizationResidualsWithPreflight({
    workItems: preAudit.workItems,
  });

  const ready = explained.selection.ready.filter((row) => row.retryPreflight.ready);
  const blocked = explained.selection.blocked;

  // Defend against any non-ready sneaking into ready[].
  const priorityOrdered = sortResidualsByReconciliationPriority(
    ready.filter((row) => row.retryPreflight.ready === true),
  );
  if (priorityOrdered.length !== ready.length) {
    return {
      mode: input.execute ? "execute" : "dry-run",
      preAudit,
      selection: explained.selection,
      RETRY_READY_IDENTITIES: ready.length,
      RETRY_BLOCKED_IDENTITIES: blocked.length,
      RETRY_SELECTED_IDENTITIES: 0,
      selectedIdentities: [],
      blockedIdentities: blocked.map(summarizeBlocked),
      schedule: [],
      presentationsToEnqueue: 0,
      presentationGroupingExplained: false,
      selectedWorkItems: [],
      presentationsScheduled: 0,
      presentationsDeduped: 0,
      presentationsFailed: 0,
      enqueueResults: [],
      abortReason:
        "ABORT: selected identities diverge from ready filter before enqueue (integrity).",
    };
  }

  // Deferred identities stay in the ready audit and in workRemaining.
  // They are not enqueued until their bounded retry time, or a version change.
  const selected = selectCurrentlyRetryEligibleResiduals(priorityOrdered);

  const schedule = selectReadyPresentationsForResidualRetry({
    ...explained.selection,
    ready: selected,
  });

  const boundedSchedule =
    input.maxPresentations != null && input.maxPresentations > 0
      ? schedule.slice(0, input.maxPresentations)
      : schedule;

  const identityCountFromSchedule = boundedSchedule.reduce(
    (sum, unit) => sum + unit.readyIdentityCount,
    0,
  );
  const presentationGroupingExplained =
    boundedSchedule.length !== selected.length &&
    identityCountFromSchedule <= selected.length;

  if (
    input.maxPresentations == null &&
    identityCountFromSchedule !== selected.length
  ) {
    return {
      mode: input.execute ? "execute" : "dry-run",
      preAudit,
      selection: explained.selection,
      RETRY_READY_IDENTITIES: selected.length,
      RETRY_BLOCKED_IDENTITIES: blocked.length,
      RETRY_SELECTED_IDENTITIES: 0,
      selectedIdentities: [],
      blockedIdentities: blocked.map(summarizeBlocked),
      schedule: boundedSchedule,
      presentationsToEnqueue: boundedSchedule.length,
      presentationGroupingExplained: false,
      selectedWorkItems: [],
      presentationsScheduled: 0,
      presentationsDeduped: 0,
      presentationsFailed: 0,
      enqueueResults: [],
      abortReason:
        "ABORT: presentation locale grouping lost identities (selected != ready after dedupe).",
    };
  }

  // Resolve live sourceVersion for wait identities (truthful CURRENT matching).
  const selectedWorkItems: PublicLocalizationWorkItem[] = [];
  for (const row of selected) {
    let sourceVersion = "unloaded";
    try {
      const source = await loadTranslatableSource({
        sourceKind: row.presentationIdentity.sourceKind as PublicLocalizationWorkItem["sourceKind"],
        sourceRecordId: row.presentationIdentity.sourceRecordId,
      });
      if (source) {
        sourceVersion = source.sourceVersion;
      }
    } catch {
      sourceVersion = "unloaded";
    }
    selectedWorkItems.push({
      sourceKind: row.presentationIdentity.sourceKind as PublicLocalizationWorkItem["sourceKind"],
      sourceRecordId: row.presentationIdentity.sourceRecordId,
      sourceVersion,
      targetLanguage: row.targetLocale,
      state: "MISSING",
      autoNodeCount: 0,
      missingOrStaleNodeCount: 0,
      fallbackPaths: [],
    });
  }

  const base: Omit<
    PublicLocalizationResidualRetryResult,
    | "mode"
    | "presentationsScheduled"
    | "presentationsDeduped"
    | "presentationsFailed"
    | "enqueueResults"
    | "abortReason"
  > = {
    preAudit,
    selection: explained.selection,
    RETRY_READY_IDENTITIES: selected.length,
    RETRY_BLOCKED_IDENTITIES: blocked.length,
    RETRY_SELECTED_IDENTITIES: selected.length,
    selectedIdentities: selected.map(summarizeIdentity),
    blockedIdentities: blocked.map(summarizeBlocked),
    schedule: boundedSchedule,
    presentationsToEnqueue: boundedSchedule.length,
    presentationGroupingExplained,
    selectedWorkItems,
  };

  if (!input.execute) {
    return {
      ...base,
      mode: "dry-run",
      presentationsScheduled: 0,
      presentationsDeduped: 0,
      presentationsFailed: 0,
      enqueueResults: [],
      abortReason: null,
    };
  }

  // Execute: enqueue presentation units with locale constraints only.
  // Does NOT clear historical FAILED outbox rows globally.
  const enqueueResults: ContentTranslationWarmEnqueueResult[] = [];
  let presentationsScheduled = 0;
  let presentationsDeduped = 0;
  let presentationsFailed = 0;

  for (const unit of boundedSchedule) {
    try {
      const source = await loadTranslatableSource({
        sourceKind: unit.sourceKind,
        sourceRecordId: unit.sourceRecordId,
      });
      const sourceVersion = source?.sourceVersion?.trim();
      const recoveryBasis =
        CONTENT_TRANSLATION_ARCHITECTURE_RETRY_BASIS.CT_STRUCTURED_OUTPUT_SCHEMA_v1;
      const unitBases = unit.architectureRetryBases;
      const passRecoveryBasis =
        unitBases.includes(recoveryBasis) &&
        (unit.targetLocales.length === 1 ||
          unitBases.every((basis) => basis === recoveryBasis));
      const result = await enqueueContentTranslationWarmRequested({
        sourceKind: unit.sourceKind,
        sourceRecordId: unit.sourceRecordId,
        reason: "operator_residual_retry",
        targetLocales: unit.targetLocales,
        ...(sourceVersion && sourceVersion !== "unloaded" ? { sourceVersion } : {}),
        ...(passRecoveryBasis ? { architectureRetryBasis: recoveryBasis } : {}),
      });
      enqueueResults.push(result);
      if (result.enqueued) {
        presentationsScheduled += 1;
      } else if (result.deduped) {
        presentationsDeduped += 1;
      } else {
        presentationsFailed += 1;
      }
    } catch {
      presentationsFailed += 1;
    }
  }

  return {
    ...base,
    mode: "execute",
    presentationsScheduled,
    presentationsDeduped,
    presentationsFailed,
    enqueueResults,
    abortReason: null,
  };
}

/**
 * Fresh post-materialization corpus audit (never reuse pre-execution snapshot).
 */
export async function auditPublicLocalizationCorpusPostRetry(input?: {
  readonly kinds?: readonly StagingWarmSourceKind[];
  readonly deps?: StagingWarmDiscoveryDeps;
  readonly targetLocales?: readonly LanguageCode[];
}): Promise<PublicLocalizationCorpusAudit> {
  return auditPublicLocalizationCorpus({
    kinds: input?.kinds,
    deps: input?.deps,
    targetLocales: input?.targetLocales,
  });
}

export { selectedReadyWorkItemsFromResiduals, selectReadyPresentationsForResidualRetry };
