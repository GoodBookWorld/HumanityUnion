/**
 * Pack 02G Task 04 / Step 06C.1 / 06C.2B — ContentTranslationWarmRequested consumer.
 *
 * Reloads authoritative public source + Registry targets at execution.
 * Reuses getOrCreateContentTranslation:
 *   - automatic_warm for enabled + contentTranslationEnabled locales
 *   - search_discovery for discovery-mapped kinds with enabled + searchEnabled
 *     (union with automatic; automatic preferred when both qualify)
 */

import type {
  ContentTranslationIntent,
  ContentTranslationSourceKind,
  ContentTranslationWarmReason,
  ContentTranslationWarmRequestedCommand,
  LanguageCode,
} from "@hu/types";
import { CONTENT_TRANSLATION_WARM_REQUESTED } from "@hu/types";

import type { DomainEvent } from "../../infrastructure/events/domain-event.js";
import { registerDomainEventHandler } from "../../infrastructure/integration/event-handler-registry.js";
import { CATALOGUE_EVENTS } from "../../infrastructure/events/catalogue-events.js";
import { logger } from "../../shared/observability/logger.js";
import { getOrCreateContentTranslation, loadTranslatableSource } from "./content-translation.service.js";
import {
  assertCanonicalSourceEligibleForTranslation,
  isRedundantTargetLanguage,
} from "./content-translation-eligibility.js";
import { resolveSearchDiscoveryContentTranslationWarmTargets } from "./content-translation-search-discovery-targets.js";
import { isSearchDiscoveryMappedSourceKind } from "./content-translation-search-discovery-fields.js";
import {
  mapWithConcurrency,
  resolveContentTranslationWarmLocaleConcurrency,
} from "./content-translation-warm-concurrency.js";
import {
  classifyContentTranslationMaterializationFailure,
  classifyContentTranslationWarmFailure,
} from "./content-translation-warm-failure.js";
import {
  ContentTranslationValidationError,
  SEMANTIC_RESIDUAL_DEFER_RETRY_HINT,
  encodeContentTranslationFailureMetadata,
  terminologyFailureDiagnosticForMetadata,
  isSemanticResidualDeferReason,
  normalizeExactValidationReasonCode,
  resolvePersistedFailureReasonCode,
  resolveValidationReasonCodeFromError,
  resolveContentTranslationProviderPayloadKind,
  semanticResidualRetryEligibleAtIso,
} from "./content-translation-failure-metadata.js";
import { isContentTranslationProviderPayloadKind, isImmediateTerminalProviderPayloadKind } from "./content-translation-provider-payload.js";
import {
  consumeTruncationReleaseOnce,
  deferContentTranslationWarmMemoryForPacingForTests,
  listContentTranslationWarmAttempts,
  listContentTranslationWarmMemoryPendingForTests,
  markContentTranslationWarmMemoryFailedForTests,
  markContentTranslationWarmMemoryPublishedForTests,
} from "./content-translation-warm-enqueue.js";
import { buildContentTranslationWarmTargetDiagnostic } from "./content-translation-warm-diagnostic.js";
import { resolveAutomaticContentTranslationWarmTargets } from "./content-translation-warm-targets.js";
import {
  SCOPED_CT_AGGREGATE_TYPE,
  SCOPED_CT_WARM_REQUESTED,
  parseScopedCtWarmPayload,
} from "./content-translation-scoped-recovery.js";
import {
  buildContentTranslationWorkIdentity,
  buildContentTranslationWorkIdentityKey,
} from "./content-translation-work-identity.js";
import {
  LocalizationProviderPacingDeferredError,
  isLocalizationProviderPacingDeferredError,
  laterLocalizationInstant,
  localizationProviderNowMs,
} from "./localization-provider-governor.js";
import { truncationReleaseDecision, truncationReleaseMatchesLive } from "./content-translation-truncation-release.js";
import { isContentTranslationFrozen, TranslationProviderError } from "./translation.config.js";

export const CONTENT_TRANSLATION_WARM_CONSUMER_ID = "content-translation-warm-v1" as const;

/** Process-local in-flight guard — persistence unique index is the multi-instance guarantee. */
const inFlightWork = new Map<string, Promise<unknown>>();

