/**
 * Pack 08K.2.1 / 08K.2.3 — non-mutating residual retry preflight + selection.
 *
 * Zero provider calls. Zero writes.
 * Pack 08K.2.3: locale-precise latest-attempt diagnostics; modern terminal
 * failures block HISTORICAL UNKNOWN_LEGACY retry basis.
 */

import type {
  ContentTranslationSourceKind,
  LanguageCode,
} from "@hu/types";

import { assertCanonicalSourceEligibleForTranslation } from "./content-translation-eligibility.js";
import {
  CONTENT_TRANSLATION_ARCHITECTURE_RETRY_BASIS,
  WARM_SAME_VERSION_TERMINAL_VALIDATION_REASONS,
  classifyLegacyOutboxLastError,
  countGenuineMissingTranslationFailures,
  decideSameVersionWarmFailureRetry,
  isExplicitlyRetryableModernFailure,
  selectTerminologyMissingTranslationRetry,
  SEMANTIC_RESIDUAL_DEFER_RETRY_HINT,
  SEMANTIC_RESIDUAL_DEFER_STREAK_CAP,
  shouldDeferResidualSelection,
  type ContentTranslationArchitectureRetryBasis,
  type ContentTranslationValidationReasonCode,
} from "./content-translation-failure-metadata.js";
import {
  HISTORICAL_EMPTY_PROVIDER_REASON,
  INVALID_PROVIDER_PAYLOAD_REASON,
  selectInvalidProviderPayloadRetry,
  shouldHoldAutomaticRetryForUnsplitTruncation,
} from "./content-translation-provider-payload-retry.js";
import {
  listContentTranslationWarmAttempts,
  peekContentTranslationWarmOutboxFailure,
  resolveContentTranslationWarmOutboxDisposition,
  type ContentTranslationWarmAttemptSnapshot,
} from "./content-translation-warm-enqueue.js";
import { listAutomaticContentTranslationTargetLocales } from "./content-translation-warm-targets.js";
import { loadTranslatableSource, type LoadedTranslatableSource } from "./content-translation.service.js";
import { findContentTranslation } from "./persistence/content-translation.repository.js";
import { failedAttemptSuppressesLiveSourceVersion } from "./warm-attempt-version-ownership.js";
import {
  collectAutoTranslatableNodes,
  fingerprintPublicPresentation,
} from "./public-localized-presentation.js";
import {
  fieldsAsPublicPresentation,
  type PublicLocalizationWorkItem,
} from "./public-localization-corpus.js";
import { classifyContentTranslationForReconciliation } from "./content-translation-validity.js";
import { loadPublishedTerminologyConcepts } from "./terminology-protection-contract.js";
import {
  buildLocalizationInputVersionFromConcepts,
  collectSourceTextLeaves,
} from "./localization-input-contract.js";

export type PublicLocalizationRetryPreflight = {
  readonly sourceResolvable: boolean;
  readonly presentationValid: boolean;
  readonly localeEligible: boolean;
  readonly currentTranslationAbsent: boolean;
  readonly terminalFailureForCurrentVersion: boolean;
  readonly activeWorkAbsent: boolean;
  readonly architectureRetryBasis: ContentTranslationArchitectureRetryBasis | null;
  readonly failureReasonCode: ContentTranslationValidationReasonCode | string | null;
  readonly ready: boolean;
  readonly readyState:
    | "MISSING_READY_FOR_WARM"
    | "BLOCKED"
    | "CURRENT"
    /** Gate B — identity-current deterministic placeholder; not presentation-eligible. */
    | "INVALID_PLACEHOLDER"
    | "ACTIVE_WORK"
    | "NOT_APPLICABLE";
  readonly blockReason: string | null;
  /** Exact live sourceVersion row is stale. Historical versions are ignored. */
  readonly liveTranslationStale?: boolean;
  /** Gate B — identity-current row exists but is not presentation-eligible. */
  readonly liveTranslationInvalid?: boolean;
  /** Proven attempt sourceVersion, or null when the failure cannot be attributed. */
  readonly attemptSourceVersion?: string | null;
  /**
   * F.3.19 — semantic/validity retry is recorded, but this identity is not
   * selectable until retryEligibleAt. It remains INVALID/STALE/MISSING work.
   * This is not BLOCKED and not a Gate E cooldown.
   */
  readonly semanticRetryDeferred?: boolean;
  readonly semanticRetryEligibleAt?: string | null;
};

