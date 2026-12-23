/**
 * Durable server-side WEB_UI preparation for LanguageActivationJob (Step 15C).
 *
 * One batch per tick. Checkpoints + batch values in child Mongo collections.
 * Never publishes partial catalogs. Live terminology only.
 * Does not call Gemini from HTTP/status paths — callers schedule ticks.
 */

import { randomUUID } from "node:crypto";

import type {
  LanguageActivationJobRecord,
  LanguageActivationWebUiDomainProgress,
  WebUiActivationCheckpointRecord,
  WebUiActivationTransientFailure,
  WebUiLeafReuseSource,
  WebUiMessagePackRecord,
  WebUiMessageTree,
  WebUiStructureFailureDiagnostic,
} from "@hu/types";

import { resolveLanguagePreparationLocaleMetadata } from "../language-preparation/language-registry-metadata.js";
import { resolveProviderTerminologyContext } from "../language/terminology-glossary/terminology-glossary.provider-context.js";
import {
  isLocalizationProviderPacingDeferredError,
  laterLocalizationInstant,
  localizationProviderNowMs,
  readLocalizationProviderPacing,
  readLocalizationProviderCooldown,
} from "../language/localization-provider-governor.js";
import { peekThinGeminiCooldownSnapshot } from "../language/media-plp-materializer/thin-gemini-provider-state.js";
import type {
  TranslationProviderRequest,
  TranslationProviderResult,
} from "../language/translation-provider.js";
import { TranslationProviderError } from "../language/translation.config.js";
import { classifyEnglishIdenticalWebUiTree } from "./web-ui-identical-classification.js";
import {
  assertCompletePublicWebUiDraft,
  buildWebUiDraftTerminologyContext,
  buildWebUiSourceFingerprintsByPath,
  hashWebUiEnglishFlatMap,
  isWebUiProviderBatchNonRetryable,
  loadPublicWebUiEnglishCorpus,
  planWebUiDraftBatches,
  resolveOfflineWebUiProviderTimeoutMs,
  sanitizeWebUiActivationFailureDetail,
  translateWebUiProviderBatch,
  unflattenWebUiMessageMap,
  WebUiDraftBuilderError,
  type WebUiDraftBatchPlan,
} from "./web-ui-draft-builder.js";
import { computeActivationCooldownNextAttemptAt } from "../language/activation-provider-transient-recovery.js";
import {
  classifyWebUiTransientFailure,
  computeWebUiCooldownNextAttemptAt,
  isWebUiTransientProviderError,
  webUiProviderCooldownDetail,
} from "./web-ui-provider-cooldown.js";
import {
  classifyWebUiStructureFailure,
  isRecoverableWebUiProviderPayloadShapeFailure,
  isRecoverableWebUiProviderPayloadShapeMessage,
  isRetryableWebUiProviderOutputStructureFailure,
  WEB_UI_PROVIDER_SHAPE_STRUCTURE_FAILURE_BOUND,
  WEB_UI_PROVIDER_SHAPE_VERSION,
  WEB_UI_STRUCTURE_BLOCKED_DETAIL,
  WEB_UI_STRUCTURE_BLOCKED_REASON,
  WEB_UI_STRUCTURE_PACING_REASON,
  WEB_UI_STRUCTURE_RECOVERY_BACKOFF_MS,
  WEB_UI_STRUCTURE_RECOVERY_OUTER_MAX_CYCLES,
  WEB_UI_STRUCTURE_RETRY_DETAIL,
  WEB_UI_STRUCTURE_RETRY_REASON,
  webUiProviderShapeFailureCountForBound,
  webUiStructureRecoveryCycleCount,
} from "./web-ui-provider-output-structure.js";
import {
  assembleWebUiActivationTranslatedMap,
  getWebUiActivationBatch,
  getWebUiActivationCheckpoint,
  getWebUiActivationCheckpointByJobId,
  listIncompleteWebUiActivationCheckpoints,
  listWebUiActivationBatches,
  upsertWebUiActivationBatch,
  upsertWebUiActivationCheckpoint,
} from "./web-ui-activation-checkpoint.repository.js";
import { WebUiMessagePackRevisionConflictError } from "./web-ui-message-pack.errors.js";
import {
  compareAndSetWebUiMessagePack,
  getPublishedWebUiMessagePackByLocale,
  getWebUiMessagePackByLocale,
  writePublishedWebUiSourceFingerprints,
} from "./web-ui-message-pack.repository.js";
import {
  assessWebUiMessageTreeReadiness,
} from "../language/language-localization-activation/assess-web-ui-catalog-readiness.js";
import { tryAdoptPackagedWebUiCatalog } from "./adopt-packaged-web-ui-catalog.js";
import { collectStringPaths, loadBundledWebUiMessagePackFromFs } from "./web-ui-message-pack.validate.js";
import {
  classifyWebUiCatalogLeaves,
  WEB_UI_PARTIAL_REUSE_CONTRACT,
} from "./web-ui-leaf-reuse.js";
import { loadPackagedWebUiCatalog } from "./packaged-web-ui-catalog.js";

export type WebUiActivationTickResult = {
  readonly done: boolean;
  readonly needsAnotherTick: boolean;
  readonly published: boolean;
  readonly webUi: LanguageActivationWebUiDomainProgress;
  readonly checkpoint: WebUiActivationCheckpointRecord | null;
  readonly providerCalls: number;
  /**
   * Shared provider cooldown blocked the next provider batch.
   * Checkpoint bytes are unchanged. Caller wakes at this instant.
   */
  readonly deferredUntil?: string | null;
};

export type WebUiActivationPreparationDeps = {
  readonly translator?: (
    request: TranslationProviderRequest,
  ) => Promise<TranslationProviderResult>;
  readonly loadLiveTerminology?: (locale: string) => Promise<string>;
  readonly now?: () => string;
  /** Test-only: limit planned batches (does not change production). */
  readonly includePaths?: readonly string[];
  /**
   * Optional packaged catalog loader (defaults to API assets).
   * Used by Activate Localization adoption before the provider path.
   */
  readonly loadPackagedWebUiCatalog?: (locale: string) => WebUiMessageTree | null;
  /** Test seam. Production reads the bundled filesystem catalog. */
  readonly loadBundledWebUiCatalog?: (locale: string) => WebUiMessageTree | null;
  readonly env?: {
    readonly TRANSLATION_PROVIDER?: string;
    readonly HU_READ_ONLY_DIAGNOSTIC?: string;
  };
  /**
   * Test seam. Production reads the shared Gate E cooldown document.
   * Must not arm or extend pressure.
   */
  readonly readProviderCooldown?: () => Promise<{
    readonly active: boolean;
    readonly cooldownUntil: string | null;
  }>;
};

function nowIso(deps: WebUiActivationPreparationDeps): string {
  return (deps.now ?? (() => new Date().toISOString()))();
}

/**
 * Seed ok batches only from leaves proven current by per-leaf English fingerprints.
 * A non-empty localized string is not enough. Existing ok batches whose leaves
 * are no longer proven are returned to pending so a catalog change cannot
 * publish them unchanged.
 */
export async function seedWebUiActivationBatchesFromPublishedPack(input: {
  readonly checkpointId: string;
  readonly locale: string;
  readonly flat: Readonly<Record<string, string>>;
  readonly deps?: WebUiActivationPreparationDeps;
}): Promise<{
  readonly seededBatchCount: number;
  readonly totalBatchCount: number;
}> {
  const deps = input.deps ?? {};
  const stamp = nowIso(deps);
  const published = await getPublishedWebUiMessagePackByLocale(input.locale);
  const batches = planWebUiDraftBatches(input.flat);
  const decisions = classifyWebUiCatalogLeaves({
    englishFlat: input.flat,
    mongo: published?.messages ?? null,
    mongoSourceFingerprintsByPath: published?.sourceFingerprintsByPath ?? null,
    packaged: null,
    bundled: null,
  });

  const provenValue = (key: string): string | null => {
    const decision = decisions.get(key);
    if (decision?.classification === "REUSE_CURRENT" && decision.value != null) {
      return decision.value;
    }
    return null;
  };

  const existingBatches = await listWebUiActivationBatches(input.checkpointId, "primary");
  for (const existing of existingBatches) {
    if (existing.status !== "ok") {
      continue;
    }
    const stillProven = existing.keys.every(
      (key) => provenValue(key) != null && existing.values[key] === provenValue(key),
    );
    if (stillProven) {
      continue;
    }
    const kept: Record<string, string> = {};
    for (const key of existing.keys) {
      const value = provenValue(key);
      if (value != null) {
        kept[key] = value;
      }
    }
    await upsertWebUiActivationBatch({
      checkpointId: existing.checkpointId,
      batchId: existing.batchId,
      phase: existing.phase,
      namespace: existing.namespace,
      keys: existing.keys,
      values: kept,
      status: "pending",
      attempts: existing.attempts,
      reason: "source leaf reconsidered",
      preparationProvenance: null,
      reuseSource: null,
      reusedKeyCount: Object.keys(kept).length,
      providerKeyCount: null,
      updatedAt: stamp,
    });
  }

  let seededBatchCount = 0;
  for (const batch of batches) {
    const values: Record<string, string> = {};
    let reusable = true;
    for (const key of batch.keys) {
      const value = provenValue(key);
      if (value == null) {
        reusable = false;
        break;
      }
      values[key] = value;
    }
    if (!reusable) {
      continue;
    }
    const existing = await getWebUiActivationBatch({
      checkpointId: input.checkpointId,
      batchId: batch.id,
      phase: "primary",
    });
    if (
      existing?.status === "ok" &&
      batch.keys.every((key) => existing.values[key] === values[key])
    ) {
      seededBatchCount += 1;
      continue;
    }
    await upsertWebUiActivationBatch({
      checkpointId: input.checkpointId,
      batchId: batch.id,
      phase: "primary",
      namespace: batch.namespace,
      keys: batch.keys,
      values,
      status: "ok",
      attempts: 0,
      reason: "reused from published pack",
      preparationProvenance: "REUSED_EXISTING_VALID",
      reuseSource: "MONGO_PUBLISHED",
      reusedKeyCount: batch.keys.length,
      providerKeyCount: 0,
      updatedAt: stamp,
    });
    seededBatchCount += 1;
  }
  return { seededBatchCount, totalBatchCount: batches.length };
}

async function loadWebUiLeafReuseDecisions(input: {
  readonly locale: string;
  readonly flat: Readonly<Record<string, string>>;
  readonly deps: WebUiActivationPreparationDeps;
}): Promise<ReturnType<typeof classifyWebUiCatalogLeaves>> {
  const deps = input.deps;
  const published = await getPublishedWebUiMessagePackByLocale(input.locale);
  const packaged = deps.loadPackagedWebUiCatalog
    ? deps.loadPackagedWebUiCatalog(input.locale)
    : loadPackagedWebUiCatalog(input.locale);
  const bundled = deps.loadBundledWebUiCatalog
    ? deps.loadBundledWebUiCatalog(input.locale)
    : (loadBundledWebUiMessagePackFromFs(input.locale) as WebUiMessageTree | null);
  return classifyWebUiCatalogLeaves({
    englishFlat: input.flat,
    mongo: published?.messages ?? null,
    mongoSourceFingerprintsByPath: published?.sourceFingerprintsByPath ?? null,
    packaged,
    bundled,
  });
}

/**
 * Mark batches whose every leaf is already valid. Provider work is not started.
 * Does not overwrite an existing batch row, so an in-progress checkpoint is unchanged.
 */
async function seedPartiallyReusableWebUiBatches(input: {
  readonly checkpointId: string;
  readonly flat: Readonly<Record<string, string>>;
  readonly locale: string;
  readonly deps: WebUiActivationPreparationDeps;
}): Promise<{ readonly seededBatchCount: number; readonly totalBatchCount: number }> {
  const deps = input.deps;
  const decisions = await loadWebUiLeafReuseDecisions({
    locale: input.locale,
    flat: input.flat,
    deps,
  });
  const batches = planWebUiDraftBatches(input.flat);
  const stamp = nowIso(deps);
  let seededBatchCount = 0;
  for (const batch of batches) {
    const existing = await getWebUiActivationBatch({
      checkpointId: input.checkpointId,
      batchId: batch.id,
      phase: "primary",
    });
    if (existing) {
      continue;
    }
    const values: Record<string, string> = {};
    const sources = new Set<WebUiLeafReuseSource>();
    let reusable = true;
    for (const key of batch.keys) {
      const decision = decisions.get(key);
      if (decision?.classification !== "REUSE_CURRENT" || decision.value == null) {
        reusable = false;
        break;
      }
      values[key] = decision.value;
      if (decision.source) {
        sources.add(decision.source);
      }
    }
    if (!reusable) {
      continue;
    }
    await upsertWebUiActivationBatch({
      checkpointId: input.checkpointId,
      batchId: batch.id,
      phase: "primary",
      namespace: batch.namespace,
      keys: batch.keys,
      values,
      status: "ok",
      attempts: 0,
      reason: "reused existing valid",
      preparationProvenance: "REUSED_EXISTING_VALID",
      reuseSource: sources.size === 1 ? [...sources][0] ?? null : null,
      reusedKeyCount: batch.keys.length,
      providerKeyCount: 0,
      updatedAt: stamp,
    });
    seededBatchCount += 1;
  }
  return { seededBatchCount, totalBatchCount: batches.length };
}

