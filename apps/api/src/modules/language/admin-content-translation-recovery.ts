/**
 * Administrator-requested content translation check and recovery.
 *
 * Check is read-only. Update enqueues the existing warm through
 * runPublicLocalizationReconciliation and runPublicLocalizationResidualRetry.
 * Publication, warm completion, PLP completion, and API boot do not call this.
 */

import type { LanguageCode } from "@hu/types";

import { AdministrationValidationError } from "../administration/administration.errors.js";
import { listAdminLanguages } from "./language-registry/language-registry.service.js";
import { listLanguageRegistry } from "./language-registry/language-registry.repository.js";
import {
  CONTENT_TRANSLATION_RECOVERY_SOURCE_KINDS,
  type StagingWarmSourceKind,
} from "./content-translation-staging-warm-operator-scope.js";
import type {
  StagingWarmCandidate,
  StagingWarmDiscoveryDeps,
} from "./content-translation-staging-warm-backfill.js";
import {
  auditPublicLocalizationCorpus,
  discoverPublicLocalizationCorpus,
  uniquePresentationsRequiringWork,
  type PublicLocalizationCorpusAudit,
} from "./public-localization-corpus.js";
import { resolveContentTranslationWarmOutboxDisposition } from "./content-translation-warm-enqueue.js";
import { runPublicLocalizationReconciliation } from "./public-localization-reconciliation.js";
import { runPublicLocalizationResidualRetry } from "./public-localization-residual-retry.js";
import { isContentTranslationFrozen } from "./translation.config.js";

export const ADMIN_CONTENT_TRANSLATION_RECOVERY_BATCH = 25;

/**
 * One authorized update continues through the selected scope in batches.
 * Twenty passes cover 500 eligible records. A later authorized update
 * continues at the next records that are still missing, stale, invalid, or failed.
 */
export const ADMIN_CONTENT_TRANSLATION_RECOVERY_PASS_LIMIT = 20;

const PENDING_STATES = new Set(["QUEUED", "PROCESSING", "RETRYING", "PENDING"]);

export class AdminContentTranslationRecoveryBusyError extends Error {
  constructor() {
    super(
      "A content translation recovery operation is already running for an overlapping scope.",
    );
    this.name = "AdminContentTranslationRecoveryBusyError";
  }
}

export interface AdminContentTranslationClassification {
  readonly current: number;
  readonly missing: number;
  readonly stale: number;
  readonly invalid: number;
  readonly failed: number;
  readonly pending: number;
}

export interface AdminContentTranslationScope {
  readonly locales: readonly string[];
  readonly sourceKinds: readonly string[];
}

export interface AdminContentTranslationCheckResult {
  readonly frozen: boolean;
  readonly scope: AdminContentTranslationScope;
  readonly availableLocales: readonly string[];
  readonly availableSourceKinds: readonly string[];
  readonly countsArePartial: boolean;
  readonly checkedRecords: number;
  readonly discoveredRecords: number;
  readonly classification: AdminContentTranslationClassification;
  readonly eligibleRecoveryRecords: number;
  readonly workRemains: boolean;
}

export interface AdminContentTranslationUpdateResult extends AdminContentTranslationCheckResult {
  readonly queued: number;
  readonly deduped: number;
  readonly enqueueFailed: number;
  readonly completed: number;
  readonly passes: number;
}

export interface AdminContentTranslationRecoveryOptions {
  readonly frozen: boolean;
  readonly availableLocales: readonly string[];
  readonly availableSourceKinds: readonly string[];
}

interface ResolvedScope {
  readonly locales: readonly LanguageCode[];
  readonly kinds: readonly StagingWarmSourceKind[];
  readonly availableLocales: readonly string[];
  readonly availableSourceKinds: readonly string[];
}

interface RunningScope {
  readonly locales: readonly string[];
  readonly kinds: readonly string[];
}

const runningScopes: RunningScope[] = [];