export type PublicLocalizationResidualWithPreflight = {
  readonly family: string;
  readonly presentationIdentity: {
    readonly sourceKind: string;
    readonly sourceRecordId: string;
  };
  readonly targetLocale: LanguageCode;
  readonly translationState: string;
  readonly sourceVersionMatch: "match" | "mismatch" | "no_row" | "unloaded";
  readonly failureClass: string | null;
  readonly failureReasonCode: string | null;
  readonly retryability: string | null;
  readonly lastFailureAt: string | null;
  readonly outboxDisposition: string;
  readonly mayScheduleNewWarm: boolean;
  readonly retryPreflight: PublicLocalizationRetryPreflight;
  /** Pack 08K.2.3 — latest locale-relevant attempt diagnostics (no prose). */
  readonly latestAttemptAt: string | null;
  readonly latestAttemptReason: string | null;
  readonly latestAttemptTargetLocale: string | null;
  readonly failureMetadataVersion: string | null;
};

export type PublicLocalizationRetrySelection = {
  readonly RETRY_READY_IDENTITIES: number;
  readonly RETRY_BLOCKED_IDENTITIES: number;
  readonly ready: readonly PublicLocalizationResidualWithPreflight[];
  readonly blocked: readonly PublicLocalizationResidualWithPreflight[];
  readonly byFamilyReady: Readonly<Record<string, number>>;
  readonly byLocaleReady: Readonly<Record<string, number>>;
};

async function isLocaleEligible(targetLanguage: LanguageCode): Promise<boolean> {
  try {
    const locales = await listAutomaticContentTranslationTargetLocales();
    return locales.includes(targetLanguage);
  } catch {
    return false;
  }
}

function isModernTerminalAttempt(
  attempt: ContentTranslationWarmAttemptSnapshot | null,
): boolean {
  if (!attempt) {
    return false;
  }
  if (attempt.failureMetadata) {
    return true;
  }
  if (attempt.reason === "operator_residual_retry") {
    return true;
  }
  if (typeof attempt.lastError === "string" && attempt.lastError.startsWith("CT_FAIL_META_V1:")) {
    return true;
  }
  return false;
}

/**
 * Deterministic non-mutating preflight for one residual identity.
 */