/**
 * Rebase a checkpoint onto the current public English corpus fingerprint.
 * Preserves the checkpoint id; seeds reusable published values; resumes primary.
 */
export async function rebaseWebUiCheckpointForCatalogExpansion(input: {
  readonly checkpoint: WebUiActivationCheckpointRecord;
  readonly sourceHash: string;
  readonly flat: Readonly<Record<string, string>>;
  readonly requiredPaths: readonly string[];
  readonly deps?: WebUiActivationPreparationDeps;
}): Promise<WebUiActivationCheckpointRecord> {
  const deps = input.deps ?? {};
  const batches = planWebUiDraftBatches(input.flat);
  const seeded = await seedWebUiActivationBatchesFromPublishedPack({
    checkpointId: input.checkpoint.checkpointId,
    locale: input.checkpoint.locale,
    flat: input.flat,
    deps,
  });
  const rebased: WebUiActivationCheckpointRecord = {
    ...input.checkpoint,
    sourceHash: input.sourceHash,
    phase: "primary",
    // Catalog rebase adopts current per-leaf reuse. The marker does not
    // classify leaves; the seed above already applied the fingerprint contract.
    preparationContract: WEB_UI_PARTIAL_REUSE_CONTRACT,
    leafCount: input.requiredPaths.length,
    batchCount: batches.length,
    completedBatchCount: seeded.seededBatchCount,
    failedBatchCount: 0,
    qualityBatchCount: 0,
    qualityCompletedBatchCount: 0,
    suspiciousPathCount: 0,
    nextAttemptAt: null,
    transientFailureCount: 0,
    lastTransientFailure: null,
    detail:
      seeded.seededBatchCount > 0
        ? `Preparing public interface… ${seeded.seededBatchCount} / ${batches.length} batches`
        : "Preparing public interface…",
    updatedAt: nowIso(deps),
  };
  await upsertWebUiActivationCheckpoint(rebased);
  return rebased;
}

function countCompletedLeaves(
  batches: readonly { status: string; keys: readonly string[] }[],
): number {
  let count = 0;
  for (const batch of batches) {
    if (batch.status === "ok") {
      count += batch.keys.length;
    }
  }
  return count;
}

export function webUiProgressFromCheckpoint(input: {
  readonly readinessDataReady: boolean;
  readonly missingKeyCount: number;
  readonly emptyKeyCount: number;
  readonly requiredKeyCount: number;
  readonly effectiveSource: LanguageActivationWebUiDomainProgress["effectiveSource"];
  readonly checkpoint: WebUiActivationCheckpointRecord | null;
  readonly completedLeaves?: number;
}): LanguageActivationWebUiDomainProgress {
  const cp = input.checkpoint;
  if (!cp) {
    return {
      status: input.readinessDataReady ? "ready" : "waiting_for_data",
      dataReady: input.readinessDataReady,
      missingKeyCount: input.missingKeyCount,
      emptyKeyCount: input.emptyKeyCount,
      requiredKeyCount: input.requiredKeyCount,
      effectiveSource: input.effectiveSource,
      detail: input.readinessDataReady
        ? "Public interface ready"
        : `waiting_for_data missing=${input.missingKeyCount}`,
      preparationPhase: null,
      checkpointId: null,
      sourceHash: null,
      totalBatches: 0,
      completedBatches: 0,
      totalLeaves: input.requiredKeyCount,
      completedLeaves: 0,
      providerFailure: false,
    };
  }

  if (cp.phase === "failed") {
    return {
      status: "failed",
      dataReady: false,
      missingKeyCount: input.missingKeyCount,
      emptyKeyCount: input.emptyKeyCount,
      requiredKeyCount: input.requiredKeyCount,
      effectiveSource: input.effectiveSource,
      detail:
        cp.detail ??
        sanitizeWebUiActivationFailureDetail("Public interface translation failed — retry activation"),
      preparationPhase: "failed",
      checkpointId: cp.checkpointId,
      sourceHash: cp.sourceHash,
      totalBatches: cp.batchCount,
      completedBatches: cp.completedBatchCount,
      totalLeaves: cp.leafCount,
      completedLeaves: input.completedLeaves ?? 0,
      providerFailure: true,
      nextAttemptAt: null,
      transientFailureCount: cp.transientFailureCount ?? 0,
      lastTransientFailure: cp.lastTransientFailure ?? null,
    };
  }

  if (cp.phase === "ready") {
    if (!input.readinessDataReady) {
      return {
        status: "pending",
        dataReady: false,
        missingKeyCount: input.missingKeyCount,
        emptyKeyCount: input.emptyKeyCount,
        requiredKeyCount: input.requiredKeyCount,
        effectiveSource: input.effectiveSource,
        detail:
          input.missingKeyCount > 0
            ? `waiting_for_data missing=${input.missingKeyCount}`
            : "Preparing public interface…",
        preparationPhase: "ready",
        checkpointId: cp.checkpointId,
        sourceHash: cp.sourceHash,
        totalBatches: cp.batchCount,
        completedBatches: cp.completedBatchCount,
        totalLeaves: cp.leafCount,
        completedLeaves: input.completedLeaves ?? cp.completedBatchCount,
        providerFailure: false,
        nextAttemptAt: null,
        transientFailureCount: cp.transientFailureCount ?? 0,
        lastTransientFailure: cp.lastTransientFailure ?? null,
      };
    }
    return {
      status: "ready",
      dataReady: true,
      missingKeyCount: 0,
      emptyKeyCount: 0,
      requiredKeyCount: input.requiredKeyCount,
      effectiveSource: input.effectiveSource ?? "remote",
      detail: "Public interface ready",
      preparationPhase: "ready",
      checkpointId: cp.checkpointId,
      sourceHash: cp.sourceHash,
      totalBatches: cp.batchCount,
      completedBatches: cp.batchCount,
      totalLeaves: cp.leafCount,
      completedLeaves: cp.leafCount,
      providerFailure: false,
      nextAttemptAt: null,
      transientFailureCount: 0,
      lastTransientFailure: null,
    };
  }

  if (cp.phase === "provider_cooldown") {
    return {
      status: "in_progress",
      dataReady: false,
      missingKeyCount: input.missingKeyCount,
      emptyKeyCount: input.emptyKeyCount,
      requiredKeyCount: input.requiredKeyCount,
      effectiveSource: input.effectiveSource,
      detail: cp.detail ?? "Waiting for translation provider…",
      preparationPhase: "provider_cooldown",
      checkpointId: cp.checkpointId,
      sourceHash: cp.sourceHash,
      totalBatches: cp.batchCount,
      completedBatches: cp.completedBatchCount,
      totalLeaves: cp.leafCount,
      completedLeaves: input.completedLeaves ?? 0,
      providerFailure: false,
      nextAttemptAt: cp.nextAttemptAt ?? null,
      transientFailureCount: cp.transientFailureCount ?? 0,
      lastTransientFailure: cp.lastTransientFailure ?? null,
    };
  }

  if (cp.phase === "structure_blocked") {
    return {
      status: "in_progress",
      dataReady: false,
      missingKeyCount: input.missingKeyCount,
      emptyKeyCount: input.emptyKeyCount,
      requiredKeyCount: input.requiredKeyCount,
      effectiveSource: input.effectiveSource,
      detail: cp.detail ?? WEB_UI_STRUCTURE_BLOCKED_DETAIL,
      preparationPhase: "structure_blocked",
      checkpointId: cp.checkpointId,
      sourceHash: cp.sourceHash,
      totalBatches: cp.batchCount,
      completedBatches: cp.completedBatchCount,
      totalLeaves: cp.leafCount,
      completedLeaves: input.completedLeaves ?? 0,
      providerFailure: false,
      nextAttemptAt: cp.nextAttemptAt ?? null,
      transientFailureCount: cp.transientFailureCount ?? 0,
      lastTransientFailure: null,
    };
  }

  if (cp.phase === "structure_retry") {
    return {
      status: "in_progress",
      dataReady: false,
      missingKeyCount: input.missingKeyCount,
      emptyKeyCount: input.emptyKeyCount,
      requiredKeyCount: input.requiredKeyCount,
      effectiveSource: input.effectiveSource,
      detail: cp.detail ?? WEB_UI_STRUCTURE_RETRY_DETAIL,
      preparationPhase: "structure_retry",
      checkpointId: cp.checkpointId,
      sourceHash: cp.sourceHash,
      totalBatches: cp.batchCount,
      completedBatches: cp.completedBatchCount,
      totalLeaves: cp.leafCount,
      completedLeaves: input.completedLeaves ?? 0,
      providerFailure: false,
      nextAttemptAt: cp.nextAttemptAt ?? null,
      transientFailureCount: cp.transientFailureCount ?? 0,
      lastTransientFailure: null,
    };
  }

  let detail = "Preparing public interface…";
  if (cp.phase === "primary") {
    detail = `Preparing public interface… ${cp.completedBatchCount} / ${cp.batchCount} batches`;
  } else if (cp.phase === "quality") {
    detail = `Checking translation quality… ${cp.qualityCompletedBatchCount} / ${Math.max(cp.qualityBatchCount, 1)}`;
  } else if (cp.phase === "validating") {
    detail = "Validating public interface…";
  } else if (cp.phase === "publishing") {
    detail = "Publishing public interface…";
  }

  return {
    status: "in_progress",
    dataReady: false,
    missingKeyCount: input.missingKeyCount,
    emptyKeyCount: input.emptyKeyCount,
    requiredKeyCount: input.requiredKeyCount,
    effectiveSource: input.effectiveSource,
    detail,
    preparationPhase: cp.phase,
    checkpointId: cp.checkpointId,
    sourceHash: cp.sourceHash,
    totalBatches: cp.batchCount,
    completedBatches: cp.completedBatchCount,
    totalLeaves: cp.leafCount,
    completedLeaves: input.completedLeaves ?? 0,
    providerFailure: false,
    nextAttemptAt: cp.nextAttemptAt ?? null,
    transientFailureCount: cp.transientFailureCount ?? 0,
    lastTransientFailure: null,
  };
}

async function resolveTranslator(
  deps: WebUiActivationPreparationDeps,
): Promise<(request: TranslationProviderRequest) => Promise<TranslationProviderResult>> {
  if (deps.translator) {
    return deps.translator;
  }
  const envProvider = deps.env?.TRANSLATION_PROVIDER ?? process.env.TRANSLATION_PROVIDER;
  const envDiagnostic = deps.env?.HU_READ_ONLY_DIAGNOSTIC ?? process.env.HU_READ_ONLY_DIAGNOSTIC;
  if (envDiagnostic === "1") {
    throw new WebUiDraftBuilderError(
      "REFUSED: read-only diagnostic cannot call the translation provider.",
    );
  }
  if (envProvider?.trim().toLowerCase() !== "gemini") {
    throw new WebUiDraftBuilderError("REFUSED: WEB_UI activation requires TRANSLATION_PROVIDER=gemini.");
  }
  const { assertGeminiTranslationConfigured, resolveTranslationConfig } = await import(
    "../language/translation.config.js"
  );
  const { GeminiTranslationProvider } = await import(
    "../language/providers/gemini-translation-provider.js"
  );
  const config = resolveTranslationConfig();
  if (config.provider !== "gemini") {
    throw new WebUiDraftBuilderError("REFUSED: WEB_UI activation requires TRANSLATION_PROVIDER=gemini.");
  }
  assertGeminiTranslationConfigured(config);
  const provider = new GeminiTranslationProvider({
    ...config,
    timeoutMs: resolveOfflineWebUiProviderTimeoutMs(config.timeoutMs),
  });
  const { runLocalizationProviderRequest } = await import(
    "../language/localization-provider-governor.js"
  );
  return (request) => runLocalizationProviderRequest(() => provider.translate(request));
}

/**
 * True when canonical published ordinary WEB_UI (public ∪ participant) is complete.
 * Packaged/bundled FS catalogs are not authoritative for Activate skip — adoption
 * must publish into Mongo first (Step 15D.12.4).
 */
export async function isPublicWebUiAlreadyReady(locale: string): Promise<boolean> {
  const ordinary = assessPublishedOrdinaryWebUiCatalogReadiness(
    await getWebUiMessagePackByLocale(locale),
  );
  return ordinary.dataReady === true;
}

/**
 * Authoritative Activate Localization readiness: published Mongo pack only.
 */