export function resetAdminContentTranslationRecoveryForTests(): void {
  runningScopes.length = 0;
}

function emptyClassification(): {
  current: number;
  missing: number;
  stale: number;
  invalid: number;
  failed: number;
  pending: number;
} {
  return {
    current: 0,
    missing: 0,
    stale: 0,
    invalid: 0,
    failed: 0,
    pending: 0,
  };
}

function overlaps(left: RunningScope, right: RunningScope): boolean {
  const localeOverlap = left.locales.some((locale) => right.locales.includes(locale));
  const kindOverlap = left.kinds.some((kind) => right.kinds.includes(kind));
  return localeOverlap && kindOverlap;
}

function acquireScope(scope: RunningScope): () => void {
  if (runningScopes.some((running) => overlaps(running, scope))) {
    throw new AdminContentTranslationRecoveryBusyError();
  }
  runningScopes.push(scope);
  return () => {
    const index = runningScopes.indexOf(scope);
    if (index >= 0) {
      runningScopes.splice(index, 1);
    }
  };
}

async function resolveScope(input: {
  readonly locale?: string | null;
  readonly sourceKind?: string | null;
}): Promise<ResolvedScope> {
  const records = await listLanguageRegistry();
  const availableLocales = records
    .filter(
      (record) =>
        record.enabled === true &&
        record.contentTranslationEnabled === true &&
        record.locale.trim().toLowerCase() !== "en",
    )
    .map((record) => record.locale.trim())
    .filter((locale) => locale.length > 0)
    .sort((left, right) => left.localeCompare(right));
  const availableSourceKinds = [...CONTENT_TRANSLATION_RECOVERY_SOURCE_KINDS];
  const localeRaw = input.locale?.trim() || "all";
  const kindRaw = input.sourceKind?.trim() || "all";

  let locales: LanguageCode[];
  if (localeRaw === "all") {
    locales = [...availableLocales] as LanguageCode[];
  } else if (!availableLocales.includes(localeRaw)) {
    throw new AdministrationValidationError(
      "Selected language is not eligible for content translation.",
    );
  } else {
    locales = [localeRaw as LanguageCode];
  }

  let kinds: StagingWarmSourceKind[];
  if (kindRaw === "all") {
    kinds = [...CONTENT_TRANSLATION_RECOVERY_SOURCE_KINDS];
  } else if (!(availableSourceKinds as readonly string[]).includes(kindRaw)) {
    throw new AdministrationValidationError(
      "Selected content type is not a registered public content type.",
    );
  } else {
    kinds = [kindRaw as StagingWarmSourceKind];
  }

  return {
    locales,
    kinds,
    availableLocales,
    availableSourceKinds,
  };
}

interface EligibleBatch {
  readonly discovery: Awaited<ReturnType<typeof discoverPublicLocalizationCorpus>>;
  readonly eligible: readonly StagingWarmCandidate[];
  readonly candidatesDiscovered: number;
  readonly checkedRecords: number;
  readonly countsArePartial: boolean;
  readonly workRemains: boolean;
  readonly classification: ReturnType<typeof emptyClassification>;
}

/**
 * HU-LOC-ADMIN-01 — these counters follow stored translation state only.
 * An existing invalid row is counted as invalid before the warm outbox is
 * read, so a pending or failed ContentTranslationWarmRequested attempt does
 * not increase Pending or Failed. Eligible recovery separately hides a source
 * while its latest attempt is pending. Eligible 0 with an unchanged invalid
 * count is not evidence that those rows became valid.
 */
function addAuditClassification(
  classification: ReturnType<typeof emptyClassification>,
  audit: PublicLocalizationCorpusAudit,
): void {
  for (const item of audit.workItems) {
    if (item.state === "STALE") {
      classification.stale += 1;
    } else if (item.state === "INVALID") {
      classification.invalid += 1;
    } else if (item.state === "FAILED") {
      classification.failed += 1;
    } else if (PENDING_STATES.has(item.state)) {
      classification.pending += 1;
    } else {
      classification.missing += 1;
    }
  }
  for (const row of audit.byLocale) {
    classification.current += row.CURRENT_TARGET_TRANSLATION_IDENTITIES;
  }
}