export async function buildPublicLocalizationRetryPreflight(input: {
  readonly workItem: PublicLocalizationWorkItem;
  /** Observed by diagnostics once per request, without bootstrapping either store. */
  readonly persistedEvidence?: {
    readonly localeEligible: boolean;
    readonly concepts: Awaited<ReturnType<typeof loadPublishedTerminologyConcepts>>;
    /** Exact durable Blog source already checked for public deliverability. */
    readonly resolvedSource?: LoadedTranslatableSource;
    /** The caller already proved the exact current-version row does not exist. */
    readonly currentVersionTranslationAbsent?: true;
    /** The caller's bounded outbox query found zero rows for the source. */
    readonly warmHistoryAbsent?: true;
    /** A new one-shot authorization must fail closed if retry history can't be read. */
    readonly strictAttemptHistory?: true;
  };
}): Promise<PublicLocalizationRetryPreflight> {
  const item = input.workItem;
  const warmHistoryAbsent = input.persistedEvidence?.warmHistoryAbsent === true;
  const peek = warmHistoryAbsent ? {
    disposition: "none" as const, latestAttempt: null, failureMetadata: null, lastErrorRaw: null,
  } : await peekContentTranslationWarmOutboxFailure({
    sourceKind: item.sourceKind,
    sourceRecordId: item.sourceRecordId,
    targetLocale: item.targetLanguage,
  });
  const disposition = peek.disposition;

  let sourceResolvable = false;
  let presentationValid = false;
  let liveSourceVersion: string | null = null;
  let sourceLanguage: LanguageCode | null = null;
  let sourceFields: Record<string, string> | null = null;

  try {
    const source = input.persistedEvidence?.resolvedSource ?? await loadTranslatableSource({
      sourceKind: item.sourceKind,
      sourceRecordId: item.sourceRecordId,
    });
    if (source) {
      sourceResolvable = true;
      sourceLanguage = source.sourceLanguage;
      liveSourceVersion = source.sourceVersion;
      sourceFields = source.fields;
      const presentation = fieldsAsPublicPresentation(source.fields);
      collectAutoTranslatableNodes(presentation);
      fingerprintPublicPresentation(presentation);
      presentationValid = true;
      try {
        assertCanonicalSourceEligibleForTranslation({
          source: {
            sourceKind: source.sourceKind,
            sourceRecordId: source.sourceRecordId,
            sourceLanguage: source.sourceLanguage,
            fields: source.fields,
            sourceVersion: source.sourceVersion,
            isPublished: source.isPublished,
            safetyCleared: true,
          },
          intent: "automatic_warm",
        });
      } catch {
        presentationValid = false;
      }
    }
  } catch {
    sourceResolvable = false;
    presentationValid = false;
  }

  const localeEligible = input.persistedEvidence?.localeEligible ?? await isLocaleEligible(item.targetLanguage);
  const redundant =
    sourceLanguage !== null && item.targetLanguage === sourceLanguage;

  let currentTranslationAbsent = true;
  let liveTranslationStale = false;
  let liveTranslationInvalid = false;
  if (liveSourceVersion && liveSourceVersion !== "unloaded" && !input.persistedEvidence?.currentVersionTranslationAbsent) {
    const row = await findContentTranslation({
      sourceKind: item.sourceKind,
      sourceRecordId: item.sourceRecordId,
      sourceVersion: liveSourceVersion,
      targetLanguage: item.targetLanguage,
    });
    if (row && row.freshness === "current" && row.stale !== true) {
      const concepts = input.persistedEvidence?.concepts ??
        await loadPublishedTerminologyConcepts().catch(() => []);
      const validity = classifyContentTranslationForReconciliation({
        translation: row,
        liveSourceVersion,
        originalFields: sourceFields,
        concepts,
        attemptedCurrentInputFailure: peek.failureMetadata
          ? {
              failureReasonCode: peek.failureMetadata.failureReasonCode,
              sourceVersion: peek.failureMetadata.sourceVersion,
              localizationInputVersion: peek.failureMetadata.localizationInputVersion,
              targetLocale: item.targetLanguage,
              localeFailures: peek.failureMetadata.localeFailures,
            }
          : null,
      });
      if (validity.presentationEligible && validity.reconciliationState === "READY") {
        currentTranslationAbsent = false;
      } else if (validity.reconciliationState === "INVALID") {
        // Structural or placeholder invalidity remains reconciliation work.
        // Terminology-quality diagnostics do not use this branch.
        liveTranslationInvalid = true;
        currentTranslationAbsent = true;
      } else if (validity.reconciliationState === "STALE") {
        liveTranslationStale = true;
        currentTranslationAbsent = true;
      } else if (validity.workRemaining) {
        currentTranslationAbsent = true;
      } else {
        currentTranslationAbsent = false;
      }
    } else if (row && (row.stale === true || row.freshness === "stale")) {
      liveTranslationStale = true;
    }
  }

  const attemptSourceVersion = peek.latestAttempt?.sourceVersion ?? null;
  const versionOwnedFailure = failedAttemptSuppressesLiveSourceVersion({
    disposition,
    attemptSourceVersion,
    liveSourceVersion,
  });
  let terminalFailureForCurrentVersion = false;
  const activeWorkAbsent = disposition !== "pending";

  let failureReasonCode: string | null = null;
  let failureClass: string | null = null;
  if (peek.failureMetadata) {
    failureReasonCode = peek.failureMetadata.failureReasonCode;
    failureClass = peek.failureMetadata.failureClass;
  } else if (disposition === "failed") {
    const legacy = classifyLegacyOutboxLastError(peek.lastErrorRaw ?? null);
    failureReasonCode = legacy.failureReasonCode;
    failureClass = legacy.failureClass;
  }

  let liveLocalizationInputVersion: string | null = null;
  const recordedInput = peek.failureMetadata?.localizationInputVersion ?? null;
  if (recordedInput && liveSourceVersion && sourceFields) {
    try {
      const concepts = input.persistedEvidence?.concepts ?? await loadPublishedTerminologyConcepts();
      liveLocalizationInputVersion = buildLocalizationInputVersionFromConcepts({
        sourceVersion: liveSourceVersion,
        targetLocale: item.targetLanguage,
        concepts,
        sourceText: collectSourceTextLeaves(sourceFields),
      }).localizationInputVersion;
    } catch {
      liveLocalizationInputVersion = null;
    }
  }
  const failedSourceVersion = peek.failureMetadata?.sourceVersion ?? attemptSourceVersion;
  const sameVersionRetryDecision = decideSameVersionWarmFailureRetry({
    failureClass,
    failureReasonCode,
    retryabilityHint: peek.failureMetadata?.retryabilityHint ?? null,
    liveSourceVersion,
    failedSourceVersion,
    liveLocalizationInputVersion,
    failedLocalizationInputVersion: recordedInput,
  });

  let architectureRetryBasis: ContentTranslationArchitectureRetryBasis | null = null;
  let ready = false;
  let readyState: PublicLocalizationRetryPreflight["readyState"] = "BLOCKED";
  let blockReason: string | null = null;

  if (liveTranslationInvalid) {
    // Gate C — INVALID presentation-ineligible CURRENT is normal reconciliation work.
    architectureRetryBasis =
      CONTENT_TRANSLATION_ARCHITECTURE_RETRY_BASIS.VALIDATION_DIAGNOSTICS_CONTRACT_v1;
    readyState = "INVALID_PLACEHOLDER";
    ready = true;
    blockReason = null;
  } else if (!currentTranslationAbsent) {
    readyState = "CURRENT";
    blockReason = "CURRENT translation already exists for live sourceVersion.";
  } else if (!activeWorkAbsent) {
    readyState = "ACTIVE_WORK";
    blockReason = "Active queued/processing warm work exists.";
  } else if (redundant) {
    blockReason = "Target locale equals source language.";
  } else if (!sourceResolvable) {
    blockReason = "Source loader did not resolve a public presentation.";
  } else if (!presentationValid) {
    blockReason = "Presentation failed eligibility/fingerprint preflight.";
  } else if (!localeEligible) {
    blockReason = "Target locale is not enabled for content translation.";
  } else if (versionOwnedFailure) {
    const modernAttempt = isModernTerminalAttempt(peek.latestAttempt);
    if (
      failureReasonCode === "UNKNOWN_LEGACY" &&
      !modernAttempt &&
      !peek.failureMetadata
    ) {
      // Historical pre-metadata failure only — never after a modern attempt.
      architectureRetryBasis =
        CONTENT_TRANSLATION_ARCHITECTURE_RETRY_BASIS.HISTORICAL_FAILURE_SEMANTICS_UNKNOWN_LEGACY_v1;
      ready = true;
      readyState = "MISSING_READY_FOR_WARM";
      blockReason = null;
    } else if (
      isExplicitlyRetryableModernFailure({
        failureClass,
        failureReasonCode,
        retryabilityHint: peek.failureMetadata?.retryabilityHint ?? null,
        liveSourceVersion,
        failedSourceVersion,
        liveLocalizationInputVersion,
        failedLocalizationInputVersion: recordedInput,
      })
    ) {
      architectureRetryBasis =
        CONTENT_TRANSLATION_ARCHITECTURE_RETRY_BASIS.VALIDATION_DIAGNOSTICS_CONTRACT_v1;
      ready = true;
      readyState = "MISSING_READY_FOR_WARM";
      blockReason = null;
    } else if (
      failureReasonCode === HISTORICAL_EMPTY_PROVIDER_REASON &&
      peek.failureMetadata?.retryabilityHint === SEMANTIC_RESIDUAL_DEFER_RETRY_HINT
    ) {
      // Stored empty-candidate failures share the payload retry budget.
      // Genuine EMPTY_TRANSLATION without this hint stays terminal below.
      architectureRetryBasis =
        CONTENT_TRANSLATION_ARCHITECTURE_RETRY_BASIS.VALIDATION_DIAGNOSTICS_CONTRACT_v1;
      ready = true;
      readyState = "MISSING_READY_FOR_WARM";
      blockReason = null;
    } else if (failureReasonCode === "TERMINOLOGY_PROTECTION_VIOLATION") {
      // Unchanged source and terminology input stay residual work for coverage.
      // Provider selection is suppressed after this decision.
      architectureRetryBasis =
        CONTENT_TRANSLATION_ARCHITECTURE_RETRY_BASIS.VALIDATION_DIAGNOSTICS_CONTRACT_v1;
      ready = true;
      readyState = "MISSING_READY_FOR_WARM";
      blockReason = null;
    } else if (
      failureReasonCode != null &&
      (WARM_SAME_VERSION_TERMINAL_VALIDATION_REASONS as readonly string[]).includes(
        failureReasonCode,
      )
    ) {
      blockReason = `Terminal validation failureReasonCode=${failureReasonCode} has no proven architecture retry basis.`;
    } else if (modernAttempt) {
      blockReason = `Modern terminal attempt blocks historical UNKNOWN_LEGACY retry (failureReasonCode=${failureReasonCode ?? "null"}).`;
    } else {
      blockReason = `Terminal failure without proven retry basis (failureReasonCode=${failureReasonCode ?? "null"}).`;
    }
    if (!ready) {
      terminalFailureForCurrentVersion = true;
    }
  } else {
    architectureRetryBasis =
      disposition === "failed" && failureReasonCode === "UNKNOWN_LEGACY"
        ? CONTENT_TRANSLATION_ARCHITECTURE_RETRY_BASIS.HISTORICAL_FAILURE_SEMANTICS_UNKNOWN_LEGACY_v1
        : item.sourceKind === "collective_decision"
          ? CONTENT_TRANSLATION_ARCHITECTURE_RETRY_BASIS.COLLECTIVE_DECISION_HYDRATE_SYNC_08K2
          : CONTENT_TRANSLATION_ARCHITECTURE_RETRY_BASIS.VALIDATION_DIAGNOSTICS_CONTRACT_v1;
    ready = true;
    readyState = "MISSING_READY_FOR_WARM";
    blockReason = null;
  }

  let semanticRetryDeferred = false;
  let semanticRetryEligibleAt: string | null = null;
  let genuineFailureCount = 0;
  const currentSourcePresentationEligible =
    !currentTranslationAbsent && !liveTranslationInvalid && !liveTranslationStale;
  if (
    ready &&
    !currentSourcePresentationEligible &&
    liveSourceVersion &&
    liveLocalizationInputVersion
  ) {
    const attempts = await listContentTranslationWarmAttempts({
      sourceKind: item.sourceKind,
      sourceRecordId: item.sourceRecordId,
      limit: 50,
    });
    genuineFailureCount = countGenuineMissingTranslationFailures(
      attempts.map((attempt) => ({
        failureReasonCode: attempt.failureMetadata?.failureReasonCode ?? null,
        failureClass: attempt.failureMetadata?.failureClass ?? null,
        sourceVersion: attempt.failureMetadata?.sourceVersion ?? attempt.sourceVersion ?? null,
        localizationInputVersion: attempt.failureMetadata?.localizationInputVersion ?? null,
        targetLocale:
          typeof attempt.failureMetadata?.targetLocale === "string"
            ? attempt.failureMetadata.targetLocale
            : null,
        localeFailures: attempt.failureMetadata?.localeFailures ?? null,
      })),
      {
        liveSourceVersion,
        liveLocalizationInputVersion,
        targetLocale: item.targetLanguage,
      },
    );
  }
  if (ready) {
    semanticRetryDeferred = shouldDeferResidualSelection({
      ready,
      metadata: peek.failureMetadata,
      liveSourceVersion,
      liveLocalizationInputVersion,
    });
    if (
      failureReasonCode === "TERMINOLOGY_PROTECTION_VIOLATION" &&
      sameVersionRetryDecision === "terminal"
    ) {
      const terminologySelection = selectTerminologyMissingTranslationRetry({
        currentSourcePresentationEligible,
        liveSourceVersion,
        failedSourceVersion,
        liveLocalizationInputVersion,
        failedLocalizationInputVersion: recordedInput,
        retryEligibleAt: peek.failureMetadata?.retryEligibleAt ?? null,
        genuineFailureCount,
      });
      semanticRetryDeferred = terminologySelection !== "due";
    } else if (genuineFailureCount >= SEMANTIC_RESIDUAL_DEFER_STREAK_CAP) {
      semanticRetryDeferred = true;
    }
    if (semanticRetryDeferred) {
      semanticRetryEligibleAt = peek.failureMetadata?.retryEligibleAt ?? null;
    }
    const historicalEmptyProviderFailure =
      failureReasonCode === HISTORICAL_EMPTY_PROVIDER_REASON &&
      peek.failureMetadata?.retryabilityHint === SEMANTIC_RESIDUAL_DEFER_RETRY_HINT;
    if (
      (failureReasonCode === INVALID_PROVIDER_PAYLOAD_REASON ||
        historicalEmptyProviderFailure) &&
      liveSourceVersion &&
      liveSourceVersion !== "unloaded"
    ) {
      try {
        const payloadAttempts = await listContentTranslationWarmAttempts({
          sourceKind: item.sourceKind,
          sourceRecordId: item.sourceRecordId,
          limit: 50,
        });
        const mappedPayloadAttempts = payloadAttempts.map((attempt) => ({
          status: attempt.status,
          architectureRetryBasis: attempt.architectureRetryBasis,
          sourceVersion: attempt.sourceVersion ?? attempt.failureMetadata?.sourceVersion ?? null,
          targetLocales: attempt.targetLocales,
          attemptAt: attempt.attemptAt,
          failureReasonCode: attempt.failureMetadata?.failureReasonCode ?? null,
          failureTargetLocale:
            typeof attempt.failureMetadata?.targetLocale === "string"
              ? attempt.failureMetadata.targetLocale
              : null,
          retryabilityHint: attempt.failureMetadata?.retryabilityHint ?? null,
          localeFailures: attempt.failureMetadata?.localeFailures ?? null,
          structuredOutputContract: attempt.failureMetadata?.structuredOutputContract ?? null,
          providerPayloadKind: attempt.failureMetadata?.providerPayloadKind ?? null,
        }));
        const payloadDecision = selectInvalidProviderPayloadRetry({
          sourceKind: item.sourceKind,
          sourceRecordId: item.sourceRecordId,
          targetLocale: item.targetLanguage,
          sourceVersion: liveSourceVersion,
          attempts: mappedPayloadAttempts,
        });
        if (payloadDecision.outcome === "exhausted") {
          semanticRetryDeferred = true;
          semanticRetryEligibleAt = null;
          if (historicalEmptyProviderFailure) {
            ready = false;
            readyState = "BLOCKED";
            blockReason =
              "Same-version empty provider response retry budget is exhausted.";
            architectureRetryBasis = null;
            terminalFailureForCurrentVersion = true;
          }
        } else if (payloadDecision.outcome === "waiting") {
          semanticRetryDeferred = true;
          semanticRetryEligibleAt = payloadDecision.retryEligibleAt;
        } else if (payloadDecision.outcome === "recover_once") {
          semanticRetryDeferred = false;
          semanticRetryEligibleAt = null;
          architectureRetryBasis = payloadDecision.architectureRetryBasis;
        } else if (payloadDecision.outcome === "due") {
          semanticRetryDeferred = false;
          semanticRetryEligibleAt = null;
        }
        if (
          shouldHoldAutomaticRetryForUnsplitTruncation({
            sourceVersion: liveSourceVersion,
            targetLocale: item.targetLanguage,
            attempts: mappedPayloadAttempts,
            retryOutcome: payloadDecision.outcome,
          })
        ) {
          semanticRetryDeferred = true;
          semanticRetryEligibleAt = null;
        }
      } catch (error) {
        if (input.persistedEvidence?.strictAttemptHistory) throw error;
        // Listing failure leaves the existing ready decision. The next pass recounts.
      }
    }
    if (!warmHistoryAbsent && liveSourceVersion && liveSourceVersion !== "unloaded") {
      try {
        const history = await listContentTranslationWarmAttempts({
          sourceKind: item.sourceKind,
          sourceRecordId: item.sourceRecordId,
          limit: 50,
        });
        const mappedHistory = history.map((attempt) => ({
          status: attempt.status,
          architectureRetryBasis: attempt.architectureRetryBasis,
          sourceVersion: attempt.sourceVersion ?? attempt.failureMetadata?.sourceVersion ?? null,
          targetLocales: attempt.targetLocales,
          attemptAt: attempt.attemptAt,
          failureReasonCode: attempt.failureMetadata?.failureReasonCode ?? null,
          failureTargetLocale:
            typeof attempt.failureMetadata?.targetLocale === "string"
              ? attempt.failureMetadata.targetLocale
              : null,
          retryabilityHint: attempt.failureMetadata?.retryabilityHint ?? null,
          localeFailures: attempt.failureMetadata?.localeFailures ?? null,
          structuredOutputContract: attempt.failureMetadata?.structuredOutputContract ?? null,
          providerPayloadKind: attempt.failureMetadata?.providerPayloadKind ?? null,
        }));
        if (
          shouldHoldAutomaticRetryForUnsplitTruncation({
            sourceVersion: liveSourceVersion,
            targetLocale: item.targetLanguage,
            attempts: mappedHistory,
            retryOutcome: "due",
          })
        ) {
          semanticRetryDeferred = true;
          semanticRetryEligibleAt = null;
        }
      } catch (error) {
        if (input.persistedEvidence?.strictAttemptHistory) throw error;
        // Listing failure leaves the existing ready decision. The next pass recounts.
      }
    }
  }

  return {
    sourceResolvable,
    presentationValid,
    localeEligible: localeEligible && !redundant,
    currentTranslationAbsent,
    terminalFailureForCurrentVersion,
    activeWorkAbsent,
    architectureRetryBasis,
    failureReasonCode,
    ready,
    readyState,
    blockReason,
    liveTranslationStale,
    liveTranslationInvalid,
    attemptSourceVersion,
    semanticRetryDeferred,
    semanticRetryEligibleAt,
  };
}