function assessPublishedOrdinaryWebUiCatalogReadiness(pack: WebUiMessagePackRecord | null): {
  readonly dataReady: boolean;
  readonly missingKeyCount: number;
  readonly emptyKeyCount: number;
  readonly requiredKeyCount: number;
} {
  if (pack?.status !== "published") {
    return {
      dataReady: false,
      missingKeyCount: 1,
      emptyKeyCount: 0,
      requiredKeyCount: 0,
    };
  }
  const publicReadiness = assessWebUiMessageTreeReadiness({
    messages: pack.messages,
    scope: "public",
  });
  const participantReadiness = assessWebUiMessageTreeReadiness({
    messages: pack.messages,
    scope: "participant",
  });
  return {
    dataReady:
      publicReadiness.dataReady === true && participantReadiness.dataReady === true,
    missingKeyCount:
      publicReadiness.missingKeyCount + participantReadiness.missingKeyCount,
    emptyKeyCount: publicReadiness.emptyKeyCount + participantReadiness.emptyKeyCount,
    requiredKeyCount:
      publicReadiness.requiredKeyCount + participantReadiness.requiredKeyCount,
  };
}

/**
 * True when a failed WEB_UI checkpoint can reopen on the same job without
 * mixing catalogs. Catalog identity uses the durable sourceHash contract.
 */
export function isFailedWebUiCheckpointResumable(input: {
  readonly checkpoint: WebUiActivationCheckpointRecord;
  readonly currentSourceHash: string;
}): boolean {
  const checkpoint = input.checkpoint;
  if (checkpoint.phase !== "failed") {
    return false;
  }
  if (checkpoint.sourceHash !== input.currentSourceHash) {
    return false;
  }
  if (/source catalog changed/i.test(checkpoint.detail ?? "")) {
    return false;
  }
  return true;
}

function reopenPhaseForFailedCheckpoint(
  checkpoint: WebUiActivationCheckpointRecord,
): "primary" | "quality" | "validating" | "publishing" {
  if (checkpoint.completedBatchCount < checkpoint.batchCount) {
    return "primary";
  }
  if (checkpoint.qualityCompletedBatchCount < checkpoint.qualityBatchCount) {
    return "quality";
  }
  if (checkpoint.suspiciousPathCount > 0 && checkpoint.qualityBatchCount === 0) {
    return "quality";
  }
  return "validating";
}

async function enterWebUiProviderCooldown(input: {
  readonly checkpoint: WebUiActivationCheckpointRecord;
  readonly batch: WebUiDraftBatchPlan;
  readonly batchPhase: "primary" | "quality";
  readonly providerCalls: number;
  readonly kind: WebUiActivationTransientFailure;
  readonly deps: WebUiActivationPreparationDeps;
}): Promise<WebUiActivationTickResult> {
  const deps = input.deps;
  const stamp = nowIso(deps);
  const streak = (input.checkpoint.transientFailureCount ?? 0) + 1;
  const nextAttemptAt = computeWebUiCooldownNextAttemptAt({
    nowIso: stamp,
    transientFailureCount: streak,
  });
  await upsertWebUiActivationBatch({
    checkpointId: input.checkpoint.checkpointId,
    batchId: input.batch.id,
    phase: input.batchPhase,
    namespace: input.batch.namespace,
    keys: input.batch.keys,
    values: {},
    status: "pending",
    attempts: input.providerCalls,
    reason: input.kind,
    updatedAt: stamp,
  });
  const checkpoint: WebUiActivationCheckpointRecord = {
    ...input.checkpoint,
    phase: "provider_cooldown",
    nextAttemptAt,
    transientFailureCount: streak,
    lastTransientFailure: input.kind,
    detail: webUiProviderCooldownDetail(input.kind),
    updatedAt: stamp,
  };
  await upsertWebUiActivationCheckpoint(checkpoint);
  return {
    done: false,
    needsAnotherTick: true,
    published: false,
    providerCalls: input.providerCalls,
    checkpoint,
    webUi: webUiProgressFromCheckpoint({
      readinessDataReady: false,
      missingKeyCount: checkpoint.leafCount,
      emptyKeyCount: 0,
      requiredKeyCount: checkpoint.leafCount,
      effectiveSource: "none",
      checkpoint,
      completedLeaves: Math.min(checkpoint.leafCount, checkpoint.completedBatchCount * 6),
    }),
  };
}

/**
 * After the in-tick attempts, wait and retry the same batch later.
 * Does not arm Gate E and does not store provider text.
 */
function nextProviderShapeFailureCount(input: {
  readonly checkpoint: WebUiActivationCheckpointRecord;
  readonly structureFailuresThisTick: number;
}): { readonly structureRetryCount: number; readonly providerShapeFailureCount: number } {
  return {
    structureRetryCount: (input.checkpoint.structureRetryCount ?? 0) + 1,
    providerShapeFailureCount:
      webUiProviderShapeFailureCountForBound(input.checkpoint) + input.structureFailuresThisTick,
  };
}

async function enterWebUiStructureBlocked(input: {
  readonly checkpoint: WebUiActivationCheckpointRecord;
  readonly batch: WebUiDraftBatchPlan;
  readonly batchPhase: "primary" | "quality";
  readonly providerCalls: number;
  readonly structureRetryCount: number;
  readonly providerShapeFailureCount: number;
  readonly structureFailure: WebUiStructureFailureDiagnostic;
  readonly deps: WebUiActivationPreparationDeps;
}): Promise<WebUiActivationTickResult> {
  const deps = input.deps;
  const stamp = nowIso(deps);
  await upsertWebUiActivationBatch({
    checkpointId: input.checkpoint.checkpointId,
    batchId: input.batch.id,
    phase: input.batchPhase,
    namespace: input.batch.namespace,
    keys: input.batch.keys,
    values: {},
    status: "pending",
    attempts: input.providerCalls,
    reason: WEB_UI_STRUCTURE_BLOCKED_REASON,
    structureFailure: input.structureFailure,
    updatedAt: stamp,
  });
  const exhaustedCycles = webUiStructureRecoveryCycleCount(input.checkpoint) + 1;
  const terminal = exhaustedCycles >= WEB_UI_STRUCTURE_RECOVERY_OUTER_MAX_CYCLES;
  const nextAttemptAt = terminal
    ? null
    : new Date(Date.parse(stamp) + WEB_UI_STRUCTURE_RECOVERY_BACKOFF_MS).toISOString();
  const checkpoint: WebUiActivationCheckpointRecord = {
    ...input.checkpoint,
    phase: "structure_blocked",
    nextAttemptAt,
    structureRetryCount: input.structureRetryCount,
    providerShapeVersion: WEB_UI_PROVIDER_SHAPE_VERSION,
    providerShapeFailureCount: input.providerShapeFailureCount,
    structureFailure: input.structureFailure,
    structureRecoveryCycleCount: exhaustedCycles,
    structureRecoveryBlockedBatchId: input.batch.id,
    detail: WEB_UI_STRUCTURE_BLOCKED_DETAIL,
    updatedAt: stamp,
  };
  await upsertWebUiActivationCheckpoint(checkpoint);
  return {
    done: false,
    needsAnotherTick: false,
    published: false,
    providerCalls: input.providerCalls,
    deferredUntil: nextAttemptAt,
    checkpoint,
    webUi: webUiProgressFromCheckpoint({
      readinessDataReady: false,
      missingKeyCount: checkpoint.leafCount,
      emptyKeyCount: 0,
      requiredKeyCount: checkpoint.leafCount,
      effectiveSource: "none",
      checkpoint,
      completedLeaves: Math.min(checkpoint.leafCount, checkpoint.completedBatchCount * 6),
    }),
  };
}

async function enterWebUiStructureRetry(input: {
  readonly checkpoint: WebUiActivationCheckpointRecord;
  readonly batch: WebUiDraftBatchPlan;
  readonly batchPhase: "primary" | "quality";
  readonly providerCalls: number;
  readonly structureFailuresThisTick: number;
  readonly structureFailure: WebUiStructureFailureDiagnostic;
  readonly deps: WebUiActivationPreparationDeps;
}): Promise<WebUiActivationTickResult> {
  const deps = input.deps;
  const stamp = nowIso(deps);
  const counts = nextProviderShapeFailureCount({
    checkpoint: input.checkpoint,
    structureFailuresThisTick: input.structureFailuresThisTick,
  });
  if (counts.providerShapeFailureCount >= WEB_UI_PROVIDER_SHAPE_STRUCTURE_FAILURE_BOUND) {
    return enterWebUiStructureBlocked({
      checkpoint: input.checkpoint,
      batch: input.batch,
      batchPhase: input.batchPhase,
      providerCalls: input.providerCalls,
      structureRetryCount: counts.structureRetryCount,
      providerShapeFailureCount: counts.providerShapeFailureCount,
      structureFailure: input.structureFailure,
      deps,
    });
  }
  const nextAttemptAt = computeActivationCooldownNextAttemptAt({
    nowIso: stamp,
    transientFailureCount: counts.structureRetryCount,
  });
  await upsertWebUiActivationBatch({
    checkpointId: input.checkpoint.checkpointId,
    batchId: input.batch.id,
    phase: input.batchPhase,
    namespace: input.batch.namespace,
    keys: input.batch.keys,
    values: {},
    status: "pending",
    attempts: input.providerCalls,
    reason: WEB_UI_STRUCTURE_RETRY_REASON,
    structureFailure: input.structureFailure,
    updatedAt: stamp,
  });
  const checkpoint: WebUiActivationCheckpointRecord = {
    ...input.checkpoint,
    phase: "structure_retry",
    nextAttemptAt,
    structureRetryCount: counts.structureRetryCount,
    providerShapeVersion: WEB_UI_PROVIDER_SHAPE_VERSION,
    providerShapeFailureCount: counts.providerShapeFailureCount,
    structureFailure: input.structureFailure,
    detail: WEB_UI_STRUCTURE_RETRY_DETAIL,
    updatedAt: stamp,
  };
  await upsertWebUiActivationCheckpoint(checkpoint);
  return {
    done: false,
    needsAnotherTick: false,
    published: false,
    providerCalls: input.providerCalls,
    deferredUntil: nextAttemptAt,
    checkpoint,
    webUi: webUiProgressFromCheckpoint({
      readinessDataReady: false,
      missingKeyCount: checkpoint.leafCount,
      emptyKeyCount: 0,
      requiredKeyCount: checkpoint.leafCount,
      effectiveSource: "none",
      checkpoint,
      completedLeaves: Math.min(checkpoint.leafCount, checkpoint.completedBatchCount * 6),
    }),
  };
}

async function failWebUiBatchTerminal(input: {
  readonly checkpoint: WebUiActivationCheckpointRecord;
  readonly batch: WebUiDraftBatchPlan;
  readonly batchPhase: "primary" | "quality";
  readonly providerCalls: number;
  readonly reason: string;
  readonly operatorDetail: string;
  readonly deps: WebUiActivationPreparationDeps;
}): Promise<WebUiActivationTickResult> {
  const deps = input.deps;
  const stamp = nowIso(deps);
  await upsertWebUiActivationBatch({
    checkpointId: input.checkpoint.checkpointId,
    batchId: input.batch.id,
    phase: input.batchPhase,
    namespace: input.batch.namespace,
    keys: input.batch.keys,
    values: {},
    status: "failed",
    attempts: input.providerCalls,
    reason: input.reason,
    updatedAt: stamp,
  });
  const checkpoint: WebUiActivationCheckpointRecord = {
    ...input.checkpoint,
    phase: "failed",
    failedBatchCount: input.checkpoint.failedBatchCount + 1,
    detail: input.operatorDetail,
    nextAttemptAt: null,
    updatedAt: stamp,
  };
  await upsertWebUiActivationCheckpoint(checkpoint);
  return {
    done: true,
    needsAnotherTick: false,
    published: false,
    providerCalls: input.providerCalls,
    checkpoint,
    webUi: webUiProgressFromCheckpoint({
      readinessDataReady: false,
      missingKeyCount: checkpoint.leafCount,
      emptyKeyCount: 0,
      requiredKeyCount: checkpoint.leafCount,
      effectiveSource: "none",
      checkpoint,
    }),
  };
}

