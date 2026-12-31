import {
  normalizeLanguageRegistryLocaleKey,
  type LanguageRegistryRecord,
  type LocalizationLanguagePlan,
  type LocalizationRuntimeDiscoveryCounts,
  type LocalizationSynchronizationIssue,
  type LocalizationSynchronizationPlan,
} from "@hu/types";

import { AdministrationValidationError } from "../administration/administration.errors.js";
import {
  inspectLocalizationCatalogWriteGate,
  readLocalizationCatalogWriteMode,
  type LocalizationCatalogWriteGateDependencies,
} from "../web-ui-message-packs/localization-catalog-write-gate.js";
import {
  catalogParityDiscrepancies,
  observeCatalogLeaves,
  readCatalogInputs,
  readPackagedCatalog,
} from "../web-ui-message-packs/observe-web-ui-synchronization.js";
import { summarizeLocalizationBulkReview } from "../web-ui-message-packs/localization-bulk-review.js";
import { planReviewedWebUiPublication } from "../web-ui-message-packs/plan-reviewed-web-ui-publication.js";
import {
  observeLocaleTranslationReview,
  readTranslationReviewContext,
  summarizeTranslationReviewBatches,
  translationReviewDigest,
  type ObservedTranslationReview,
  type TranslationReviewContext,
} from "../web-ui-message-packs/plan-translation-review.js";
import {
  discoverRuntimeTranslationReviews,
  mergeFrozenRuntimeReviews,
  runtimeDiscoveryHistory,
} from "../web-ui-message-packs/runtime-translation-discovery.js";
import type { TranslationReviewEvidenceBatch } from "../web-ui-message-packs/translation-review-evidence.js";
import {
  readWebUiDiscoveryBaseline,
  type WebUiDiscoveryBaseline,
} from "../web-ui-message-packs/web-ui-discovery-baseline.js";
import { getPublishedWebUiMessagePackByLocale } from "../web-ui-message-packs/web-ui-message-pack.repository.js";
import { assessMediaCarouselPlpPresenceForLocale } from "./assess-media-carousel-plp-presence.js";
import { measureBoundedPwaCivicCoverage } from "./language-localization-activation/bounded-pwa-civic-coverage.js";
import { getLatestLanguageActivationJobByLocale } from "./language-localization-activation/language-activation-job.repository.js";
import { LanguageRegistryNotFoundError } from "./language-registry/language-registry.errors.js";
import { listAdminPersistedLanguagesForDiagnostics } from "./language-registry/language-registry.service.js";
import { measureLiveActivationCtCoverage } from "./live-residual-ct-coverage.js";
import { observeMediaEditorialPresentation } from "./media-hu-localization-integrity.js";
import { listPlpAutoBuildWorkForLocale } from "./published-localized-presentation/universal/plp-auto-build-work.repository.js";
import { listPersistedTerminologyConcepts } from "./terminology-glossary/terminology-glossary.repository.js";
import { formatProviderTerminologyContext } from "./terminology-glossary/terminology-glossary.provider-context.js";
import { HUMANITY_UNION_TRANSLATION_TERMINOLOGY } from "./hu-terminology-glossary.js";
import { buildWebUiDraftTerminologyContext } from "../web-ui-message-packs/web-ui-draft-builder.js";
import {
  inspectWebUiPreparation,
  reportWebUiPreparation,
  type WebUiPreparationDependencies,
  type WebUiPreparationScope,
} from "../web-ui-message-packs/web-ui-preparation.js";
import type {
  WebUiMissingPreparation,
  WebUiPreparedOutput,
} from "../web-ui-message-packs/web-ui-preparation-contract.js";
import { isContentTranslationFrozen } from "./translation.config.js";