/**
 * Walk the selected scope from the start and keep the next records that
 * still need recovery. Current and already pending records do not consume
 * the batch, so a later request continues instead of repeating them.
 */
async function selectNextEligibleBatch(input: {
  readonly scope: ResolvedScope;
  readonly deps?: StagingWarmDiscoveryDeps;
}): Promise<EligibleBatch> {
  const discovery = await discoverPublicLocalizationCorpus({
    kinds: input.scope.kinds,
    deps: input.deps,
  });
  const eligible: StagingWarmCandidate[] = [];
  let checkedRecords = 0;
  let workRemains = false;
  const classification = emptyClassification();

  for (
    let index = 0;
    index < discovery.candidates.length && eligible.length < ADMIN_CONTENT_TRANSLATION_RECOVERY_BATCH;
    index += ADMIN_CONTENT_TRANSLATION_RECOVERY_BATCH
  ) {
    const slice = discovery.candidates.slice(
      index,
      index + ADMIN_CONTENT_TRANSLATION_RECOVERY_BATCH,
    );
    const window = {
      ...discovery,
      candidates: slice,
    };
    const audit = await auditPublicLocalizationCorpus({
      kinds: input.scope.kinds,
      deps: input.deps,
      targetLocales: input.scope.locales,
      discovery: window,
    });
    checkedRecords += slice.length;
    addAuditClassification(classification, audit);
    const needy = uniquePresentationsRequiringWork(audit.workItems);
    for (const candidate of needy) {
      const disposition = await resolveContentTranslationWarmOutboxDisposition({
        sourceKind: candidate.sourceKind,
        sourceRecordId: candidate.sourceRecordId,
      });
      // HU-LOC-ADMIN-01 — pending outbox attempts are omitted here, while the
      // invalid counter above still includes their stored rows.
      if (disposition === "pending") {
        continue;
      }
      if (eligible.length >= ADMIN_CONTENT_TRANSLATION_RECOVERY_BATCH) {
        workRemains = true;
        break;
      }
      eligible.push(candidate);
    }
    if (eligible.length >= ADMIN_CONTENT_TRANSLATION_RECOVERY_BATCH) {
      if (index + ADMIN_CONTENT_TRANSLATION_RECOVERY_BATCH < discovery.candidates.length) {
        workRemains = true;
      }
      break;
    }
  }

  const partialDiscovery = discovery.discoveryStatus === "PARTIAL";
  return {
    discovery,
    eligible,
    candidatesDiscovered: discovery.candidatesDiscovered,
    checkedRecords,
    countsArePartial: partialDiscovery || workRemains,
    workRemains: partialDiscovery || workRemains,
    classification,
  };
}

function batchResult(input: {
  readonly frozen: boolean;
  readonly scope: ResolvedScope;
  readonly batch: EligibleBatch | null;
}): AdminContentTranslationCheckResult {
  return {
    frozen: input.frozen,
    scope: {
      locales: input.scope.locales,
      sourceKinds: input.scope.kinds,
    },
    availableLocales: input.scope.availableLocales,
    availableSourceKinds: input.scope.availableSourceKinds,
    countsArePartial: input.batch?.countsArePartial ?? false,
    checkedRecords: input.batch?.checkedRecords ?? 0,
    discoveredRecords: input.batch?.candidatesDiscovered ?? 0,
    classification: input.batch?.classification ?? emptyClassification(),
    eligibleRecoveryRecords: input.batch?.eligible.length ?? 0,
    workRemains: input.batch?.workRemains ?? false,
  };
}