async function resumeWebUiCheckpointAfterCooldown(input: {
  readonly checkpoint: WebUiActivationCheckpointRecord;
  readonly deps: WebUiActivationPreparationDeps;
}): Promise<WebUiActivationCheckpointRecord> {
  const deps = input.deps;
  const nowMs = Date.parse(nowIso(deps));
  const dueAt = input.checkpoint.nextAttemptAt
    ? Date.parse(input.checkpoint.nextAttemptAt)
    : 0;
  if (Number.isFinite(dueAt) && dueAt > nowMs) {
    return input.checkpoint;
  }
  const phase = reopenPhaseForFailedCheckpoint(input.checkpoint);
  let detail = "Preparing public interface…";
  if (phase === "primary") {
    detail = `Preparing public interface… ${input.checkpoint.completedBatchCount} / ${input.checkpoint.batchCount} batches`;
  } else if (phase === "quality") {
    detail = `Checking translation quality… ${input.checkpoint.qualityCompletedBatchCount} / ${Math.max(input.checkpoint.qualityBatchCount, 1)}`;
  } else if (phase === "validating") {
    detail = "Validating public interface…";
  } else if (phase === "publishing") {
    detail = "Publishing public interface…";
  }
  const resumed: WebUiActivationCheckpointRecord = {
    ...input.checkpoint,
    phase,
    nextAttemptAt: null,
    detail,
    updatedAt: nowIso(deps),
  };
  await upsertWebUiActivationCheckpoint(resumed);
  return resumed;
}

/**
 * Reopen a compatible failed checkpoint so the next tick selects the first
 * non-ok planned batch. Preserves ok rows and the same checkpoint id.
 */
export async function reopenFailedWebUiActivationCheckpoint(input: {
  readonly checkpoint: WebUiActivationCheckpointRecord;
  readonly sourceHash: string;
  readonly deps?: WebUiActivationPreparationDeps;
}): Promise<WebUiActivationCheckpointRecord> {
  const deps = input.deps ?? {};
  if (
    !isFailedWebUiCheckpointResumable({
      checkpoint: input.checkpoint,
      currentSourceHash: input.sourceHash,
    })
  ) {
    throw new WebUiDraftBuilderError(
      "WEB_UI checkpoint is not resumable with the current public catalog.",
    );
  }
  const phase = reopenPhaseForFailedCheckpoint(input.checkpoint);
  let detail = "Preparing public interface…";
  if (phase === "primary") {
    detail = `Preparing public interface… ${input.checkpoint.completedBatchCount} / ${input.checkpoint.batchCount} batches`;
  } else if (phase === "quality") {
    detail = `Checking translation quality… ${input.checkpoint.qualityCompletedBatchCount} / ${Math.max(input.checkpoint.qualityBatchCount, 1)}`;
  } else if (phase === "validating") {
    detail = "Validating public interface…";
  } else if (phase === "publishing") {
    detail = "Publishing public interface…";
  }
  const reopened: WebUiActivationCheckpointRecord = {
    ...input.checkpoint,
    phase,
    detail,
    nextAttemptAt: null,
    transientFailureCount: 0,
    lastTransientFailure: null,
    updatedAt: nowIso(deps),
  };
  await upsertWebUiActivationCheckpoint(reopened);
  return reopened;
}

function batchKeysMatch(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) {
    return false;
  }
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) {
      return false;
    }
  }
  return true;
}

/**
 * Reopen one failed WEB_UI checkpoint when the open batch failed because the
 * provider returned the wrong payload shape. Same generation and same rows.
 * Source, plan, configuration, and checkpoint defects stay closed.
 */
export async function tryReopenRecoverableFailedWebUiCheckpoint(input: {
  readonly jobId: string;
  readonly deps?: WebUiActivationPreparationDeps;
}): Promise<{
  readonly checkpoint: WebUiActivationCheckpointRecord;
  readonly webUi: LanguageActivationWebUiDomainProgress;
} | null> {
  const deps = input.deps ?? {};
  const checkpoint = await getWebUiActivationCheckpointByJobId(input.jobId);
  if (!checkpoint || checkpoint.phase !== "failed") {
    return null;
  }
  const { flat, requiredPaths } = loadPublicWebUiEnglishCorpus(deps.includePaths);
  const sourceHash = hashWebUiEnglishFlatMap(flat);
  if (
    !isFailedWebUiCheckpointResumable({
      checkpoint,
      currentSourceHash: sourceHash,
    })
  ) {
    return null;
  }
  const plan = planWebUiDraftBatches(flat);
  if (
    plan.length !== checkpoint.batchCount ||
    requiredPaths.length !== checkpoint.leafCount ||
    checkpoint.completedBatchCount < 0 ||
    checkpoint.completedBatchCount >= plan.length
  ) {
    return null;
  }
  const stored = await listWebUiActivationBatches(checkpoint.checkpointId, "primary");
  const byId = new Map(stored.map((row) => [row.batchId, row]));
  for (let index = 0; index < checkpoint.completedBatchCount; index += 1) {
    const planned = plan[index];
    if (!planned) {
      return null;
    }
    const row = byId.get(planned.id);
    if (
      !row ||
      row.status !== "ok" ||
      row.namespace !== planned.namespace ||
      !batchKeysMatch(row.keys, planned.keys)
    ) {
      return null;
    }
  }
  const open = plan[checkpoint.completedBatchCount];
  const failed = open ? byId.get(open.id) : undefined;
  if (
    !open ||
    !failed ||
    failed.status !== "failed" ||
    failed.namespace !== open.namespace ||
    !batchKeysMatch(failed.keys, open.keys) ||
    !isRecoverableWebUiProviderPayloadShapeMessage(failed.reason ?? "")
  ) {
    return null;
  }
  const reopened = await reopenFailedWebUiActivationCheckpoint({
    checkpoint,
    sourceHash,
    deps,
  });
  return {
    checkpoint: reopened,
    webUi: webUiProgressFromCheckpoint({
      readinessDataReady: false,
      missingKeyCount: Math.max(0, reopened.leafCount - reopened.completedBatchCount * 6),
      emptyKeyCount: 0,
      requiredKeyCount: reopened.leafCount,
      effectiveSource: "none",
      checkpoint: reopened,
      completedLeaves: Math.min(reopened.leafCount, reopened.completedBatchCount * 6),
    }),
  };
}

/**
 * Decide whether a failed LanguageActivationJob can resume the same WEB_UI
 * checkpoint on explicit Activate. Does not mutate when restart is required.
 */
export async function evaluateFailedWebUiActivationResume(input: {
  readonly job: LanguageActivationJobRecord;
  readonly deps?: WebUiActivationPreparationDeps;
}): Promise<
  | {
      readonly kind: "resume";
      readonly checkpoint: WebUiActivationCheckpointRecord;
      readonly webUi: LanguageActivationWebUiDomainProgress;
    }
  | {
      readonly kind: "restart_required";
      readonly checkpoint: WebUiActivationCheckpointRecord;
      readonly webUi: LanguageActivationWebUiDomainProgress;
      readonly detail: string;
    }
  | { readonly kind: "not_applicable" }
> {
  const deps = input.deps ?? {};
  const checkpoint = await getWebUiActivationCheckpointByJobId(input.job.jobId);
  if (!checkpoint || checkpoint.phase !== "failed") {
    return { kind: "not_applicable" };
  }
  const { flat, requiredPaths } = loadPublicWebUiEnglishCorpus(deps.includePaths);
  const sourceHash = hashWebUiEnglishFlatMap(flat);
  if (checkpoint.sourceHash !== sourceHash) {
    // Public corpus fingerprint changed (e.g. required-scope expansion).
    // Rebase the same checkpoint and reuse published values for covered batches.
    const rebased = await rebaseWebUiCheckpointForCatalogExpansion({
      checkpoint,
      sourceHash,
      flat,
      requiredPaths,
      deps,
    });
    return {
      kind: "resume",
      checkpoint: rebased,
      webUi: webUiProgressFromCheckpoint({
        readinessDataReady: false,
        missingKeyCount: Math.max(0, requiredPaths.length - rebased.completedBatchCount * 6),
        emptyKeyCount: 0,
        requiredKeyCount: requiredPaths.length,
        effectiveSource: "none",
        checkpoint: rebased,
        completedLeaves: Math.min(rebased.leafCount, rebased.completedBatchCount * 6),
      }),
    };
  }
  if (
    !isFailedWebUiCheckpointResumable({
      checkpoint,
      currentSourceHash: sourceHash,
    })
  ) {
    const detail =
      "Public interface source catalog changed. Retry activation to start a new preparation.";
    const failed: WebUiActivationCheckpointRecord = {
      ...checkpoint,
      phase: "failed",
      detail,
      updatedAt: nowIso(deps),
    };
    await upsertWebUiActivationCheckpoint(failed);
    return {
      kind: "restart_required",
      checkpoint: failed,
      detail,
      webUi: webUiProgressFromCheckpoint({
        readinessDataReady: false,
        missingKeyCount: failed.leafCount,
        emptyKeyCount: 0,
        requiredKeyCount: failed.leafCount,
        effectiveSource: "none",
        checkpoint: failed,
      }),
    };
  }
  const reopened = await reopenFailedWebUiActivationCheckpoint({
    checkpoint,
    sourceHash,
    deps,
  });
  return {
    kind: "resume",
    checkpoint: reopened,
    webUi: webUiProgressFromCheckpoint({
      readinessDataReady: false,
      missingKeyCount: Math.max(0, reopened.leafCount - reopened.completedBatchCount * 6),
      emptyKeyCount: 0,
      requiredKeyCount: reopened.leafCount,
      effectiveSource: "none",
      checkpoint: reopened,
      completedLeaves: Math.min(reopened.leafCount, reopened.completedBatchCount * 6),
    }),
  };
}