export type ContentTranslationWarmLocaleOutcome =
  | {
      readonly targetLanguage: LanguageCode;
      readonly workIdentityKey: string;
      readonly status:
        | "skipped_existing"
        | "skipped_source_language"
        | "generated"
        | "skipped_ineligible"
        | "authorization_withheld"
        | "deferred_pacing";
      /** Set only for deferred_pacing. The provider permit time, not a failure. */
      readonly pacingNextAllowedAt?: string;
    }
  | {
      readonly targetLanguage: LanguageCode;
      readonly workIdentityKey: string;
      readonly status: "failed";
      readonly failureClass: "retryable" | "non_retryable";
      /** Materialization failure class (VALIDATION_FAILED, PROVIDER_*, …). */
      readonly materializationFailureClass: string;
      readonly errorCode: string;
      /** Exact validator reason — never the generic string "VALIDATION_FAILED". */
      readonly failureReasonCode: string;
      readonly localizationInputVersion?: string | null;
      /** Allowlisted payload diagnostic. Absent for every other failure. */
      readonly providerPayloadKind?: string | null;
      /** Structured terminology violations. Absent for every other failure. */
      readonly terminologyViolations?: readonly {
        readonly conceptId: string;
        readonly violationType: "missing_preferred" | "residual_canonical";
      }[] | null;
    };

export interface ContentTranslationWarmProcessResult {
  readonly sourceKind: ContentTranslationSourceKind;
  readonly sourceRecordId: string;
  readonly sourceVersion: string | null;
  readonly sourceLanguage: LanguageCode | null;
  readonly outcome:
    | "completed"
    | "skipped_missing_source"
    | "skipped_ineligible"
    | "failed_retryable"
    /** Pack 08I.14B.3 — locale failure without CURRENT; must not mark warm success. */
    | "failed_terminal"
    /** Global pacing permit is closed. Not a provider failure. */
    | "deferred_pacing";
  readonly locales: readonly ContentTranslationWarmLocaleOutcome[];
}

function parseWarmCommand(
  payload: Record<string, unknown>,
): ContentTranslationWarmRequestedCommand {
  const commandName = payload.commandName;
  const sourceKind = payload.sourceKind;
  const sourceRecordId = payload.sourceRecordId;
  const requestedAt = payload.requestedAt;
  const reason = payload.reason;

  if (commandName !== CONTENT_TRANSLATION_WARM_REQUESTED) {
    throw new TranslationProviderError(
      "bad_request",
      "Invalid ContentTranslationWarmRequested commandName.",
    );
  }
  if (typeof sourceKind !== "string" || !sourceKind.trim()) {
    throw new TranslationProviderError("bad_request", "Invalid warm request sourceKind.");
  }
  if (typeof sourceRecordId !== "string" || !sourceRecordId.trim()) {
    throw new TranslationProviderError("bad_request", "Invalid warm request sourceRecordId.");
  }
  if (typeof requestedAt !== "string" || !requestedAt.trim()) {
    throw new TranslationProviderError("bad_request", "Invalid warm request requestedAt.");
  }

  const targetLocales = Array.isArray(payload.targetLocales)
    ? ([
        ...new Set(
          payload.targetLocales
            .filter((locale): locale is string => typeof locale === "string")
            .map((locale) => locale.trim())
            .filter(Boolean),
        ),
      ] as LanguageCode[])
    : undefined;
  const architectureRetryBasis =
    typeof payload.architectureRetryBasis === "string" &&
    payload.architectureRetryBasis.trim().length > 0
      ? payload.architectureRetryBasis.trim()
      : undefined;

  return {
    commandName: CONTENT_TRANSLATION_WARM_REQUESTED,
    sourceKind: sourceKind as ContentTranslationSourceKind,
    sourceRecordId: sourceRecordId.trim(),
    requestedAt,
    reason: (typeof reason === "string" ? reason : "public_mutation") as ContentTranslationWarmReason,
    ...(targetLocales?.length ? { targetLocales } : {}),
    ...(architectureRetryBasis ? { architectureRetryBasis } : {}),
    ...(typeof payload.sourceVersion === "string" && payload.sourceVersion.trim()
      ? { sourceVersion: payload.sourceVersion.trim() }
      : {}),
  };
}