function measurePlannerCoverage({ locale }: { readonly locale: string }) {
  return measureBoundedPwaCivicCoverage({
    locale,
    deps: {
      // The planner already checked the persisted Registry record and freeze.
      // Do not invoke lazy Registry/glossary seeders through the retry preflight.
      measureLiveCt: async ({ locale: candidate }) =>
        measureLiveActivationCtCoverage({
          locale: candidate,
          persistedEvidence: {
            localeEligible: true,
            concepts: await listPersistedTerminologyConcepts(),
          },
        }),
      classifyMediaEditorial: async (target) =>
        (await observeMediaEditorialPresentation(target)).status,
      assessMediaCarousel: (input) =>
        assessMediaCarouselPlpPresenceForLocale({ ...input, failOnReadError: true }),
    },
  });
}

async function observePlpJobs(locale: string) {
  const rows = await listPlpAutoBuildWorkForLocale({ locale, limit: 50 });
  return {
    sampled: rows.length,
    pending: rows.filter((row) => row.status === "pending").length,
    running: rows.filter((row) => row.status === "running").length,
    failed: rows.filter((row) => row.status === "failed").length,
  };
}

const readers = {
  listLanguages: listAdminPersistedLanguagesForDiagnostics,
  catalogInputs: readCatalogInputs,
  packaged: readPackagedCatalog,
  published: getPublishedWebUiMessagePackByLocale,
  activation: getLatestLanguageActivationJobByLocale,
  measureCoverage: measurePlannerCoverage,
  plpJobs: observePlpJobs,
  isFrozen: isContentTranslationFrozen,
};

async function observe<T>(read: () => Promise<T>): Promise<{ ok: true; value: T } | { ok: false }> {
  try {
    return { ok: true, value: await read() };
  } catch {
    return { ok: false };
  }
}

type IssueInput = Omit<
  LocalizationSynchronizationIssue,
  | "locale"
  | "sourceRevision"
  | "publishedRevision"
  | "keyCount"
  | "futureAutomationEligible"
  | "translationGeneration"
  | "requiresAdministrator"
  | "requiresDeployment"
  | "resource"
> &
  Partial<
    Pick<
      LocalizationSynchronizationIssue,
      | "keyCount"
      | "futureAutomationEligible"
      | "translationGeneration"
      | "requiresAdministrator"
      | "requiresDeployment"
      | "resource"
    >
  >;