export async function ensureWebUiActivationCheckpoint(input: {
  readonly job: LanguageActivationJobRecord;
  readonly deps?: WebUiActivationPreparationDeps;
  /** Reuse the current tick's snapshot; null means that no pack was observed. */
  readonly observedPack?: WebUiMessagePackRecord | null;
}): Promise<{
  readonly checkpoint: WebUiActivationCheckpointRecord | null;
  readonly skipped: boolean;
  readonly webUi: LanguageActivationWebUiDomainProgress;
  /** True when a packaged catalog was published on this call (zero provider). */
  readonly adoptedFromPackaged?: boolean;
}> {
  const locale = input.job.locale;
  const deps = input.deps ?? {};
  const observedPack =
    input.observedPack === undefined
      ? await getWebUiMessagePackByLocale(locale)
      : input.observedPack;
  const readiness = assessPublishedOrdinaryWebUiCatalogReadiness(observedPack);

  if (readiness.dataReady) {
    return {
      checkpoint: null,
      skipped: true,
      adoptedFromPackaged: false,
      webUi: webUiProgressFromCheckpoint({
        readinessDataReady: true,
        missingKeyCount: readiness.missingKeyCount,
        emptyKeyCount: readiness.emptyKeyCount,
        requiredKeyCount: readiness.requiredKeyCount,
        effectiveSource: "remote",
        checkpoint: null,
      }),
    };
  }

  // Step 15D.12.4 — adopt packaged catalog into canonical published authority
  // before opening the provider-generation checkpoint path.
  const adopted = await tryAdoptPackagedWebUiCatalog({
    locale,
    generation: input.job.generation,
    observedPack,
    deps: {
      loadPackagedWebUiCatalog: deps.loadPackagedWebUiCatalog,
      includePaths: deps.includePaths,
    },
  });
  if (adopted.outcome === "adopted" || adopted.outcome === "conflict") {
    const after = assessPublishedOrdinaryWebUiCatalogReadiness(
      await getWebUiMessagePackByLocale(locale),
    );
    // Production: require authoritative published READY. Test includePaths subsets
    // already passed assertComplete + tree readiness inside adopt.
    if (after.dataReady || (adopted.outcome === "adopted" && deps.includePaths != null)) {
      const { requiredPaths } = loadPublicWebUiEnglishCorpus(deps.includePaths);
      return {
        checkpoint: null,
        skipped: true,
        adoptedFromPackaged: adopted.outcome === "adopted",
        webUi: webUiProgressFromCheckpoint({
          readinessDataReady: true,
          missingKeyCount: after.dataReady ? after.missingKeyCount : 0,
          emptyKeyCount: after.dataReady ? after.emptyKeyCount : 0,
          requiredKeyCount: after.dataReady
            ? after.requiredKeyCount
            : requiredPaths.length,
          effectiveSource: "remote",
          checkpoint: null,
        }),
      };
    }
    if (adopted.outcome === "conflict") {
      throw new WebUiMessagePackRevisionConflictError(
        `WEB_UI publication changed while preparing packaged adoption for ${locale}.`,
      );
    }
    // The adopted pack did not satisfy authoritative READY — fall through to provider.
  }

  // Prefer existing checkpoint for this job when sourceHash still matches.
  // Source-hash change (e.g. Step 15D.1 public-scope expansion) rebases the
  // same checkpoint and seeds reusable published values — no pack delete.
  const { flat, requiredPaths } = loadPublicWebUiEnglishCorpus(deps.includePaths);
  const sourceHash = hashWebUiEnglishFlatMap(flat);
  const existing = await getWebUiActivationCheckpointByJobId(input.job.jobId);
  if (existing) {
    if (existing.sourceHash !== sourceHash) {
      const rebased = await rebaseWebUiCheckpointForCatalogExpansion({
        checkpoint: existing,
        sourceHash,
        flat,
        requiredPaths,
        deps,
      });
      return {
        checkpoint: rebased,
        skipped: false,
        webUi: webUiProgressFromCheckpoint({
          readinessDataReady: false,
          missingKeyCount: readiness.missingKeyCount,
          emptyKeyCount: readiness.emptyKeyCount,
          requiredKeyCount: readiness.requiredKeyCount,
          effectiveSource: "none",
          checkpoint: rebased,
          completedLeaves: Math.min(rebased.leafCount, rebased.completedBatchCount * 6),
        }),
      };
    }
    if (existing.phase === "failed") {
      const reopened = await reopenFailedWebUiActivationCheckpoint({
        checkpoint: existing,
        sourceHash,
        deps,
      });
      return {
        checkpoint: reopened,
        skipped: false,
        webUi: webUiProgressFromCheckpoint({
          readinessDataReady: false,
          missingKeyCount: readiness.missingKeyCount,
          emptyKeyCount: readiness.emptyKeyCount,
          requiredKeyCount: readiness.requiredKeyCount,
          effectiveSource: "none",
          checkpoint: reopened,
        }),
      };
    }
    if (existing.phase === "ready") {
      // Pack readiness already false above — reopen under the same hash.
      const reopened: WebUiActivationCheckpointRecord = {
        ...existing,
        phase: "primary",
        detail: `Preparing public interface… ${existing.completedBatchCount} / ${existing.batchCount} batches`,
        updatedAt: nowIso(deps),
      };
      await upsertWebUiActivationCheckpoint(reopened);
      return {
        checkpoint: reopened,
        skipped: false,
        webUi: webUiProgressFromCheckpoint({
          readinessDataReady: false,
          missingKeyCount: readiness.missingKeyCount,
          emptyKeyCount: readiness.emptyKeyCount,
          requiredKeyCount: readiness.requiredKeyCount,
          effectiveSource: "none",
          checkpoint: reopened,
        }),
      };
    }
    return {
      checkpoint: existing,
      skipped: false,
      webUi: webUiProgressFromCheckpoint({
        readinessDataReady: false,
        missingKeyCount: readiness.missingKeyCount,
        emptyKeyCount: readiness.emptyKeyCount,
        requiredKeyCount: readiness.requiredKeyCount,
        effectiveSource: "none",
        checkpoint: existing,
      }),
    };
  }

  const metadata = await resolveLanguagePreparationLocaleMetadata({
    locale,
  });
  const batches = planWebUiDraftBatches(flat);
  const checkpoint: WebUiActivationCheckpointRecord = {
    checkpointId: `webui-act-${input.job.jobId}-${randomUUID().slice(0, 8)}`,
    jobId: input.job.jobId,
    locale,
    generation: input.job.generation,
    sourceHash,
    terminologyMode: "live",
    phase: "primary",
    leafCount: requiredPaths.length,
    batchCount: batches.length,
    completedBatchCount: 0,
    failedBatchCount: 0,
    qualityBatchCount: 0,
    qualityCompletedBatchCount: 0,
    suspiciousPathCount: 0,
    englishName: metadata.englishName,
    nativeName: metadata.nativeName,
    textDirection: metadata.textDirection === "rtl" ? "rtl" : "ltr",
    detail: "Preparing public interface…",
    createdAt: nowIso(deps),
    updatedAt: nowIso(deps),
    preparationContract: WEB_UI_PARTIAL_REUSE_CONTRACT,
  };
  await upsertWebUiActivationCheckpoint(checkpoint);
  const seeded = await seedPartiallyReusableWebUiBatches({
    checkpointId: checkpoint.checkpointId,
    locale,
    flat,
    deps,
  });
  const seededCheckpoint: WebUiActivationCheckpointRecord =
    seeded.seededBatchCount > 0
      ? {
          ...checkpoint,
          completedBatchCount: seeded.seededBatchCount,
          detail: `Preparing public interface… ${seeded.seededBatchCount} / ${batches.length} batches`,
          updatedAt: nowIso(deps),
        }
      : checkpoint;
  if (seeded.seededBatchCount > 0) {
    await upsertWebUiActivationCheckpoint(seededCheckpoint);
  }
  return {
    checkpoint: seededCheckpoint,
    skipped: false,
    webUi: webUiProgressFromCheckpoint({
      readinessDataReady: false,
      missingKeyCount: readiness.missingKeyCount,
      emptyKeyCount: readiness.emptyKeyCount,
      requiredKeyCount: readiness.requiredKeyCount,
      effectiveSource: "none",
      checkpoint: seededCheckpoint,
      completedLeaves: Math.min(
        seededCheckpoint.leafCount,
        seededCheckpoint.completedBatchCount * 6,
      ),
    }),
  };
}

function webUiTickFromCheckpoint(input: {
  readonly checkpoint: WebUiActivationCheckpointRecord;
  readonly providerCalls: number;
  readonly deferredUntil?: string | null;
  readonly needsAnotherTick: boolean;
}): WebUiActivationTickResult {
  return {
    done: false,
    needsAnotherTick: input.needsAnotherTick,
    published: false,
    providerCalls: input.providerCalls,
    deferredUntil: input.deferredUntil,
    checkpoint: input.checkpoint,
    webUi: webUiProgressFromCheckpoint({
      readinessDataReady: false,
      missingKeyCount: input.checkpoint.leafCount,
      emptyKeyCount: 0,
      requiredKeyCount: input.checkpoint.leafCount,
      effectiveSource: "none",
      checkpoint: input.checkpoint,
      completedLeaves: Math.min(
        input.checkpoint.leafCount,
        input.checkpoint.completedBatchCount * 6,
      ),
    }),
  };
}

/**
 * Global pacing wait. Does not increment failure counters and does not call
 * the provider. The checkpoint stays on the same phase.
 */
async function deferWebUiForProviderPacing(input: {
  readonly checkpoint: WebUiActivationCheckpointRecord;
  readonly batch: WebUiDraftBatchPlan | null;
  readonly batchPhase: "primary" | "quality";
  readonly providerCalls: number;
  readonly allowedAt: string;
  readonly structureFailuresThisTick: number;
  readonly deps: WebUiActivationPreparationDeps;
}): Promise<WebUiActivationTickResult> {
  const deps = input.deps;
  const stamp = nowIso(deps);
  if (input.batch && input.structureFailuresThisTick > 0) {
    await upsertWebUiActivationBatch({
      checkpointId: input.checkpoint.checkpointId,
      batchId: input.batch.id,
      phase: input.batchPhase,
      namespace: input.batch.namespace,
      keys: input.batch.keys,
      values: {},
      status: "pending",
      attempts: input.structureFailuresThisTick,
      reason: WEB_UI_STRUCTURE_PACING_REASON,
      updatedAt: stamp,
    });
  }
  const checkpoint: WebUiActivationCheckpointRecord = {
    ...input.checkpoint,
    nextAttemptAt: input.allowedAt,
    updatedAt: stamp,
  };
  await upsertWebUiActivationCheckpoint(checkpoint);
  return webUiTickFromCheckpoint({
    checkpoint,
    providerCalls: input.providerCalls,
    deferredUntil: input.allowedAt,
    needsAnotherTick: false,
  });
}

/** After a real provider call, yield until the global permit instead of chaining. */
async function yieldWebUiSuccessForProviderPacing(
  result: WebUiActivationTickResult,
  deps: WebUiActivationPreparationDeps,
): Promise<WebUiActivationTickResult> {
  if (result.providerCalls <= 0 || !result.checkpoint || result.deferredUntil) {
    return result;
  }
  const pacing = await readLocalizationProviderPacing(localizationProviderNowMs());
  if (!pacing.blocked || !pacing.nextProviderRequestAt) {
    return result;
  }
  const checkpoint: WebUiActivationCheckpointRecord = {
    ...result.checkpoint,
    nextAttemptAt: pacing.nextProviderRequestAt,
    updatedAt: nowIso(deps),
  };
  await upsertWebUiActivationCheckpoint(checkpoint);
  return {
    ...result,
    needsAnotherTick: false,
    deferredUntil: pacing.nextProviderRequestAt,
    checkpoint,
    webUi: {
      ...result.webUi,
      nextAttemptAt: pacing.nextProviderRequestAt,
    },
  };
}