async function withWorkIdentityLock<T>(
  workIdentityKey: string,
  run: () => Promise<T>,
): Promise<T> {
  const existing = inFlightWork.get(workIdentityKey);
  if (existing) {
    await existing.catch(() => undefined);
  }
  const pending = run();
  inFlightWork.set(workIdentityKey, pending);
  try {
    return await pending;
  } finally {
    if (inFlightWork.get(workIdentityKey) === pending) {
      inFlightWork.delete(workIdentityKey);
    }
  }
}

/**
 * Core warm processor — callable from outbox handler or tests.
 */
export async function processContentTranslationWarmRequested(
  input: ContentTranslationWarmRequestedCommand | Record<string, unknown>,
  options?: { readonly eventId?: string | null },
): Promise<ContentTranslationWarmProcessResult> {
  const command =
    "commandName" in input && input.commandName === CONTENT_TRANSLATION_WARM_REQUESTED
      ? (input as ContentTranslationWarmRequestedCommand)
      : parseWarmCommand(input as Record<string, unknown>);

  // Already-queued events drain as completed no-ops: no source load, no provider, no retry.
  if (isContentTranslationFrozen()) {
    logger.info("content_translation.warm.frozen", {
      component: "content-translation-warm",
      sourceKind: command.sourceKind,
      sourceRecordId: command.sourceRecordId,
      reason: command.reason,
    });
    return {
      sourceKind: command.sourceKind,
      sourceRecordId: command.sourceRecordId,
      sourceVersion: null,
      sourceLanguage: null,
      outcome: "completed",
      locales: [],
    };
  }

  logger.info("content_translation.warm.consume_start", {
    component: "content-translation-warm",
    sourceKind: command.sourceKind,
    sourceRecordId: command.sourceRecordId,
    reason: command.reason,
  });

  const source = await loadTranslatableSource({
    sourceKind: command.sourceKind,
    sourceRecordId: command.sourceRecordId,
  });

  if (!source) {
    logger.warn("content_translation.warm.skipped_missing_source", {
      component: "content-translation-warm",
      sourceKind: command.sourceKind,
      sourceRecordId: command.sourceRecordId,
      // Pack 08K.2 — must not ack outbox success: that left identities MISSING
      // forever after Collective Decision Map sync failures.
      outcome: "failed_retryable",
      failureClass: "SOURCE_UNAVAILABLE",
    });
    throw new TranslationProviderError(
      "unavailable",
      `Content translation warm source unavailable for ${command.sourceKind}.`,
    );
  }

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
  } catch (error) {
    logger.info("content_translation.warm.skipped_ineligible", {
      component: "content-translation-warm",
      sourceKind: source.sourceKind,
      sourceRecordId: source.sourceRecordId,
      sourceVersion: source.sourceVersion,
      error: error instanceof Error ? error.message : String(error),
    });
    return {
      sourceKind: source.sourceKind,
      sourceRecordId: source.sourceRecordId,
      sourceVersion: source.sourceVersion,
      sourceLanguage: source.sourceLanguage,
      outcome: "skipped_ineligible",
      locales: [],
    };
  }

  const { registryCandidates, warmTargetLocales: automaticTargets } =
    await resolveAutomaticContentTranslationWarmTargets({
      excludeSourceLanguage: source.sourceLanguage,
    });
  const automaticTargetSet = new Set(automaticTargets);

  // Step 06C.2B — discovery-mapped kinds also fan out enabled+searchEnabled locales.
  let registryTargets = automaticTargets;
  if (isSearchDiscoveryMappedSourceKind(source.sourceKind)) {
    const discovery = await resolveSearchDiscoveryContentTranslationWarmTargets({
      excludeSourceLanguage: source.sourceLanguage,
    });
    registryTargets = [
      ...new Set([...automaticTargets, ...discovery.warmTargetLocales]),
    ].sort((a, b) => a.localeCompare(b)) as LanguageCode[];
  }

  // Pack 08K.2.2 — residual retry may constrain fan-out to ready locales only.
  let targets = registryTargets;
  if (command.targetLocales?.length) {
    const allowed = new Set(command.targetLocales);
    targets = registryTargets.filter((locale) => allowed.has(locale));
    if (targets.length === 0) {
      throw new TranslationProviderError(
        "bad_request",
        isSearchDiscoveryMappedSourceKind(source.sourceKind)
          ? "Residual retry targetLocales empty after Registry warm-target intersection."
          : "Residual retry targetLocales empty after Registry automatic-target intersection.",
      );
    }
  }

  logger.info("content_translation.warm.target_resolution", {
    ...buildContentTranslationWarmTargetDiagnostic({
      sourceKind: source.sourceKind,
      sourceRecordId: source.sourceRecordId,
      sourceVersion: source.sourceVersion,
      sourceLanguage: source.sourceLanguage,
      registryCandidates,
      warmTargetLocales: targets,
    }),
    targetLocalesConstrained: Boolean(command.targetLocales?.length),
  });

  const concurrency = resolveContentTranslationWarmLocaleConcurrency();
  let sawRetryableFailure = false;
  let sawNonRetryableFailure = false;

  const locales = await mapWithConcurrency(targets, concurrency, async (targetLanguage) => {
    const identity = buildContentTranslationWorkIdentity({
      sourceKind: source.sourceKind,
      sourceRecordId: source.sourceRecordId,
      sourceVersion: source.sourceVersion,
      targetLanguage,
    });
    const workIdentityKey = buildContentTranslationWorkIdentityKey(identity);

    if (
      isRedundantTargetLanguage({
        sourceLanguage: source.sourceLanguage,
        targetLanguage,
      })
    ) {
      return {
        targetLanguage,
        workIdentityKey,
        status: "skipped_source_language" as const,
      };
    }

    // Prefer automatic_warm when locale qualifies for both Search + Extended Localization.
    const intent: ContentTranslationIntent = automaticTargetSet.has(targetLanguage)
      ? "automatic_warm"
      : "search_discovery";

    try {
      const releaseAttempts = await listContentTranslationWarmAttempts({
        sourceKind: source.sourceKind,
        sourceRecordId: source.sourceRecordId,
        limit: 50,
      });
      const release = truncationReleaseDecision({
        sourceKind: source.sourceKind,
        sourceRecordId: source.sourceRecordId,
        targetLocale: targetLanguage,
        sourceVersion: source.sourceVersion,
        attempts: releaseAttempts.map((attempt) => ({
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
        })),
      });
      if (release.required) {
        const eventId = options?.eventId?.trim() ?? "";
        const authorized =
          !release.exhausted &&
          truncationReleaseMatchesLive(command, {
            sourceKind: source.sourceKind,
            sourceRecordId: source.sourceRecordId,
            targetLocale: targetLanguage,
            sourceVersion: source.sourceVersion,
          });
        const spent =
          authorized && eventId ? await consumeTruncationReleaseOnce(eventId) : null;
        if (spent !== "consumed") {
          logger.info("content_translation.warm.authorization_withheld", {
            component: "content-translation-warm",
            sourceKind: source.sourceKind,
            sourceRecordId: source.sourceRecordId,
            sourceVersion: source.sourceVersion,
            targetLanguage,
            exhausted: release.exhausted,
          });
          return {
            targetLanguage,
            workIdentityKey,
            status: "authorization_withheld" as const,
          };
        }
      }

      const result = await withWorkIdentityLock(workIdentityKey, () =>
        getOrCreateContentTranslation({
          sourceKind: source.sourceKind,
          sourceRecordId: source.sourceRecordId,
          targetLanguage,
          generateIfMissing: true,
          intent,
        }),
      );

      // Pack 08I.14B.3 — enqueue/skip without CURRENT translation is not success.
      const status = result.generated
        ? ("generated" as const)
        : result.translation && !result.translation.stale
          ? ("skipped_existing" as const)
          : ("skipped_ineligible" as const);

      if (status === "skipped_ineligible") {
        sawNonRetryableFailure = true;
      }

      logger.info("content_translation.warm.locale_result", {
        component: "content-translation-warm",
        sourceKind: source.sourceKind,
        sourceRecordId: source.sourceRecordId,
        sourceVersion: source.sourceVersion,
        targetLanguage,
        workIdentityKey,
        status,
        generated: result.generated,
      });

      return { targetLanguage, workIdentityKey, status };
    } catch (error) {
      if (isLocalizationProviderPacingDeferredError(error)) {
        return {
          targetLanguage,
          workIdentityKey,
          status: "deferred_pacing" as const,
          pacingNextAllowedAt: error.nextAllowedAt,
        };
      }
      const materialization = classifyContentTranslationMaterializationFailure(error);
      const failureClass = classifyContentTranslationWarmFailure(error);
      const errorCode =
        error instanceof TranslationProviderError ? error.code : "unknown";
      // Pack 08K.2.5 — exact reason from original error; never collapse to failureClass.
      const failureReasonCode = resolvePersistedFailureReasonCode({
        failureReasonCode:
          materialization.failureReasonCode ??
          resolveValidationReasonCodeFromError(error),
        failureClass: materialization.failureClass,
      });

      logger.warn("content_translation.warm.locale_failed", {
        component: "content-translation-warm",
        sourceKind: source.sourceKind,
        sourceRecordId: source.sourceRecordId,
        sourceVersion: source.sourceVersion,
        targetLanguage,
        workIdentityKey,
        failureClass,
        materializationFailureClass: materialization.failureClass,
        errorCode,
        failureReasonCode,
        error: error instanceof Error ? error.message : String(error),
      });

      if (failureClass === "retryable") {
        sawRetryableFailure = true;
      } else {
        sawNonRetryableFailure = true;
      }

      return {
        targetLanguage,
        workIdentityKey,
        status: "failed" as const,
        failureClass,
        materializationFailureClass: materialization.failureClass,
        errorCode,
        failureReasonCode,
        localizationInputVersion:
          error instanceof ContentTranslationValidationError
            ? error.localizationInputVersion
            : null,
        providerPayloadKind: resolveContentTranslationProviderPayloadKind(error),
        terminologyViolations:
          error instanceof ContentTranslationValidationError
            ? error.terminologyViolations
            : null,
      };
    }
  });

  const materializedOk = locales.every(
    (locale) =>
      locale.status === "generated" ||
      locale.status === "skipped_existing" ||
      locale.status === "skipped_source_language" ||
      locale.status === "authorization_withheld",
  );

  if (
    !sawRetryableFailure &&
    !sawNonRetryableFailure &&
    locales.some((locale) => locale.status === "deferred_pacing")
  ) {
    // Pacing closed the permit before Gemini. This is not delivery, not a
    // semantic failure, and not Gate E. The same outbox event stays pending.
    let nextAllowedAt: string | null = null;
    for (const locale of locales) {
      if (locale.status !== "deferred_pacing") {
        continue;
      }
      nextAllowedAt = laterLocalizationInstant(nextAllowedAt, locale.pacingNextAllowedAt);
    }
    throw new LocalizationProviderPacingDeferredError(
      nextAllowedAt ?? new Date(Date.now() + 10_000).toISOString(),
    );
  }

  if (!materializedOk || sawRetryableFailure || sawNonRetryableFailure) {
    const outcome = sawRetryableFailure ? "failed_retryable" : "failed_terminal";
    const failedLocales = locales.filter((locale) => locale.status === "failed") as Array<
      Extract<ContentTranslationWarmLocaleOutcome, { status: "failed" }>
    >;
    const firstFailed = failedLocales[0];

    const localeFailures = failedLocales.map((locale) => ({
      targetLocale: locale.targetLanguage,
      failureClass: locale.materializationFailureClass,
      failureReasonCode: normalizeExactValidationReasonCode(locale.failureReasonCode),
      retryabilityHint:
        locale.failureClass === "retryable"
          ? "retryable"
          : "non_retryable_until_code_or_content_change",
    }));

    const reasonCode = normalizeExactValidationReasonCode(
      firstFailed?.failureReasonCode ??
        localeFailures[0]?.failureReasonCode ??
        "OTHER_VALIDATION_FAILURE",
    );
    const materializationFailureClass =
      firstFailed?.materializationFailureClass ??
      (reasonCode === "INVALID_PROVIDER_PAYLOAD"
        ? "PROVIDER_INVALID_RESPONSE"
        : "VALIDATION_FAILED");

    // Semantic/validity rejection is not a provider outage. Do not redeliver
    // it as unavailable, and do not arm Gate E. Record a bounded defer instead.
    const semanticOnly =
      !sawRetryableFailure &&
      failedLocales.length > 0 &&
      failedLocales.every((locale) => isSemanticResidualDeferReason(locale.failureReasonCode));

    let retryEligibleAt: string | null = null;
    let localizationInputVersion: string | null = null;
    if (semanticOnly) {
      const failedAtMs = Date.now();
      let streak = 1;
      try {
        const prior = await listContentTranslationWarmAttempts({
          sourceKind: source.sourceKind,
          sourceRecordId: source.sourceRecordId,
        });
        streak =
          prior.filter((attempt) => {
            const attemptVersion =
              attempt.failureMetadata?.sourceVersion ?? attempt.sourceVersion ?? null;
            return (
              isSemanticResidualDeferReason(attempt.failureMetadata?.failureReasonCode) &&
              attemptVersion === source.sourceVersion
            );
          }).length + 1;
      } catch {
        streak = 1;
      }
      retryEligibleAt = semanticResidualRetryEligibleAtIso({ failedAtMs, streak });
      localizationInputVersion =
        failedLocales.find((locale) => locale.localizationInputVersion)?.localizationInputVersion ??
        null;
    }

    const persistedHint = semanticOnly
      ? SEMANTIC_RESIDUAL_DEFER_RETRY_HINT
      : firstFailed?.failureClass === "retryable"
        ? "retryable"
        : "non_retryable_until_code_or_content_change";
    const providerPayloadKind = isContentTranslationProviderPayloadKind(
      firstFailed?.providerPayloadKind,
    )
      ? firstFailed.providerPayloadKind
      : null;
    const persistedLocaleFailures = semanticOnly
      ? localeFailures.map((row) => ({
          ...row,
          retryabilityHint: SEMANTIC_RESIDUAL_DEFER_RETRY_HINT,
        }))
      : localeFailures;

    const metaMessage = encodeContentTranslationFailureMetadata({
      schema: "content_translation_failure_meta_v1",
      validationContractVersion: "v1",
      failureClass: materializationFailureClass,
      failureReasonCode: reasonCode,
      sourceKind: source.sourceKind,
      sourceRecordId: source.sourceRecordId,
      sourceVersion: source.sourceVersion,
      targetLocale: firstFailed?.targetLanguage ?? null,
      failedAt: new Date().toISOString(),
      retryabilityHint: persistedHint,
      ...(persistedLocaleFailures.length ? { localeFailures: persistedLocaleFailures } : {}),
      ...(retryEligibleAt ? { retryEligibleAt } : {}),
      ...(localizationInputVersion ? { localizationInputVersion } : {}),
      ...(providerPayloadKind ? { providerPayloadKind } : {}),
      ...terminologyFailureDiagnosticForMetadata({
        failureReasonCode: reasonCode,
        violations: firstFailed?.terminologyViolations ?? null,
      }),
    });

    const err = new TranslationProviderError(
      sawRetryableFailure ? "unavailable" : "bad_request",
      metaMessage,
    );
    if (semanticOnly || isImmediateTerminalProviderPayloadKind(providerPayloadKind)) {
      (err as Error & { immediateTerminalOutboxFailure?: boolean }).immediateTerminalOutboxFailure =
        true;
    }
    logger.warn(
      sawRetryableFailure
        ? "content_translation.warm.consume_retryable"
        : "content_translation.warm.consume_terminal_failure",
      {
        component: "content-translation-warm",
        sourceKind: source.sourceKind,
        sourceRecordId: source.sourceRecordId,
        sourceVersion: source.sourceVersion,
        outcome,
        failureClass: materializationFailureClass,
        failureReasonCode: reasonCode,
        localeStatuses: locales.map((locale) => locale.status),
      },
    );
    // Attach locale outcomes for tests / operator diagnostics.
    (err as Error & { warmResult?: ContentTranslationWarmProcessResult }).warmResult = {
      sourceKind: source.sourceKind,
      sourceRecordId: source.sourceRecordId,
      sourceVersion: source.sourceVersion,
      sourceLanguage: source.sourceLanguage,
      outcome,
      locales,
    };
    throw err;
  }

  logger.info("content_translation.warm.consume_complete", {
    component: "content-translation-warm",
    sourceKind: source.sourceKind,
    sourceRecordId: source.sourceRecordId,
    sourceVersion: source.sourceVersion,
    sourceLanguage: source.sourceLanguage,
    warmTargetLocales: targets,
    localeCount: locales.length,
  });

  if (targets.length > 0) {
    void import("./localization-reconciliation-driver.js").then(
      ({ wakeReadinessAfterContentTranslationPublish }) =>
        wakeReadinessAfterContentTranslationPublish(targets),
    );
  }

  return {
    sourceKind: source.sourceKind,
    sourceRecordId: source.sourceRecordId,
    sourceVersion: source.sourceVersion,
    sourceLanguage: source.sourceLanguage,
    outcome: "completed",
    locales,
  };
}