/**
 * Explain residuals with retry preflight (read-only).
 */
export async function explainPublicLocalizationResidualsWithPreflight(input: {
  readonly workItems: readonly PublicLocalizationWorkItem[];
}): Promise<{
  readonly residuals: readonly PublicLocalizationResidualWithPreflight[];
  readonly selection: PublicLocalizationRetrySelection;
}> {
  const residuals: PublicLocalizationResidualWithPreflight[] = [];

  for (const item of input.workItems) {
    if (item.state === "CURRENT" || item.state === "MANUAL_PRESERVED") {
      continue;
    }

    const peek = await peekContentTranslationWarmOutboxFailure({
      sourceKind: item.sourceKind,
      sourceRecordId: item.sourceRecordId,
      targetLocale: item.targetLanguage,
    });
    const disposition = await resolveContentTranslationWarmOutboxDisposition({
      sourceKind: item.sourceKind,
      sourceRecordId: item.sourceRecordId,
      targetLocale: item.targetLanguage,
    });

    const preflight = await buildPublicLocalizationRetryPreflight({ workItem: item });

    let sourceVersionMatch: PublicLocalizationResidualWithPreflight["sourceVersionMatch"] =
      "no_row";
    if (item.sourceVersion === "unloaded") {
      sourceVersionMatch = "unloaded";
    } else {
      const row = await findContentTranslation({
        sourceKind: item.sourceKind,
        sourceRecordId: item.sourceRecordId,
        sourceVersion: item.sourceVersion,
        targetLanguage: item.targetLanguage,
      });
      if (row) {
        sourceVersionMatch =
          row.sourceVersion === item.sourceVersion ? "match" : "mismatch";
      }
    }

    let translationState = String(item.state);
    if (disposition === "published" && preflight.currentTranslationAbsent) {
      translationState = "MISSING_AFTER_DISPATCH";
    } else if (disposition === "failed") {
      translationState = "TERMINAL_FAILED";
    } else if (disposition === "pending") {
      translationState = "QUEUED";
    } else if (preflight.readyState === "MISSING_READY_FOR_WARM") {
      translationState = "MISSING";
    }

    let failureClass: string | null = null;
    if (peek.failureMetadata) {
      failureClass = peek.failureMetadata.failureClass;
    } else if (disposition === "failed") {
      failureClass = classifyLegacyOutboxLastError(peek.lastErrorRaw).failureClass;
    } else if (
      translationState === "MISSING" &&
      item.sourceKind === "collective_decision" &&
      preflight.architectureRetryBasis ===
        CONTENT_TRANSLATION_ARCHITECTURE_RETRY_BASIS.COLLECTIVE_DECISION_HYDRATE_SYNC_08K2
    ) {
      failureClass = "HISTORICAL_MISSING_AFTER_DISPATCH";
    }

    const failureMetadataVersion = peek.failureMetadata
      ? peek.failureMetadata.schema
      : disposition === "failed"
        ? "legacy_unstructured"
        : null;

    residuals.push({
      family: item.sourceKind,
      presentationIdentity: {
        sourceKind: item.sourceKind,
        sourceRecordId: item.sourceRecordId,
      },
      targetLocale: item.targetLanguage,
      translationState,
      sourceVersionMatch,
      failureClass,
      failureReasonCode: preflight.failureReasonCode,
      retryability: preflight.ready
        ? "retryable"
        : preflight.terminalFailureForCurrentVersion
          ? peek.failureMetadata?.retryabilityHint ??
            "non_retryable_until_code_or_content_change"
          : preflight.blockReason
            ? "unknown"
            : null,
      lastFailureAt: peek.lastFailureAt,
      outboxDisposition: disposition,
      mayScheduleNewWarm: preflight.ready,
      retryPreflight: preflight,
      latestAttemptAt: peek.latestAttempt?.attemptAt ?? peek.lastFailureAt,
      latestAttemptReason: peek.latestAttempt?.reason ?? null,
      latestAttemptTargetLocale:
        peek.failureMetadata?.targetLocale != null
          ? String(peek.failureMetadata.targetLocale)
          : item.targetLanguage,
      failureMetadataVersion,
    });
  }

  const ready = residuals.filter((row) => row.retryPreflight.ready);
  const blocked = residuals.filter((row) => !row.retryPreflight.ready);

  const byFamilyReady: Record<string, number> = {};
  const byLocaleReady: Record<string, number> = {};
  for (const row of ready) {
    byFamilyReady[row.family] = (byFamilyReady[row.family] ?? 0) + 1;
    byLocaleReady[row.targetLocale] = (byLocaleReady[row.targetLocale] ?? 0) + 1;
  }

  return {
    residuals,
    selection: {
      RETRY_READY_IDENTITIES: ready.length,
      RETRY_BLOCKED_IDENTITIES: blocked.length,
      ready,
      blocked,
      byFamilyReady,
      byLocaleReady,
    },
  };
}