async function processPrimaryBatchTick(input: {
  readonly checkpoint: WebUiActivationCheckpointRecord;
  readonly deps: WebUiActivationPreparationDeps;
}): Promise<WebUiActivationTickResult> {
  const deps = input.deps;
  const { flat, requiredPaths } = loadPublicWebUiEnglishCorpus(deps.includePaths);
  const sourceHash = hashWebUiEnglishFlatMap(flat);
  let checkpoint = input.checkpoint;

  if (checkpoint.sourceHash !== sourceHash) {
    checkpoint = await rebaseWebUiCheckpointForCatalogExpansion({
      checkpoint,
      sourceHash,
      flat,
      requiredPaths,
      deps,
    });
    return {
      done: false,
      needsAnotherTick: true,
      published: false,
      providerCalls: 0,
      checkpoint,
      webUi: webUiProgressFromCheckpoint({
        readinessDataReady: false,
        missingKeyCount: Math.max(0, requiredPaths.length - checkpoint.completedBatchCount * 6),
        emptyKeyCount: 0,
        requiredKeyCount: requiredPaths.length,
        effectiveSource: "none",
        checkpoint,
        completedLeaves: Math.min(checkpoint.leafCount, checkpoint.completedBatchCount * 6),
      }),
    };
  }

  const batches = planWebUiDraftBatches(flat);
  const translator = await resolveTranslator(deps);
  const glossary =
    (await (deps.loadLiveTerminology ?? resolveProviderTerminologyContext)(checkpoint.locale)) ??
    "";
  const terminologyContext = buildWebUiDraftTerminologyContext({
    locale: checkpoint.locale,
    englishName: checkpoint.englishName,
    nativeName: checkpoint.nativeName,
    textDirection: checkpoint.textDirection,
    glossary,
  });

  let nextBatch: WebUiDraftBatchPlan | null = null;
  for (const batch of batches) {
    const existing = await getWebUiActivationBatch({
      checkpointId: checkpoint.checkpointId,
      batchId: batch.id,
      phase: "primary",
    });
    if (
      existing?.status === "ok" &&
      existing.keys.join("\n") === batch.keys.join("\n")
    ) {
      continue;
    }
    nextBatch = batch;
    break;
  }

  if (!nextBatch) {
    // Primary complete → move to quality.
    const translated = await assembleWebUiActivationTranslatedMap(checkpoint.checkpointId);
    const classification = classifyEnglishIdenticalWebUiTree({
      englishFlat: flat,
      localizedFlat: Object.fromEntries(
        requiredPaths.map((pathKey) => [pathKey, translated[pathKey] ?? ""]),
      ),
    });
    const suspiciousFlat: Record<string, string> = {};
    const reuseDecisions =
      checkpoint.preparationContract === WEB_UI_PARTIAL_REUSE_CONTRACT
        ? await loadWebUiLeafReuseDecisions({
            locale: checkpoint.locale,
            flat,
            deps,
          })
        : null;
    for (const row of classification.suspiciousHuman) {
      const preserved = reuseDecisions?.get(row.path);
      if (
        preserved?.classification === "REUSE_CURRENT" &&
        preserved.value != null &&
        translated[row.path] === preserved.value
      ) {
        continue;
      }
      suspiciousFlat[row.path] = flat[row.path] ?? "";
    }
    const qualityBatches = planWebUiDraftBatches(suspiciousFlat);
    checkpoint = {
      ...checkpoint,
      phase: qualityBatches.length > 0 ? "quality" : "validating",
      completedBatchCount: batches.length,
      qualityBatchCount: qualityBatches.length,
      qualityCompletedBatchCount: 0,
      suspiciousPathCount: classification.suspiciousHuman.length,
      detail:
        qualityBatches.length > 0
          ? "Checking translation quality…"
          : "Validating public interface…",
      updatedAt: nowIso(deps),
    };
    await upsertWebUiActivationCheckpoint(checkpoint);
    return {
      done: false,
      needsAnotherTick: true,
      published: false,
      providerCalls: 0,
      checkpoint,
      webUi: webUiProgressFromCheckpoint({
        readinessDataReady: false,
        missingKeyCount: 0,
        emptyKeyCount: 0,
        requiredKeyCount: requiredPaths.length,
        effectiveSource: "none",
        checkpoint,
        completedLeaves: requiredPaths.length,
      }),
    };
  }

  const pendingPrimary = await getWebUiActivationBatch({
    checkpointId: checkpoint.checkpointId,
    batchId: nextBatch.id,
    phase: "primary",
  });
  const partialReuse = checkpoint.preparationContract === WEB_UI_PARTIAL_REUSE_CONTRACT;
  let repairKeys: readonly string[] = nextBatch.keys;
  let reusedValues: Record<string, string> = {};
  let reusedSource: WebUiLeafReuseSource | null = null;
  if (partialReuse) {
    const decisions = await loadWebUiLeafReuseDecisions({
      locale: checkpoint.locale,
      flat,
      deps,
    });
    const sources = new Set<WebUiLeafReuseSource>();
    const residual: string[] = [];
    for (const key of nextBatch.keys) {
      const decision = decisions.get(key);
      if (decision?.classification === "REUSE_CURRENT" && decision.value != null) {
        reusedValues[key] = decision.value;
        if (decision.source) {
          sources.add(decision.source);
        }
      } else {
        residual.push(key);
      }
    }
    repairKeys = residual;
    reusedSource = sources.size === 1 ? [...sources][0] ?? null : null;
    if (repairKeys.length === 0) {
      await upsertWebUiActivationBatch({
        checkpointId: checkpoint.checkpointId,
        batchId: nextBatch.id,
        phase: "primary",
        namespace: nextBatch.namespace,
        keys: nextBatch.keys,
        values: reusedValues,
        status: "ok",
        attempts: 0,
        reason: "reused existing valid",
        preparationProvenance: "REUSED_EXISTING_VALID",
        reuseSource: reusedSource,
        reusedKeyCount: nextBatch.keys.length,
        providerKeyCount: 0,
        updatedAt: nowIso(deps),
      });
      const completedBatchCount = checkpoint.completedBatchCount + 1;
      checkpoint = {
        ...checkpoint,
        completedBatchCount,
        detail: `Preparing public interface… ${completedBatchCount} / ${checkpoint.batchCount} batches`,
        updatedAt: nowIso(deps),
      };
      await upsertWebUiActivationCheckpoint(checkpoint);
      return webUiTickFromCheckpoint({
        checkpoint,
        providerCalls: 0,
        needsAnotherTick: true,
      });
    }
  }
  let structureFailuresThisTick =
    pendingPrimary?.status === "pending" &&
    pendingPrimary.reason === WEB_UI_STRUCTURE_PACING_REASON
      ? pendingPrimary.attempts
      : 0;
  let attempt = structureFailuresThisTick;
  let lastReason = "Provider batch failed.";
  let providerCalls = 0;
  let missingKeyRecoveryAttempted = false;
  while (attempt < 2) {
    attempt += 1;
    try {
      const translated = await translateWebUiProviderBatch({
        locale: checkpoint.locale,
        englishFlat: flat,
        keys: repairKeys,
        terminologyContext,
        translator,
      });
      providerCalls += translated.providerCalls;
      missingKeyRecoveryAttempted =
        missingKeyRecoveryAttempted || translated.missingKeyRecoveryAttempted;
      const values = { ...reusedValues, ...translated.values };
      const discarded = translated.discardedUnexpectedKeys;
      let okReason: string | null = null;
      if (translated.missingKeyRecoveryAttempted && discarded.length > 0) {
        okReason = `ok after missing-key recovery (discarded unexpected: ${discarded.slice(0, 8).join(", ")})`;
      } else if (translated.missingKeyRecoveryAttempted) {
        okReason = "ok after missing-key recovery";
      } else if (discarded.length > 0) {
        okReason = `ok (discarded unexpected: ${discarded.slice(0, 8).join(", ")})`;
      }
      const providerKeyCount = repairKeys.length;
      const reusedKeyCount = nextBatch.keys.length - providerKeyCount;
      await upsertWebUiActivationBatch({
        checkpointId: checkpoint.checkpointId,
        batchId: nextBatch.id,
        phase: "primary",
        namespace: nextBatch.namespace,
        keys: nextBatch.keys,
        values,
        status: "ok",
        attempts: providerCalls,
        reason: okReason,
        structureFailure: null,
        preparationProvenance:
          reusedKeyCount > 0 ? "MIXED" : "PROVIDER_GENERATED",
        reuseSource: reusedKeyCount > 0 ? reusedSource : null,
        reusedKeyCount,
        providerKeyCount,
        updatedAt: nowIso(deps),
      });
      const completedBatchCount = checkpoint.completedBatchCount + 1;
      checkpoint = {
        ...checkpoint,
        completedBatchCount,
        nextAttemptAt: null,
        transientFailureCount: 0,
        lastTransientFailure: null,
        structureRetryCount: 0,
        providerShapeVersion: WEB_UI_PROVIDER_SHAPE_VERSION,
        providerShapeFailureCount: 0,
        structureFailure: null,
        structureRecoveryCycleCount: 0,
        structureRecoveryBlockedBatchId: null,
        detail: `Preparing public interface… ${completedBatchCount} / ${checkpoint.batchCount} batches`,
        updatedAt: nowIso(deps),
      };
      await upsertWebUiActivationCheckpoint(checkpoint);
      return yieldWebUiSuccessForProviderPacing(
        {
          done: false,
          needsAnotherTick: true,
          published: false,
          providerCalls,
          checkpoint,
          webUi: webUiProgressFromCheckpoint({
            readinessDataReady: false,
            missingKeyCount: Math.max(0, checkpoint.leafCount - completedBatchCount * 6),
            emptyKeyCount: 0,
            requiredKeyCount: checkpoint.leafCount,
            effectiveSource: "none",
            checkpoint,
            completedLeaves: Math.min(checkpoint.leafCount, completedBatchCount * 6),
          }),
        },
        deps,
      );
    } catch (error) {
      if (isLocalizationProviderPacingDeferredError(error)) {
        return deferWebUiForProviderPacing({
          checkpoint,
          batch: nextBatch,
          batchPhase: "primary",
          providerCalls,
          allowedAt: error.nextAllowedAt,
          structureFailuresThisTick,
          deps,
        });
      }
      lastReason = error instanceof Error ? error.message : "Provider batch failed.";
      const recoveryInThisAttempt = /omitted keys after recovery/i.test(lastReason);
      if (recoveryInThisAttempt) {
        missingKeyRecoveryAttempted = true;
        providerCalls += 2;
      } else {
        providerCalls += 1;
      }
      const transientKind = classifyWebUiTransientFailure(error);
      if (isWebUiTransientProviderError(error) && transientKind) {
        return enterWebUiProviderCooldown({
          checkpoint,
          batch: nextBatch,
          batchPhase: "primary",
          providerCalls,
          kind: transientKind,
          deps,
        });
      }
      if (isRecoverableWebUiProviderPayloadShapeFailure(error)) {
        return enterWebUiStructureRetry({
          checkpoint,
          batch: nextBatch,
          batchPhase: "primary",
          providerCalls,
          structureFailuresThisTick: structureFailuresThisTick + 1,
          structureFailure: classifyWebUiStructureFailure(error),
          deps,
        });
      }
      if (isRetryableWebUiProviderOutputStructureFailure(error)) {
        structureFailuresThisTick += 1;
        if (structureFailuresThisTick >= 2 || attempt >= 2) {
          return enterWebUiStructureRetry({
            checkpoint,
            batch: nextBatch,
            batchPhase: "primary",
            providerCalls,
            structureFailuresThisTick,
            structureFailure: classifyWebUiStructureFailure(error),
            deps,
          });
        }
      } else if (isWebUiProviderBatchNonRetryable(error) || attempt >= 2) {
        return failWebUiBatchTerminal({
          checkpoint,
          batch: nextBatch,
          batchPhase: "primary",
          providerCalls,
          reason: missingKeyRecoveryAttempted
            ? `${lastReason} (missing-key recovery attempted)`
            : lastReason,
          operatorDetail: sanitizeWebUiActivationFailureDetail(lastReason),
          deps,
        });
      }
    }
  }

  throw new WebUiDraftBuilderError(lastReason);
}

async function processQualityBatchTick(input: {
  readonly checkpoint: WebUiActivationCheckpointRecord;
  readonly deps: WebUiActivationPreparationDeps;
}): Promise<WebUiActivationTickResult> {
  const deps = input.deps;
  let checkpoint = input.checkpoint;
  const { flat, requiredPaths } = loadPublicWebUiEnglishCorpus(deps.includePaths);
  const translated = await assembleWebUiActivationTranslatedMap(checkpoint.checkpointId);
  const classification = classifyEnglishIdenticalWebUiTree({
    englishFlat: flat,
    localizedFlat: Object.fromEntries(
      requiredPaths.map((pathKey) => [pathKey, translated[pathKey] ?? ""]),
    ),
  });
  const suspiciousFlat: Record<string, string> = {};
  for (const row of classification.suspiciousHuman) {
    suspiciousFlat[row.path] = flat[row.path] ?? "";
  }
  const qualityBatches = planWebUiDraftBatches(suspiciousFlat);

  let nextBatch: WebUiDraftBatchPlan | null = null;
  for (const batch of qualityBatches) {
    const existing = await getWebUiActivationBatch({
      checkpointId: checkpoint.checkpointId,
      batchId: batch.id,
      phase: "quality",
    });
    if (existing?.status === "ok" && existing.keys.join("\n") === batch.keys.join("\n")) {
      continue;
    }
    nextBatch = batch;
    break;
  }

  if (!nextBatch) {
    checkpoint = {
      ...checkpoint,
      phase: "validating",
      qualityBatchCount: qualityBatches.length,
      qualityCompletedBatchCount: qualityBatches.length,
      detail: "Validating public interface…",
      updatedAt: nowIso(deps),
    };
    await upsertWebUiActivationCheckpoint(checkpoint);
    return {
      done: false,
      needsAnotherTick: true,
      published: false,
      providerCalls: 0,
      checkpoint,
      webUi: webUiProgressFromCheckpoint({
        readinessDataReady: false,
        missingKeyCount: 0,
        emptyKeyCount: 0,
        requiredKeyCount: requiredPaths.length,
        effectiveSource: "none",
        checkpoint,
        completedLeaves: requiredPaths.length,
      }),
    };
  }

  const translator = await resolveTranslator(deps);
  const glossary =
    (await (deps.loadLiveTerminology ?? resolveProviderTerminologyContext)(checkpoint.locale)) ??
    "";
  const terminologyContext = buildWebUiDraftTerminologyContext({
    locale: checkpoint.locale,
    englishName: checkpoint.englishName,
    nativeName: checkpoint.nativeName,
    textDirection: checkpoint.textDirection,
    glossary,
  });

  const pendingQuality = await getWebUiActivationBatch({
    checkpointId: checkpoint.checkpointId,
    batchId: nextBatch.id,
    phase: "quality",
  });
  let structureFailuresThisTick =
    pendingQuality?.status === "pending" &&
    pendingQuality.reason === WEB_UI_STRUCTURE_PACING_REASON
      ? pendingQuality.attempts
      : 0;
  let attempt = structureFailuresThisTick;
  let providerCalls = 0;
  let lastReason = "Quality batch failed.";
  let missingKeyRecoveryAttempted = false;
  while (attempt < 2) {
    attempt += 1;
    try {
      const translated = await translateWebUiProviderBatch({
        locale: checkpoint.locale,
        englishFlat: flat,
        keys: nextBatch.keys,
        terminologyContext,
        translator,
      });
      providerCalls += translated.providerCalls;
      missingKeyRecoveryAttempted =
        missingKeyRecoveryAttempted || translated.missingKeyRecoveryAttempted;
      const discarded = translated.discardedUnexpectedKeys;
      let okReason: string | null = null;
      if (translated.missingKeyRecoveryAttempted && discarded.length > 0) {
        okReason = `ok after missing-key recovery (discarded unexpected: ${discarded.slice(0, 8).join(", ")})`;
      } else if (translated.missingKeyRecoveryAttempted) {
        okReason = "ok after missing-key recovery";
      } else if (discarded.length > 0) {
        okReason = `ok (discarded unexpected: ${discarded.slice(0, 8).join(", ")})`;
      }
      await upsertWebUiActivationBatch({
        checkpointId: checkpoint.checkpointId,
        batchId: nextBatch.id,
        phase: "quality",
        namespace: nextBatch.namespace,
        keys: nextBatch.keys,
        values: translated.values,
        status: "ok",
        attempts: providerCalls,
        reason: okReason,
        structureFailure: null,
        updatedAt: nowIso(deps),
      });
      const qualityCompletedBatchCount = checkpoint.qualityCompletedBatchCount + 1;
      checkpoint = {
        ...checkpoint,
        qualityBatchCount: qualityBatches.length,
        qualityCompletedBatchCount,
        nextAttemptAt: null,
        transientFailureCount: 0,
        lastTransientFailure: null,
        structureRetryCount: 0,
        providerShapeVersion: WEB_UI_PROVIDER_SHAPE_VERSION,
        providerShapeFailureCount: 0,
        structureFailure: null,
        structureRecoveryCycleCount: 0,
        structureRecoveryBlockedBatchId: null,
        detail: `Checking translation quality… ${qualityCompletedBatchCount} / ${qualityBatches.length}`,
        updatedAt: nowIso(deps),
      };
      await upsertWebUiActivationCheckpoint(checkpoint);
      return yieldWebUiSuccessForProviderPacing(
        {
          done: false,
          needsAnotherTick: true,
          published: false,
          providerCalls,
          checkpoint,
          webUi: webUiProgressFromCheckpoint({
            readinessDataReady: false,
            missingKeyCount: 0,
            emptyKeyCount: 0,
            requiredKeyCount: requiredPaths.length,
            effectiveSource: "none",
            checkpoint,
            completedLeaves: requiredPaths.length,
          }),
        },
        deps,
      );
    } catch (error) {
      if (isLocalizationProviderPacingDeferredError(error)) {
        return deferWebUiForProviderPacing({
          checkpoint,
          batch: nextBatch,
          batchPhase: "quality",
          providerCalls,
          allowedAt: error.nextAllowedAt,
          structureFailuresThisTick,
          deps,
        });
      }
      lastReason = error instanceof Error ? error.message : "Quality batch failed.";
      const recoveryInThisAttempt = /omitted keys after recovery/i.test(lastReason);
      if (recoveryInThisAttempt) {
        missingKeyRecoveryAttempted = true;
        providerCalls += 2;
      } else {
        providerCalls += 1;
      }
      const transientKind = classifyWebUiTransientFailure(error);
      if (isWebUiTransientProviderError(error) && transientKind) {
        return enterWebUiProviderCooldown({
          checkpoint,
          batch: nextBatch,
          batchPhase: "quality",
          providerCalls,
          kind: transientKind,
          deps,
        });
      }
      if (isRecoverableWebUiProviderPayloadShapeFailure(error)) {
        return enterWebUiStructureRetry({
          checkpoint,
          batch: nextBatch,
          batchPhase: "quality",
          providerCalls,
          structureFailuresThisTick: structureFailuresThisTick + 1,
          structureFailure: classifyWebUiStructureFailure(error),
          deps,
        });
      }
      if (isRetryableWebUiProviderOutputStructureFailure(error)) {
        structureFailuresThisTick += 1;
        if (structureFailuresThisTick >= 2 || attempt >= 2) {
          return enterWebUiStructureRetry({
            checkpoint,
            batch: nextBatch,
            batchPhase: "quality",
            providerCalls,
            structureFailuresThisTick,
            structureFailure: classifyWebUiStructureFailure(error),
            deps,
          });
        }
      } else if (isWebUiProviderBatchNonRetryable(error) || attempt >= 2) {
        return failWebUiBatchTerminal({
          checkpoint,
          batch: nextBatch,
          batchPhase: "quality",
          providerCalls,
          reason: missingKeyRecoveryAttempted
            ? `${lastReason} (missing-key recovery attempted)`
            : lastReason,
          operatorDetail: sanitizeWebUiActivationFailureDetail(lastReason),
          deps,
        });
      }
    }
  }
  throw new WebUiDraftBuilderError(lastReason);
}