async function planLanguage(input: {
  readonly record: LanguageRegistryRecord;
  readonly catalogInputs: ReturnType<typeof readCatalogInputs>;
  readonly reviewContext: TranslationReviewContext;
  readonly measureContent: boolean;
  readonly contentFrozen: boolean;
  readonly deps: SynchronizationDependencies;
  readonly writeMode: ReturnType<typeof readLocalizationCatalogWriteMode>;
  readonly runtimeBaseline: WebUiDiscoveryBaseline | null;
  readonly mergeRuntime: typeof mergeFrozenRuntimeReviews;
  readonly outputs: readonly WebUiPreparedOutput[];
}): Promise<{
  language: LocalizationLanguagePlan;
  review: ObservedTranslationReview[];
  context: TranslationReviewContext;
  discoveryCounts?: LocalizationRuntimeDiscoveryCounts;
  missing?: readonly WebUiMissingPreparation[];
  writeEpoch?: number;
}> {
  const { record, deps, catalogInputs, reviewContext, measureContent, contentFrozen } = input;
  const { locale } = record;
  const { source, parity, englishPackage } = catalogInputs;
  const localeKey = normalizeLanguageRegistryLocaleKey(locale);
  const canonicalEnglish = localeKey === "en";
  const packaged = canonicalEnglish ? englishPackage : deps.packaged(locale);
  const [pack, activationRead] = await Promise.all([
    observe(async () => {
      if (canonicalEnglish) return null;
      const record = await deps.published(locale);
      if (
        record &&
        (normalizeLanguageRegistryLocaleKey(record.locale) !== localeKey ||
          !Number.isSafeInteger(record.revision) ||
          record.revision < 1 ||
          !record.messages ||
          typeof record.messages !== "object" ||
          Array.isArray(record.messages))
      ) {
        throw new Error("Unusable published catalog record.");
      }
      return record;
    }),
    observe(() => (canonicalEnglish ? Promise.resolve(null) : deps.activation(locale))),
  ]);
  const published = pack.ok ? pack.value : null;
  const job = activationRead.ok ? activationRead.value : null;
  const activationStatus = activationRead.ok ? (job?.status ?? null) : "unavailable";
  const writeGate = canonicalEnglish ? null
    : await inspectLocalizationCatalogWriteGate(input.writeMode, locale, activationStatus, deps);
  const target = {
    languageId: record.languageId,
    locale,
    catalogs: catalogInputs,
    packaged: packaged.messages,
    published,
    activation: writeGate ? writeGate.plannerActivation : activationStatus,
    writeBlockedReason: writeGate?.blocker,
    writeEpoch: writeGate?.epoch,
  };
  const staticReview = canonicalEnglish ? [] : observeLocaleTranslationReview(reviewContext, target);
  const discover = !canonicalEnglish && !reviewContext.unavailable && input.runtimeBaseline?.status === "ready";
  const runtime = discover
    ? await observe(() => input.mergeRuntime(reviewContext, target, staticReview))
    : null;
  const frozenContext = runtime?.ok ? runtime.value : reviewContext;
  const frozenReview = runtime?.ok ? observeLocaleTranslationReview(frozenContext, target) : staticReview;
  const prepared = canonicalEnglish
    ? null
    : planReviewedWebUiPublication(target, frozenContext, frozenReview, writeGate?.epoch);
  const discoveries = runtime?.ok && input.runtimeBaseline
    ? discoverRuntimeTranslationReviews(
        target,
        runtimeDiscoveryHistory(input.runtimeBaseline),
        frozenReview,
        new Set(prepared?.operations.map(({ path }) => path)),
        packaged.status === "unavailable" ? [] : input.outputs,
      )
    : null;
  const context = discoveries
    ? { ...frozenContext, batches: [...frozenContext.batches, ...discoveries.batches] }
    : frozenContext;
  const review = discoveries?.batches.length
    ? [...frozenReview, ...observeLocaleTranslationReview({ ...context, batches: discoveries.batches }, target)]
    : frozenReview;
  const issues: LocalizationSynchronizationIssue[] = [];
  function issue(fields: IssueInput) {
    issues.push({
      locale,
      sourceRevision: source.revision,
      publishedRevision: published?.revision ?? null,
      keyCount: null,
      resource: "ui_catalog",
      futureAutomationEligible: false,
      translationGeneration: "not_required",
      requiresAdministrator: true,
      requiresDeployment: false,
      ...fields,
    });
  }
  if (runtime && !runtime.ok) {
    issue({
      type: "published_catalog_unavailable",
      reason: "Frozen translation reviews could not be checked for this language.",
      operation: "retry_diagnostics",
      nextAction: "Refresh synchronization status before approving or applying runtime reviews for this language.",
    });
  }

  const drift = catalogParityDiscrepancies(parity, locale);
  if (drift.length > 0) {
    const keys = [...new Set(drift.map((item) => item.path))];
    issue({
      type: "catalog_parity_mismatch",
      reason: "WEB source and API-packaged catalog assets disagree in this checkout.",
      operation: "synchronize_catalogs_and_deploy",
      nextAction:
        "Copy the source catalogs into the API package, run release parity validation, and deploy matching artifacts.",
      keyCount: keys.includes("") ? null : keys.length,
      sampleKeys: keys.filter(Boolean).slice(0, 8),
      requiresDeployment: true,
    });
  }
  if (source.basis === "unavailable") {
    issue({
      type: "source_unavailable",
      reason:
        "No usable English source was available, so key coverage and freshness cannot be measured.",
      operation: "check_source",
      nextAction: "Check the English source and API packaging before reviewing translations.",
      translationGeneration: "unknown",
    });
  }
  if (packaged.status !== "available") {
    issue({
      type: "packaged_catalog_unavailable",
      reason:
        packaged.status === "missing"
          ? "No packaged catalog was found for this locale. A runtime-managed locale may not have one."
          : "The packaged catalog could not be read unambiguously.",
      operation: "check_packaged_catalog",
      nextAction:
        "Check whether this locale is package-backed before planning publication from packaged values.",
      translationGeneration: "unknown",
    });
  }
  if (!pack.ok) {
    issue({
      type: "published_catalog_unavailable",
      reason: "The published catalog could not be read. Its absence and key counts are not known.",
      operation: "retry_diagnostics",
      nextAction: "Check again, then inspect catalog storage if the lookup still fails.",
    });
  } else if (!canonicalEnglish && !published) {
    issue({
      type: "published_catalog_missing",
      reason:
        "There is no published message pack. A bundled fallback or a draft is not a publication.",
      operation: "review_first_publication",
      nextAction:
        "Use the existing catalog tools to review first publication; selected updates require a published pack.",
      translationGeneration: "unknown",
    });
  }

  let counts: LocalizationLanguagePlan["catalog"]["counts"] = null;
  if (source.revision && published) {
    const groups = observeCatalogLeaves({
      source,
      published,
      packaged: packaged.messages,
      verifiedInsertions: new Set(prepared?.operations
        .filter(({ operation }) => operation === "insert").map(({ path }) => path)),
      canConsiderPackagedUpdates:
        drift.length === 0 &&
        englishPackage.status === "available" &&
        (source.basis === "api_packaged_english" || parity != null),
    });
    counts = {
      required: source.leaves.length,
      current: groups.current.count,
      missing:
        groups.missing.count + groups.packagedCandidates.count + groups.verifiedInsertions.count,
      stale: groups.stale.count,
      unverified: groups.unverified.count,
      invalid: groups.invalid.count,
      packagedCandidates: groups.packagedCandidates.count,
      readyToPublish:
        groups.verifiedInsertions.count > 0 || groups.packagedCandidates.count === 0
          ? groups.verifiedInsertions.count
          : null,
    };
    const leafIssues = {
      missing: {
        type: "missing_translations",
        reason: "Required keys are absent and have no eligible packaged insertion.",
        operation: "prepare_translations",
        nextAction:
          "Review the missing keys and reuse or prepare valid translations before publishing.",
        translationGeneration: "may_be_required",
      },
      stale: {
        type: "stale_translations",
        reason: "Recorded English source fingerprints differ from the observed English source.",
        operation: "review_translation_evidence",
        nextAction:
          "Review the source change and any manual corrections before replacing or re-approving a value.",
        translationGeneration: "may_be_required",
      },
      unverified: {
        type: "unverified_translations",
        reason:
          "Values are present, but there is no recognized source-version evidence for freshness.",
        operation: "review_translation_evidence",
        nextAction:
          "Review against the current source; do not overwrite or mark current without evidence.",
        translationGeneration: "unknown",
      },
      invalid: {
        type: "invalid_translations",
        reason: "Published values are empty or do not satisfy the catalog structure.",
        operation: "review_invalid_values",
        nextAction: "Review the existing value and correct its text or message structure.",
        translationGeneration: "may_be_required",
      },
      packagedCandidates: {
        type: "prepared_unpublished",
        reason:
          "Missing published keys have packaged candidates for selected preview, but preparation against the current source is not verified.",
        operation: "publish_selected_keys",
        nextAction:
          discoveries
            ? "Review the packaged candidates in Localization Center and approve only verified wording."
            : "Verify the candidate values against the current English source, then use Preview selected translations and apply only approved values.",
        translationGeneration: "unknown",
      },
      verifiedInsertions: {
        type: "verified_prepared_unpublished",
        reason: "Verified prepared translations are missing from the published catalog.",
        operation: "publish_selected_keys",
        nextAction: "Publish the prepared translations for this language in Localization Center.",
        futureAutomationEligible: true,
        translationGeneration: "not_required",
      },
    } satisfies Record<string, IssueInput>;
    for (const key of Object.keys(leafIssues) as (keyof typeof leafIssues)[]) {
      const { count, sample } = groups[key];
      if (count) issue({ ...leafIssues[key], keyCount: count, sampleKeys: sample });
    }
  } else if (canonicalEnglish && source.revision) {
    counts = {
      required: source.leaves.length,
      current: source.leaves.length,
      missing: 0,
      stale: 0,
      unverified: 0,
      invalid: 0,
      packagedCandidates: 0,
      readyToPublish: 0,
    };
  }

  if (!activationRead.ok) {
    issue({
      type: "activation_unavailable",
      resource: "activation",
      reason: "The last persisted activation job could not be read.",
      operation: "retry_diagnostics",
      nextAction: "Check again or open Activation diagnostics.",
    });
  } else if (job && job.status !== "completed") {
    const running = job.status === "queued" || job.status === "running";
    issue({
      type: "activation_incomplete",
      resource: "activation",
      reason: `The last persisted activation job is ${job.status.replaceAll("_", " ")}.`,
      operation: running ? "wait_for_work" : "review_activation",
      nextAction: running
        ? "Wait for the existing activation job."
        : "Review Activation diagnostics and resolve the blocker before resuming.",
      requiresAdministrator: !running,
      translationGeneration: "unknown",
    });
  }

  const content = await observeContent();
  async function observeContent(): Promise<LocalizationLanguagePlan["content"]> {
    if (canonicalEnglish) return { status: "not_applicable", coverage: [] };
    if (!record.contentTranslationEnabled) return { status: "disabled", coverage: [] };
    if (contentFrozen) {
      issue({
        type: "content_frozen",
        resource: "content",
        reason: "Content Translation is frozen by configuration. UI catalog diagnostics still run.",
        operation: "review_content_configuration",
        nextAction:
          "Leave the freeze in place unless the administrator intends to resume content processing.",
      });
      return { status: "frozen", coverage: [] };
    }
    if (!measureContent) return { status: "not_checked", coverage: [] };
    const [result, queue] = await Promise.all([
      observe(() => deps.measureCoverage({ locale })),
      observe(() => deps.plpJobs(locale)),
    ]);
    const plpJobs = queue.ok ? queue.value : null;
    const coverage = (result.ok ? result.value.kindRows : []).map((row) => ({
      kind: row.kindId,
      owner:
        row.ownership === "CT_OWNED"
          ? ("content_translation" as const)
          : ("published_presentation" as const),
      counts: row.status === "measured" ? row.counts : null,
    }));
    const anyMeasured = coverage.some((row) => row.counts != null);
    const complete =
      result.ok &&
      anyMeasured &&
      result.value.coverage.coverageMeasurement === "complete" &&
      coverage.every((row) => row.counts != null && !row.counts.preflightBlocked);
    if (!complete) {
      issue({
        type: "content_coverage_incomplete",
        resource: "content",
        reason: anyMeasured
          ? "The civic readiness projection did not measure every kind in scope."
          : "No civic content coverage could be measured.",
        operation: "retry_diagnostics",
        nextAction: "Review existing readiness diagnostics for unmeasured categories.",
      });
    }
    if (!queue.ok)
      issue({
        type: "content_jobs_unavailable",
        resource: "published_presentation",
        reason: "Published Localized Presentation work could not be sampled for this locale.",
        operation: "retry_diagnostics",
        nextAction: "Check again or open the existing PLP queue diagnostics.",
      });
    for (const owner of ["content_translation", "published_presentation"] as const) {
      const rows = coverage.filter((row) => row.owner === owner);
      const queued =
        owner === "published_presentation" && plpJobs && plpJobs.pending + plpJobs.running > 0;
      const failed = owner === "published_presentation" && plpJobs && plpJobs.failed > 0;
      if (
        queued ||
        rows.some((row) => (row.counts?.pending ?? 0) > 0 || (row.counts?.activeWork ?? 0) > 0)
      )
        issue({
          type: "content_pending",
          resource: owner,
          reason: queued
            ? "The locale's PLP job sample includes pending or running work."
            : "The civic readiness projection reports pending work.",
          operation: "wait_for_work",
          nextAction: "Wait for existing work; a pending item is not a published result.",
          requiresAdministrator: false,
        });
      if (failed || rows.some((row) => (row.counts?.failed ?? 0) > 0))
        issue({
          type: "content_failed",
          resource: owner,
          reason: failed
            ? "The locale's PLP job sample includes failed work."
            : "The civic readiness projection reports failed work.",
          operation: "review_content_recovery",
          nextAction: "Inspect the existing recovery diagnostics for this content owner.",
          translationGeneration: "unknown",
        });
      if (
        rows.some(
          (row) => row.counts && row.counts.missing + row.counts.stale + row.counts.invalid > 0,
        )
      )
        issue({
          type: "content_coverage_gaps",
          resource: owner,
          reason: "Measured civic presentations are missing, stale, or invalid.",
          operation: "review_content_recovery",
          nextAction: "Review the affected categories and their owner-specific recovery rules.",
          translationGeneration: "unknown",
        });
    }
    return {
      status: complete ? "measured" : anyMeasured ? "partial" : "unavailable",
      coverage,
      plpJobs,
    };
  }

  const uncertain = new Set<LocalizationSynchronizationIssue["type"]>([
    "source_unavailable",
    "published_catalog_unavailable",
    "activation_unavailable",
    "unverified_translations",
    "content_coverage_incomplete",
    "content_jobs_unavailable",
  ]);
  const language: LocalizationLanguagePlan = {
    languageId: record.languageId,
    locale,
    englishName: record.englishName,
    health: issues.some((entry) => !uncertain.has(entry.type))
      ? "attention"
      : issues.length
        ? "undetermined"
        : "up_to_date",
    catalog: {
      publication: canonicalEnglish
        ? "canonical_source"
        : !pack.ok
          ? "unavailable"
          : published
            ? "published"
            : "missing",
      packaged: packaged.status,
      publishedRevision: published?.revision ?? null,
      publishedUpdatedAt: published?.updatedAt ?? null,
      counts,
      writeAvailability: writeGate?.status ?? { mode: "not_applicable", state: "not_applicable" },
      ...(prepared ? { preparedPublication: prepared.plan } : {}),
    },
    activation: {
      status: canonicalEnglish
        ? "not_applicable"
        : !activationRead.ok
          ? "unavailable"
          : (job?.status ?? "not_recorded"),
      updatedAt: job?.updatedAt ?? null,
      lastRecordedContentWork: job
        ? {
            ct: { pending: job.domains.ct.pending, failed: job.domains.ct.failed },
            plp: { pending: job.domains.plp.pending, failed: job.domains.plp.failed },
          }
        : null,
    },
    searchEnabled: record.searchEnabled === true,
    content,
    issues,
  };
  return {
    language, review, context,
    ...(discoveries ? {
      discoveryCounts: { ...discoveries.counts, ready: prepared?.plan.eligibleCount ?? 0 },
      missing: packaged.status !== "unavailable" && writeGate?.status.state === "available"
        ? discoveries.missing : [],
    } : {}),
    ...(writeGate?.epoch !== undefined ? { writeEpoch: writeGate.epoch } : {}),
  };
}