export async function handleContentTranslationWarmRequestedEvent(
  envelope: DomainEvent<Record<string, unknown>>,
): Promise<void> {
  if (envelope.eventName !== CATALOGUE_EVENTS.contentTranslationWarmRequested) {
    return;
  }
  if (envelope.aggregateType === SCOPED_CT_AGGREGATE_TYPE ||
      envelope.payload.commandName === SCOPED_CT_WARM_REQUESTED ||
      envelope.eventId.startsWith("scoped-ct-warm:")) {
    const scoped = envelope.aggregateType === SCOPED_CT_AGGREGATE_TYPE
      ? parseScopedCtWarmPayload(envelope.payload, envelope.aggregateId, envelope.eventId)
      : null;
    if (!scoped) return;
    const { identity, recoveryId } = scoped;
    const { runScopedLocalizationRecovery } = await import("./scoped-localization-recovery-dispatch.js");
    const workIdentityKey = buildContentTranslationWorkIdentityKey(buildContentTranslationWorkIdentity({
      sourceKind: identity.kind,
      sourceRecordId: identity.sourceId,
      sourceVersion: identity.version,
      targetLanguage: identity.locale,
    }));
    try {
      await runScopedLocalizationRecovery(recoveryId, identity, () => withWorkIdentityLock(workIdentityKey, async () => {
        try {
          const result = await getOrCreateContentTranslation({
            sourceKind: identity.kind,
            sourceRecordId: identity.sourceId,
            targetLanguage: identity.locale,
            intent: "automatic_warm",
            generateIfMissing: true,
            scopedRecoveryVersion: identity.version,
          });
          return result.generated ? "succeeded" : "skipped";
        } catch (error) {
          // Scoped work spends at most once; never defer or retry the warm event.
          return isLocalizationProviderPacingDeferredError(error) ? "skipped" : "failed";
        }
      }));
    } catch {
      // If the durable fence itself errors, never send this event through the
      // ordinary outbox retry/defer path.
      throw Object.assign(new Error("Scoped content translation recovery could not be completed."), {
        immediateTerminalOutboxFailure: true,
      });
    }
    return;
  }
  await processContentTranslationWarmRequested(envelope.payload, {
    eventId: envelope.eventId,
  });
}