async function finalizeValidateAndPublish(input: {
  readonly checkpoint: WebUiActivationCheckpointRecord;
  readonly deps: WebUiActivationPreparationDeps;
  readonly observedPack: WebUiMessagePackRecord | null;
}): Promise<WebUiActivationTickResult> {
  const deps = input.deps;
  let checkpoint: WebUiActivationCheckpointRecord = {
    ...input.checkpoint,
    phase: "validating",
    detail: "Validating public interface…",
    updatedAt: nowIso(deps),
  };
  await upsertWebUiActivationCheckpoint(checkpoint);

  const { flat, requiredPaths } = loadPublicWebUiEnglishCorpus(deps.includePaths);
  const translated = await assembleWebUiActivationTranslatedMap(checkpoint.checkpointId);
  const messages = unflattenWebUiMessageMap(
    Object.fromEntries(requiredPaths.map((path) => [path, translated[path] ?? ""])),
  ) as WebUiMessageTree;

  try {
    assertCompletePublicWebUiDraft({ messages, requiredPaths });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Validation failed.";
    checkpoint = {
      ...checkpoint,
      phase: "failed",
      detail: `Public interface validation failed — ${message}`,
      updatedAt: nowIso(deps),
    };
    await upsertWebUiActivationCheckpoint(checkpoint);
    return {
      done: true,
      needsAnotherTick: false,
      published: false,
      providerCalls: 0,
      checkpoint,
      webUi: webUiProgressFromCheckpoint({
        readinessDataReady: false,
        missingKeyCount: requiredPaths.length,
        emptyKeyCount: 0,
        requiredKeyCount: requiredPaths.length,
        effectiveSource: "none",
        checkpoint,
      }),
    };
  }

  // Skip unnecessary overwrite when an identical published pack already exists.
  const existing = input.observedPack;
  if (existing?.status === "published") {
    const existingPaths = new Set(
      collectStringPaths(existing.messages as Record<string, unknown>),
    );
    const allMatch =
      requiredPaths.every((path) => existingPaths.has(path)) &&
      requiredPaths.every((path) => {
        let cursor: unknown = existing.messages;
        for (const segment of path.split(".")) {
          if (cursor == null || typeof cursor !== "object") {
            return false;
          }
          cursor = (cursor as Record<string, unknown>)[segment];
        }
        return cursor === translated[path];
      });
    if (allMatch) {
      const desiredFingerprints = buildWebUiSourceFingerprintsByPath(flat, requiredPaths);
      const existingFingerprints = existing.sourceFingerprintsByPath ?? {};
      const fingerprintsCurrent = requiredPaths.every(
        (path) => existingFingerprints[path] === desiredFingerprints[path],
      );
      if (!fingerprintsCurrent) {
        const updated = await writePublishedWebUiSourceFingerprints({
          locale: checkpoint.locale,
          expected: existing,
          sourceFingerprintsByPath: desiredFingerprints,
          updatedAt: nowIso(deps),
        });
        if (!updated) {
          throw new WebUiMessagePackRevisionConflictError(
            `Published WEB_UI message pack changed while preparing source fingerprints for locale ${checkpoint.locale}.`,
          );
        }
      }
      checkpoint = {
        ...checkpoint,
        phase: "ready",
        detail: "Public interface ready",
        updatedAt: nowIso(deps),
      };
      await upsertWebUiActivationCheckpoint(checkpoint);
      return {
        done: true,
        needsAnotherTick: false,
        published: false,
        providerCalls: 0,
        checkpoint,
        webUi: webUiProgressFromCheckpoint({
          readinessDataReady: true,
          missingKeyCount: 0,
          emptyKeyCount: 0,
          requiredKeyCount: requiredPaths.length,
          effectiveSource: "remote",
          checkpoint,
          completedLeaves: requiredPaths.length,
        }),
      };
    }
  }

  checkpoint = {
    ...checkpoint,
    phase: "publishing",
    detail: "Publishing public interface…",
    updatedAt: nowIso(deps),
  };
  await upsertWebUiActivationCheckpoint(checkpoint);

  await compareAndSetWebUiMessagePack({
    locale: checkpoint.locale,
    expectedRevision: existing?.revision ?? null,
    expectedSourceFingerprintsByPath: existing?.sourceFingerprintsByPath ?? null,
    messages,
    status: "published",
    sourceNote: `Language activation generation ${checkpoint.generation}; live terminology; sourceHash=${checkpoint.sourceHash}`,
    sourceFingerprintsByPath: buildWebUiSourceFingerprintsByPath(flat, requiredPaths),
  });

  checkpoint = {
    ...checkpoint,
    phase: "ready",
    detail: "Public interface ready",
    updatedAt: nowIso(deps),
  };
  await upsertWebUiActivationCheckpoint(checkpoint);

  return {
    done: true,
    needsAnotherTick: false,
    published: true,
    providerCalls: 0,
    checkpoint,
    webUi: webUiProgressFromCheckpoint({
      readinessDataReady: true,
      missingKeyCount: 0,
      emptyKeyCount: 0,
      requiredKeyCount: requiredPaths.length,
      effectiveSource: "remote",
      checkpoint,
      completedLeaves: requiredPaths.length,
    }),
  };
}

function structureBlockTickResult(input: {
  readonly checkpoint: WebUiActivationCheckpointRecord;
  readonly deferredUntil?: string | null;
}): WebUiActivationTickResult {
  return {
    done: false,
    needsAnotherTick: false,
    published: false,
    providerCalls: 0,
    deferredUntil: input.deferredUntil,
    checkpoint: input.checkpoint,
    webUi: webUiProgressFromCheckpoint({
      readinessDataReady: false,
      missingKeyCount: input.checkpoint.leafCount,
      emptyKeyCount: 0,
      requiredKeyCount: input.checkpoint.leafCount,
      effectiveSource: "none",
      checkpoint: input.checkpoint,
      completedLeaves: Math.min(
        input.checkpoint.leafCount,
        input.checkpoint.completedBatchCount * 6,
      ),
    }),
  };
}

async function findStructureBlockedBatchId(checkpointId: string): Promise<string | null> {
  const batches = await listWebUiActivationBatches(checkpointId, "primary");
  const pending = batches.find(
    (row) => row.status !== "ok" && row.reason === WEB_UI_STRUCTURE_BLOCKED_REASON,
  );
  return pending?.batchId ?? null;
}

/**
 * Same-version structure_blocked policy.
 * Cycle 1 waits out the outer backoff. The due tick reopens primary.
 * Cycle 2 stays closed. Gate E and pacing move the wake later.
 * Ok batches are not rewritten here.
 */
async function settleSameVersionStructureBlock(input: {
  readonly checkpoint: WebUiActivationCheckpointRecord;
  readonly job: LanguageActivationJobRecord;
  readonly deps: WebUiActivationPreparationDeps;
}): Promise<
  | { readonly kind: "closed"; readonly result: WebUiActivationTickResult }
  | { readonly kind: "reopened"; readonly checkpoint: WebUiActivationCheckpointRecord }
> {
  const deps = input.deps;
  let checkpoint = input.checkpoint;
  const cycle = webUiStructureRecoveryCycleCount(checkpoint);
  if (cycle >= WEB_UI_STRUCTURE_RECOVERY_OUTER_MAX_CYCLES) {
    if (checkpoint.nextAttemptAt != null || checkpoint.structureRecoveryCycleCount !== cycle) {
      checkpoint = {
        ...checkpoint,
        structureRecoveryCycleCount: cycle,
        nextAttemptAt: null,
        updatedAt: nowIso(deps),
      };
      await upsertWebUiActivationCheckpoint(checkpoint);
    }
    return { kind: "closed", result: structureBlockTickResult({ checkpoint }) };
  }
  if (cycle < 1) {
    return { kind: "closed", result: structureBlockTickResult({ checkpoint }) };
  }

  const nowMs = Date.parse(nowIso(deps));
  const dueAt = checkpoint.nextAttemptAt ? Date.parse(checkpoint.nextAttemptAt) : Number.NaN;
  if (!Number.isFinite(dueAt)) {
    const nextAttemptAt = new Date(nowMs + WEB_UI_STRUCTURE_RECOVERY_BACKOFF_MS).toISOString();
    checkpoint = {
      ...checkpoint,
      structureRecoveryCycleCount: cycle,
      structureRecoveryBlockedBatchId:
        checkpoint.structureRecoveryBlockedBatchId ??
        (await findStructureBlockedBatchId(checkpoint.checkpointId)),
      nextAttemptAt,
      updatedAt: nowIso(deps),
    };
    await upsertWebUiActivationCheckpoint(checkpoint);
    return {
      kind: "closed",
      result: structureBlockTickResult({ checkpoint, deferredUntil: nextAttemptAt }),
    };
  }
  if (dueAt > nowMs) {
    if (typeof checkpoint.structureRecoveryCycleCount !== "number") {
      checkpoint = {
        ...checkpoint,
        structureRecoveryCycleCount: cycle,
        structureRecoveryBlockedBatchId:
          checkpoint.structureRecoveryBlockedBatchId ??
          (await findStructureBlockedBatchId(checkpoint.checkpointId)),
        updatedAt: nowIso(deps),
      };
      await upsertWebUiActivationCheckpoint(checkpoint);
    }
    return {
      kind: "closed",
      result: structureBlockTickResult({
        checkpoint,
        deferredUntil: checkpoint.nextAttemptAt,
      }),
    };
  }

  if (
    checkpoint.jobId !== input.job.jobId ||
    checkpoint.generation !== input.job.generation ||
    (checkpoint.providerShapeVersion ?? 0) !== WEB_UI_PROVIDER_SHAPE_VERSION
  ) {
    return { kind: "closed", result: structureBlockTickResult({ checkpoint }) };
  }
  const { flat } = loadPublicWebUiEnglishCorpus(deps.includePaths);
  if (checkpoint.sourceHash !== hashWebUiEnglishFlatMap(flat)) {
    return { kind: "closed", result: structureBlockTickResult({ checkpoint }) };
  }

  const cooldown = await readSharedProviderCooldown(deps);
  const pacing = await readLocalizationProviderPacing(localizationProviderNowMs());
  const blockedUntil = laterLocalizationInstant(
    cooldown.active ? cooldown.cooldownUntil : null,
    pacing.blocked ? pacing.nextProviderRequestAt : null,
  );
  const blockedMs = blockedUntil ? Date.parse(blockedUntil) : Number.NaN;
  if (blockedUntil && Number.isFinite(blockedMs) && blockedMs > nowMs) {
    checkpoint = {
      ...checkpoint,
      nextAttemptAt: blockedUntil,
      structureRecoveryCycleCount: cycle,
      updatedAt: nowIso(deps),
    };
    await upsertWebUiActivationCheckpoint(checkpoint);
    return {
      kind: "closed",
      result: structureBlockTickResult({ checkpoint, deferredUntil: blockedUntil }),
    };
  }

  checkpoint = {
    ...checkpoint,
    phase: "primary",
    nextAttemptAt: null,
    structureRetryCount: 0,
    providerShapeFailureCount: 0,
    providerShapeVersion: WEB_UI_PROVIDER_SHAPE_VERSION,
    structureRecoveryCycleCount: cycle,
    detail: `Preparing public interface… ${checkpoint.completedBatchCount} / ${checkpoint.batchCount} batches`,
    updatedAt: nowIso(deps),
  };
  await upsertWebUiActivationCheckpoint(checkpoint);
  return { kind: "reopened", checkpoint };
}