type SynchronizationInput = { readonly actorUserId: string; readonly contentLanguageId?: unknown };
type SynchronizationDependencies = typeof readers & LocalizationCatalogWriteGateDependencies & {
  readonly reviewContext?: typeof readTranslationReviewContext;
  readonly runtimeBaseline?: typeof readWebUiDiscoveryBaseline;
  readonly mergeRuntime?: typeof mergeFrozenRuntimeReviews;
  readonly preparation?: WebUiPreparationDependencies;
  readonly glossary?: typeof listPersistedTerminologyConcepts;
};

/** Admin-only observations; no seeding, status refresh, generation, or queue calls. */
export async function planLocalizationSynchronization(
  input: SynchronizationInput,
  deps: SynchronizationDependencies = readers,
): Promise<LocalizationSynchronizationPlan> {
  return (await inspectLocalizationSynchronization(input, deps)).plan;
}

/** Shares the authoritative missing-work enumeration with the explicit execution endpoint. */
export async function inspectLocalizationSynchronization(
  input: SynchronizationInput,
  deps: SynchronizationDependencies = readers,
): Promise<{ plan: LocalizationSynchronizationPlan; scope: WebUiPreparationScope | null }> {
  const active = (await deps.listLanguages(input.actorUserId)).filter((record) => record.enabled);
  if (
    input.contentLanguageId !== undefined &&
    (typeof input.contentLanguageId !== "string" || !input.contentLanguageId.trim())
  ) {
    throw new AdministrationValidationError(
      "Select one active language to check content coverage.",
    );
  }
  const selected =
    input.contentLanguageId == null
      ? active
      : active.filter((record) => record.languageId === input.contentLanguageId);
  if (input.contentLanguageId != null && selected.length === 0) {
    throw new LanguageRegistryNotFoundError("Active language not found.");
  }

  const catalogInputs = deps.catalogInputs();
  const { source, parity } = catalogInputs;
  const contentFrozen = deps.isFrozen();
  const writeMode = readLocalizationCatalogWriteMode(deps);
  const languages: LocalizationLanguagePlan[] = [];
  const observations: ObservedTranslationReview[] = [];
  // A scoped content check is not a second review overview.
  const reviewContext: TranslationReviewContext =
    input.contentLanguageId == null && (deps === readers || deps.reviewContext)
      ? await (deps.reviewContext ?? readTranslationReviewContext)()
      : { batches: [], approvals: new Map() };
  const runtimeBaseline = input.contentLanguageId == null && (deps === readers || deps.runtimeBaseline)
    ? await (deps.runtimeBaseline ?? readWebUiDiscoveryBaseline)()
    : null;
  const preparation = runtimeBaseline?.status === "ready" && !reviewContext.unavailable &&
    (deps === readers || deps.preparation)
    ? await inspectWebUiPreparation(deps.preparation) : null;
  const missingByLocale = new Map<string, readonly WebUiMissingPreparation[]>();
  const writeEpochsByLocale = new Map<string, number>();
  const reviewBatchIndex = new Map<string, TranslationReviewEvidenceBatch>(
    reviewContext.batches.map((batch) => [batch.id, batch]),
  );
  const approvals = new Map(reviewContext.approvals);
  const discoveryLanguages: NonNullable<LocalizationSynchronizationPlan["runtimeDiscovery"]>["languages"][number][] = [];
  // Small parallel batches; overview never loads the civic corpus.
  for (let index = 0; index < selected.length; index += 4) {
    const planned = await Promise.all(
      selected.slice(index, index + 4).map((record) =>
        planLanguage({
          record,
          catalogInputs,
          reviewContext,
          contentFrozen,
          deps,
          writeMode,
          measureContent: input.contentLanguageId != null,
          runtimeBaseline,
          mergeRuntime: deps.mergeRuntime ?? mergeFrozenRuntimeReviews,
          outputs: preparation?.ledger?.outputs ?? [],
        }),
      ),
    );
    for (const { language, review, context, discoveryCounts, missing, writeEpoch } of planned) {
      languages.push(language);
      observations.push(...review);
      for (const batch of context.batches) reviewBatchIndex.set(batch.id, batch);
      for (const [digest, approval] of context.approvals) approvals.set(digest, approval);
      if (discoveryCounts) discoveryLanguages.push({ locale: language.locale, counts: discoveryCounts });
      if (missing?.length) {
        missingByLocale.set(language.locale, missing);
        if (writeEpoch !== undefined) writeEpochsByLocale.set(language.locale, writeEpoch);
      }
    }
  }
  const reviewBatches = summarizeTranslationReviewBatches(
    { ...reviewContext, batches: [...reviewBatchIndex.values()], approvals },
    observations,
  );
  let scope: WebUiPreparationScope | null = null;
  if (preparation && runtimeBaseline?.catalogIdentity) {
    // Never seed the glossary on discovery. A failed read cannot authorize work.
    const glossary = missingByLocale.size > 0 && preparation.provider
      ? await observe(deps.glossary ?? listPersistedTerminologyConcepts)
      : null;
    scope = {
      catalogIdentity: runtimeBaseline.catalogIdentity,
      ...(writeEpochsByLocale.size > 0 && { catalogWriteEpochs: writeEpochsByLocale }),
      batches: glossary?.ok ? selected.flatMap((record) => {
        const items = missingByLocale.get(record.locale);
        if (!items) return [];
        const context = buildWebUiDraftTerminologyContext({
          locale: record.locale, englishName: record.englishName, nativeName: record.nativeName,
          textDirection: record.textDirection,
          glossary: formatProviderTerminologyContext(glossary.value, record.locale) ||
            HUMANITY_UNION_TRANSLATION_TERMINOLOGY,
        });
        if (Buffer.byteLength(context, "utf8") > 16_384) return [];
        return [{
          locale: record.locale, context, glossaryVersion: translationReviewDigest(context),
          items: [...items].sort((a, b) => a.path.localeCompare(b.path)),
        }];
      }).sort((a, b) => a.locale.localeCompare(b.locale)) : [],
    };
  }
  const geminiPreparation = scope && preparation
    ? reportWebUiPreparation(scope, preparation.ledger, preparation.provider, deps.preparation?.now())
      ?? (missingByLocale.size ? { status: "unavailable" as const } : undefined)
    : undefined;
  return { scope, plan: {
    checkedAt: new Date().toISOString(),
    health:
      parity?.ok === false || reviewBatches.some(({ state }) => state !== "completed") ||
      languages.some((language) => language.health === "attention")
        ? "attention"
        : reviewContext.unavailable || languages.length === 0 ||
          languages.some((language) => language.health === "undetermined")
          ? "undetermined"
          : "up_to_date",
    source: { basis: source.basis, revision: source.revision, scope: "public_and_participant" },
    parity: {
      checkout: !parity ? "unavailable" : parity.ok ? "match" : "mismatch",
      deployment: "unverified",
    },
    languages,
    ...(reviewBatches.length > 0 ? { reviewBatches } : {}),
    ...(reviewContext.unavailable ? { reviewUnavailable: reviewContext.unavailable } : {}),
    ...(runtimeBaseline ? {
      runtimeDiscovery: {
        baseline: runtimeBaseline.status,
        catalogIdentity: runtimeBaseline.catalogIdentity,
        languages: discoveryLanguages,
      },
    } : {}),
    ...(reviewBatches.length > 0 || discoveryLanguages.length > 0 ? {
      bulkReview: summarizeLocalizationBulkReview({
        batches: reviewBatches,
        ...(runtimeBaseline ? {
          discovery: {
            baseline: runtimeBaseline.status,
            catalogIdentity: runtimeBaseline.catalogIdentity,
            languages: discoveryLanguages,
          },
        } : {}),
      }),
    } : {}),
    ...(geminiPreparation ? { geminiPreparation } : {}),
  } };
}