async function inspectScope(input: {
  readonly scope: ResolvedScope;
  readonly deps?: StagingWarmDiscoveryDeps;
}): Promise<AdminContentTranslationCheckResult> {
  const frozen = isContentTranslationFrozen();
  if (input.scope.locales.length === 0) {
    return batchResult({ frozen, scope: input.scope, batch: null });
  }
  const batch = await selectNextEligibleBatch(input);
  return batchResult({ frozen, scope: input.scope, batch });
}

export async function getAdminContentTranslationRecoveryOptions(input: {
  readonly actorUserId: string;
}): Promise<AdminContentTranslationRecoveryOptions> {
  await listAdminLanguages({ actorUserId: input.actorUserId });
  const scope = await resolveScope({});
  return {
    frozen: isContentTranslationFrozen(),
    availableLocales: scope.availableLocales,
    availableSourceKinds: scope.availableSourceKinds,
  };
}

export async function checkAdminContentTranslations(input: {
  readonly actorUserId: string;
  readonly locale?: string | null;
  readonly sourceKind?: string | null;
  readonly deps?: StagingWarmDiscoveryDeps;
}): Promise<AdminContentTranslationCheckResult> {
  await listAdminLanguages({ actorUserId: input.actorUserId });
  const scope = await resolveScope(input);
  return inspectScope({ scope, deps: input.deps });
}

export async function updateAdminContentTranslations(input: {
  readonly actorUserId: string;
  readonly locale?: string | null;
  readonly sourceKind?: string | null;
  readonly deps?: StagingWarmDiscoveryDeps;
}): Promise<AdminContentTranslationUpdateResult> {
  await listAdminLanguages({ actorUserId: input.actorUserId });
  const scope = await resolveScope(input);
  const release = acquireScope({ locales: scope.locales, kinds: scope.kinds });
  try {
    let queued = 0;
    let deduped = 0;
    let enqueueFailed = 0;
    let passes = 0;
    let reported: AdminContentTranslationCheckResult | null = null;
    let workRemains = false;

    if (!isContentTranslationFrozen() && scope.locales.length > 0) {
      while (passes < ADMIN_CONTENT_TRANSLATION_RECOVERY_PASS_LIMIT) {
        if (isContentTranslationFrozen()) {
          break;
        }
        const batch = await selectNextEligibleBatch({ scope, deps: input.deps });
        if (passes === 0) {
          reported = batchResult({
            frozen: false,
            scope,
            batch,
          });
        }
        if (batch.eligible.length === 0) {
          workRemains = false;
          break;
        }
        const scopedDiscovery = {
          ...batch.discovery,
          candidates: batch.eligible,
        };
        const reconciliation = await runPublicLocalizationReconciliation({
          execute: true,
          kinds: scope.kinds,
          deps: input.deps,
          targetLocales: scope.locales,
          discovery: scopedDiscovery,
        });
        const residual = await runPublicLocalizationResidualRetry({
          execute: true,
          kinds: scope.kinds,
          deps: input.deps,
          targetLocales: scope.locales,
          maxPresentations: ADMIN_CONTENT_TRANSLATION_RECOVERY_BATCH,
          discovery: scopedDiscovery,
        });
        queued += reconciliation.presentationsScheduled + residual.presentationsScheduled;
        deduped += reconciliation.presentationsDeduped + residual.presentationsDeduped;
        enqueueFailed += reconciliation.presentationsFailed + residual.presentationsFailed;
        passes += 1;
        workRemains = batch.workRemains;
        const progressed =
          reconciliation.presentationsScheduled +
            reconciliation.presentationsDeduped +
            residual.presentationsScheduled +
            residual.presentationsDeduped >
          0;
        if (!workRemains || !progressed) {
          break;
        }
      }
    }

    const inspected =
      reported ??
      (await inspectScope({ scope, deps: input.deps }));
    return {
      ...inspected,
      frozen: isContentTranslationFrozen(),
      workRemains,
      queued,
      deduped,
      enqueueFailed,
      completed: 0,
      passes,
    };
  } finally {
    release();
  }
}