/**
 * Advance WEB_UI activation by at most one provider batch (or finalize validate/publish).
 */
export async function processWebUiActivationTick(input: {
  readonly job: LanguageActivationJobRecord;
  readonly checkpointId?: string | null;
  readonly deps?: WebUiActivationPreparationDeps;
}): Promise<WebUiActivationTickResult> {
  const deps = input.deps ?? {};
  const observedPack = await getWebUiMessagePackByLocale(input.job.locale);
  const readiness = assessPublishedOrdinaryWebUiCatalogReadiness(observedPack);
  if (readiness.dataReady) {
    return alreadyReadyWebUiTick(readiness);
  }

  const checkpointId =
    input.checkpointId ??
    input.job.domains.webUi.checkpointId ??
    (await getWebUiActivationCheckpointByJobId(input.job.jobId))?.checkpointId ??
    null;
  if (!checkpointId) {
    const ensured = await ensureWebUiActivationCheckpoint({ job: input.job, deps, observedPack });
    const ensuredCheckpoint = ensured.checkpoint;
    if (ensured.skipped || !ensuredCheckpoint) {
      return {
        done: true,
        needsAnotherTick: false,
        published: false,
        providerCalls: 0,
        checkpoint: null,
        webUi: ensured.webUi,
      };
    }
    if (ensuredCheckpoint.phase === "failed") {
      return {
        done: true,
        needsAnotherTick: false,
        published: false,
        providerCalls: 0,
        checkpoint: ensuredCheckpoint,
        webUi: ensured.webUi,
      };
    }
    return processWebUiActivationTick({
      job: input.job,
      checkpointId: ensuredCheckpoint.checkpointId,
      deps,
    });
  }

  let checkpoint = await getWebUiActivationCheckpoint(checkpointId);
  if (!checkpoint) {
    throw new WebUiDraftBuilderError(`WEB_UI checkpoint not found: ${checkpointId}`);
  }

  if (checkpoint.phase === "ready") {
    // Pack readiness is already false (checked above). Rebase/resume so an
    // expanded public corpus cannot stay stuck on a stale ready checkpoint.
    const { flat, requiredPaths } = loadPublicWebUiEnglishCorpus(deps.includePaths);
    const sourceHash = hashWebUiEnglishFlatMap(flat);
    checkpoint = await rebaseWebUiCheckpointForCatalogExpansion({
      checkpoint,
      sourceHash,
      flat,
      requiredPaths,
      deps,
    });
  }
  if (checkpoint.phase === "failed") {
    return {
      done: true,
      needsAnotherTick: false,
      published: false,
      providerCalls: 0,
      checkpoint,
      webUi: webUiProgressFromCheckpoint({
        readinessDataReady: false,
        missingKeyCount: checkpoint.leafCount,
        emptyKeyCount: 0,
        requiredKeyCount: checkpoint.leafCount,
        effectiveSource: "none",
        checkpoint,
      }),
    };
  }
  if (checkpoint.phase === "structure_blocked") {
    // An older shape, including a terminal cycle-2 block, reopens once.
    // completedBatchCount and stored ok batches are left in place.
    if ((checkpoint.providerShapeVersion ?? 0) < WEB_UI_PROVIDER_SHAPE_VERSION) {
      const reopened: WebUiActivationCheckpointRecord = {
        ...checkpoint,
        phase: "primary",
        nextAttemptAt: null,
        structureRetryCount: 0,
        providerShapeFailureCount: 0,
        providerShapeVersion: WEB_UI_PROVIDER_SHAPE_VERSION,
        structureFailure: null,
        structureRecoveryCycleCount: 0,
        structureRecoveryBlockedBatchId: null,
        detail: `Preparing public interface… ${checkpoint.completedBatchCount} / ${checkpoint.batchCount} batches`,
        updatedAt: nowIso(deps),
      };
      await upsertWebUiActivationCheckpoint(reopened);
      checkpoint = reopened;
    } else {
      const settled = await settleSameVersionStructureBlock({
        checkpoint,
        job: input.job,
        deps,
      });
      if (settled.kind === "closed") {
        return settled.result;
      }
      checkpoint = settled.checkpoint;
    }
  }
  if (checkpoint.phase === "structure_retry") {
    const nowMs = Date.parse(nowIso(deps));
    const dueAt = checkpoint.nextAttemptAt ? Date.parse(checkpoint.nextAttemptAt) : 0;
    if (Number.isFinite(dueAt) && dueAt > nowMs) {
      return {
        done: false,
        needsAnotherTick: false,
        published: false,
        providerCalls: 0,
        deferredUntil: checkpoint.nextAttemptAt,
        checkpoint,
        webUi: webUiProgressFromCheckpoint({
          readinessDataReady: false,
          missingKeyCount: checkpoint.leafCount,
          emptyKeyCount: 0,
          requiredKeyCount: checkpoint.leafCount,
          effectiveSource: "none",
          checkpoint,
          completedLeaves: Math.min(checkpoint.leafCount, checkpoint.completedBatchCount * 6),
        }),
      };
    }
    const cooldown = await readSharedProviderCooldown(deps);
    const pacing = await readLocalizationProviderPacing(localizationProviderNowMs());
    const blockedUntil = laterLocalizationInstant(
      cooldown.active ? cooldown.cooldownUntil : null,
      pacing.blocked ? pacing.nextProviderRequestAt : null,
    );
    if (blockedUntil) {
      const waiting: WebUiActivationCheckpointRecord = {
        ...checkpoint,
        phase: "structure_retry",
        nextAttemptAt: blockedUntil,
        detail: WEB_UI_STRUCTURE_RETRY_DETAIL,
        updatedAt: nowIso(deps),
      };
      await upsertWebUiActivationCheckpoint(waiting);
      return {
        done: false,
        needsAnotherTick: false,
        published: false,
        providerCalls: 0,
        deferredUntil: blockedUntil,
        checkpoint: waiting,
        webUi: webUiProgressFromCheckpoint({
          readinessDataReady: false,
          missingKeyCount: waiting.leafCount,
          emptyKeyCount: 0,
          requiredKeyCount: waiting.leafCount,
          effectiveSource: "none",
          checkpoint: waiting,
          completedLeaves: Math.min(waiting.leafCount, waiting.completedBatchCount * 6),
        }),
      };
    }
    checkpoint = await resumeWebUiCheckpointAfterCooldown({ checkpoint, deps });
  }
  if (checkpoint.phase === "provider_cooldown") {
    const nowMs = Date.parse(nowIso(deps));
    const dueAt = checkpoint.nextAttemptAt ? Date.parse(checkpoint.nextAttemptAt) : 0;
    if (Number.isFinite(dueAt) && dueAt > nowMs) {
      return {
        done: false,
        needsAnotherTick: true,
        published: false,
        providerCalls: 0,
        checkpoint,
        webUi: webUiProgressFromCheckpoint({
          readinessDataReady: false,
          missingKeyCount: checkpoint.leafCount,
          emptyKeyCount: 0,
          requiredKeyCount: checkpoint.leafCount,
          effectiveSource: "none",
          checkpoint,
          completedLeaves: Math.min(checkpoint.leafCount, checkpoint.completedBatchCount * 6),
        }),
      };
    }
    checkpoint = await resumeWebUiCheckpointAfterCooldown({ checkpoint, deps });
  }
  if (checkpoint.phase === "primary" || checkpoint.phase === "quality") {
    // In-memory governor state is read synchronously so a tick that is already
    // in flight does not yield before its provider batch. Mongo is read only
    // when the durable store is the source of truth.
    const cooldown = await readSharedProviderCooldown(deps);
    const pacing = await readLocalizationProviderPacing(localizationProviderNowMs());
    const blockedUntil = laterLocalizationInstant(
      cooldown.active ? cooldown.cooldownUntil : null,
      pacing.blocked ? pacing.nextProviderRequestAt : null,
    );
    const blockedMs = blockedUntil ? Date.parse(blockedUntil) : NaN;
    if (blockedUntil && Number.isFinite(blockedMs) && blockedMs > localizationProviderNowMs()) {
      let waiting = checkpoint;
      if (pacing.blocked && checkpoint.nextAttemptAt !== blockedUntil) {
        waiting = {
          ...checkpoint,
          nextAttemptAt: blockedUntil,
          updatedAt: nowIso(deps),
        };
        await upsertWebUiActivationCheckpoint(waiting);
      }
      return {
        done: false,
        needsAnotherTick: false,
        published: false,
        providerCalls: 0,
        deferredUntil: blockedUntil,
        checkpoint: waiting,
        webUi: webUiProgressFromCheckpoint({
          readinessDataReady: false,
          missingKeyCount: waiting.leafCount,
          emptyKeyCount: 0,
          requiredKeyCount: waiting.leafCount,
          effectiveSource: "none",
          checkpoint: waiting,
          completedLeaves: Math.min(
            waiting.leafCount,
            waiting.completedBatchCount * 6,
          ),
        }),
      };
    }
  }
  if (checkpoint.phase === "primary") {
    return processPrimaryBatchTick({ checkpoint, deps });
  }
  if (checkpoint.phase === "quality") {
    return processQualityBatchTick({ checkpoint, deps });
  }
  try {
    return await finalizeValidateAndPublish({ checkpoint, deps, observedPack });
  } catch (error) {
    if (error instanceof WebUiMessagePackRevisionConflictError) {
      const current = assessPublishedOrdinaryWebUiCatalogReadiness(
        await getWebUiMessagePackByLocale(checkpoint.locale),
      );
      if (current.dataReady) {
        return alreadyReadyWebUiTick(current);
      }
    }
    // Let activation report the conflict. Do not retry a stale prepared tree
    // against a new pack simply because its revision can be read now.
    throw error;
  }
}

function alreadyReadyWebUiTick(
  readiness: ReturnType<typeof assessPublishedOrdinaryWebUiCatalogReadiness>,
): WebUiActivationTickResult {
  return {
    done: true,
    needsAnotherTick: false,
    published: false,
    providerCalls: 0,
    checkpoint: null,
    webUi: webUiProgressFromCheckpoint({
      readinessDataReady: true,
      missingKeyCount: readiness.missingKeyCount,
      emptyKeyCount: readiness.emptyKeyCount,
      requiredKeyCount: readiness.requiredKeyCount,
      effectiveSource: "remote",
      checkpoint: null,
    }),
  };
}

async function readSharedProviderCooldown(
  deps: WebUiActivationPreparationDeps,
): Promise<{ active: boolean; cooldownUntil: string | null }> {
  const peeked = deps.readProviderCooldown ? null : peekThinGeminiCooldownSnapshot();
  if (peeked) {
    return {
      active: peeked.active,
      cooldownUntil: peeked.active ? peeked.cooldownUntil : null,
    };
  }
  try {
    const read = await (deps.readProviderCooldown ?? readLocalizationProviderCooldown)();
    return {
      active: read.active,
      cooldownUntil: read.active ? read.cooldownUntil : null,
    };
  } catch (error) {
    if (deps.readProviderCooldown) {
      throw error;
    }
    return { active: false, cooldownUntil: null };
  }
}

export async function listJobsNeedingWebUiActivationResume(): Promise<
  readonly WebUiActivationCheckpointRecord[]
> {
  return listIncompleteWebUiActivationCheckpoints();
}

export { TranslationProviderError };