/**
 * Presentations that may be enqueued on a gated residual retry execute
 * (ready residual identities only). Groups ready locales per presentation
 * so fan-out stays locale-precise. Does not enqueue.
 */
export type ResidualRetryPresentationSchedule = {
  readonly sourceKind: ContentTranslationSourceKind;
  readonly sourceRecordId: string;
  readonly targetLocales: readonly LanguageCode[];
  readonly readyIdentityCount: number;
  readonly architectureRetryBases: readonly string[];
};

export function selectReadyPresentationsForResidualRetry(
  selection: PublicLocalizationRetrySelection,
): readonly ResidualRetryPresentationSchedule[] {
  const byPresentation = new Map<string, ResidualRetryPresentationSchedule>();

  for (const row of selection.ready) {
    if (!row.retryPreflight.ready || row.retryPreflight.semanticRetryDeferred === true) {
      continue;
    }
    const key = `${row.presentationIdentity.sourceKind}::${row.presentationIdentity.sourceRecordId}`;
    const existing = byPresentation.get(key);
    const basis = row.retryPreflight.architectureRetryBasis;
    if (existing) {
      const locales = new Set(existing.targetLocales);
      locales.add(row.targetLocale);
      const bases = new Set(existing.architectureRetryBases);
      if (basis) {
        bases.add(basis);
      }
      byPresentation.set(key, {
        sourceKind: existing.sourceKind,
        sourceRecordId: existing.sourceRecordId,
        targetLocales: [...locales].sort((a, b) => a.localeCompare(b)) as LanguageCode[],
        readyIdentityCount: existing.readyIdentityCount + 1,
        architectureRetryBases: [...bases].sort((a, b) => a.localeCompare(b)),
      });
      continue;
    }
    byPresentation.set(key, {
      sourceKind: row.presentationIdentity.sourceKind as ContentTranslationSourceKind,
      sourceRecordId: row.presentationIdentity.sourceRecordId,
      targetLocales: [row.targetLocale],
      readyIdentityCount: 1,
      architectureRetryBases: basis ? [basis] : [],
    });
  }

  // Preserve caller order. Residual retry already sorts INVALID → STALE → MISSING
  // and drops identities whose semantic defer has not elapsed.
  return [...byPresentation.values()];
}

/**
 * Convert ready residual rows into wait/work identities (locale-precise).
 */
export function selectedReadyWorkItemsFromResiduals(
  ready: readonly PublicLocalizationResidualWithPreflight[],
): PublicLocalizationWorkItem[] {
  return ready
    .filter((row) => row.retryPreflight.ready)
    .map((row) => ({
      sourceKind: row.presentationIdentity.sourceKind as ContentTranslationSourceKind,
      sourceRecordId: row.presentationIdentity.sourceRecordId,
      sourceVersion: "unloaded",
      targetLanguage: row.targetLocale,
      state: "MISSING" as const,
      autoNodeCount: 0,
      missingOrStaleNodeCount: 0,
      fallbackPaths: [],
    }));
}
