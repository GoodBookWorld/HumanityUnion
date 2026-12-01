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
import type { StagingWarmDiscoveryDeps } from "./content-translation-staging-warm-backfill.js";
import {
  auditPublicLocalizationCorpus,
  discoverPublicLocalizationCorpus,
  uniquePresentationsRequiringWork,
  type PublicLocalizationCorpusAudit,
} from "./public-localization-corpus.js";
import { runPublicLocalizationReconciliation } from "./public-localization-reconciliation.js";
import { runPublicLocalizationResidualRetry } from "./public-localization-residual-retry.js";
import { isContentTranslationFrozen } from "./translation.config.js";

export const ADMIN_CONTENT_TRANSLATION_RECOVERY_BATCH = 25;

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
}

export interface AdminContentTranslationUpdateResult extends AdminContentTranslationCheckResult {
  readonly queued: number;
  readonly deduped: number;
  readonly enqueueFailed: number;
  readonly completed: number;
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

function summarize(input: {
  readonly frozen: boolean;
  readonly scope: ResolvedScope;
  readonly audit: PublicLocalizationCorpusAudit | null;
  readonly candidatesDiscovered: number;
  readonly countsArePartial: boolean;
}): AdminContentTranslationCheckResult {
  const classification = emptyClassification();
  if (input.audit) {
    for (const item of input.audit.workItems) {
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
    for (const row of input.audit.byLocale) {
      classification.current += row.CURRENT_TARGET_TRANSLATION_IDENTITIES;
    }
  }

  const eligibleRecoveryRecords = input.audit
    ? uniquePresentationsRequiringWork(input.audit.workItems).length
    : 0;

  return {
    frozen: input.frozen,
    scope: {
      locales: input.scope.locales,
      sourceKinds: input.scope.kinds,
    },
    availableLocales: input.scope.availableLocales,
    availableSourceKinds: input.scope.availableSourceKinds,
    countsArePartial: input.countsArePartial,
    checkedRecords: input.audit?.candidates.length ?? 0,
    discoveredRecords: input.candidatesDiscovered,
    classification,
    eligibleRecoveryRecords,
  };
}

async function inspectScope(input: {
  readonly scope: ResolvedScope;
  readonly deps?: StagingWarmDiscoveryDeps;
}): Promise<AdminContentTranslationCheckResult> {
  const frozen = isContentTranslationFrozen();
  if (input.scope.locales.length === 0) {
    return summarize({
      frozen,
      scope: input.scope,
      audit: null,
      candidatesDiscovered: 0,
      countsArePartial: false,
    });
  }

  const discovery = await discoverPublicLocalizationCorpus({
    kinds: input.scope.kinds,
    deps: input.deps,
    maxCandidates: ADMIN_CONTENT_TRANSLATION_RECOVERY_BATCH,
  });
  const audit = await auditPublicLocalizationCorpus({
    kinds: input.scope.kinds,
    deps: input.deps,
    targetLocales: input.scope.locales,
    discovery,
  });
  return summarize({
    frozen,
    scope: input.scope,
    audit,
    candidatesDiscovered: discovery.candidatesDiscovered,
    countsArePartial:
      discovery.discoveryStatus === "PARTIAL" ||
      discovery.candidatesDiscovered > discovery.candidates.length,
  });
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
    const inspected = await inspectScope({ scope, deps: input.deps });
    if (inspected.frozen || scope.locales.length === 0) {
      return {
        ...inspected,
        queued: 0,
        deduped: 0,
        enqueueFailed: 0,
        completed: 0,
      };
    }

    const reconciliation = await runPublicLocalizationReconciliation({
      execute: true,
      kinds: scope.kinds,
      deps: input.deps,
      targetLocales: scope.locales,
      maxCandidates: ADMIN_CONTENT_TRANSLATION_RECOVERY_BATCH,
    });
    const residual = await runPublicLocalizationResidualRetry({
      execute: true,
      kinds: scope.kinds,
      deps: input.deps,
      targetLocales: scope.locales,
      maxPresentations: ADMIN_CONTENT_TRANSLATION_RECOVERY_BATCH,
      maxCandidates: ADMIN_CONTENT_TRANSLATION_RECOVERY_BATCH,
    });

    return {
      ...inspected,
      queued: reconciliation.presentationsScheduled + residual.presentationsScheduled,
      deduped: reconciliation.presentationsDeduped + residual.presentationsDeduped,
      enqueueFailed: reconciliation.presentationsFailed + residual.presentationsFailed,
      completed: 0,
    };
  } finally {
    release();
  }
}