export function registerContentTranslationWarmHandlers(): void {
  registerDomainEventHandler({
    consumerId: CONTENT_TRANSLATION_WARM_CONSUMER_ID,
    eventName: CATALOGUE_EVENTS.contentTranslationWarmRequested,
    handle: async (envelope) => {
      await handleContentTranslationWarmRequestedEvent(
        envelope as DomainEvent<Record<string, unknown>>,
      );
    },
  });
}

/**
 * Drain memory warm queue for unit tests (no Mongo dispatcher).
 */
export async function processContentTranslationWarmMemoryQueueForTests(): Promise<
  readonly ContentTranslationWarmProcessResult[]
> {
  const pending = listContentTranslationWarmMemoryPendingForTests();
  const results: ContentTranslationWarmProcessResult[] = [];
  const nowMs = localizationProviderNowMs();
  for (const row of pending) {
    if (row.availableAt) {
      const dueMs = Date.parse(row.availableAt);
      if (Number.isFinite(dueMs) && dueMs > nowMs) {
        continue;
      }
    }
    try {
      const result = await processContentTranslationWarmRequested(row.command, {
        eventId: row.eventId,
      });
      markContentTranslationWarmMemoryPublishedForTests(row.eventId);
      results.push(result);
    } catch (error) {
      if (isLocalizationProviderPacingDeferredError(error)) {
        deferContentTranslationWarmMemoryForPacingForTests(row.eventId, error.nextAllowedAt);
        continue;
      }
      markContentTranslationWarmMemoryFailedForTests(
        row.eventId,
        error instanceof Error ? error.message : "warm memory drain failure",
      );
      throw error;
    }
  }
  return results;
}
