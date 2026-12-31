import type {
  LanguageActivationAdminView,
  LanguageLocalizationReadinessReport,
  LanguageRegistryAdmin,
  LanguageRegistryAdminListResponse,
  LanguageTextDirection,
  LanguageUiTranslationStatus,
  LanguageWebUiReadinessSlice,
  LocalizationActivationReconciliation,
  LocalizationContentStatus,
  LocalizationGeminiPricingSettings,
  LocalizationGeminiPricingUpdate,
  LocalizationPreparedPublicationResult,
  LocalizationRecoveryIdentity,
  LocalizationRecoveryPlan,
  LocalizationRecoveryPreview,
  LocalizationRecoveryRun,
  LocalizationSynchronizationPlan,
  WebUiMessagePackAddMissingPreview,
  WebUiMessagePackAddMissingResult,
  WebUiMessagePackPreparation,
  WebUiMessagePackRecord,
  WebUiMessagePackValidationReport,
  WebUiMessageTree,
  WebUiPublishedCatalogExport,
} from "@hu/types";

import { ApiRequestError, apiRequest } from "../../lib/api-client";
import { invalidatePublicLanguagesClientCache } from "../language/public-languages-api";

const ADMIN_LANGUAGES_PATH = "/api/v1/admin/languages";
const LOCALIZATION_SYNCHRONIZATION_PLAN_PATH =
  `${ADMIN_LANGUAGES_PATH}/localization-synchronization-plan`;
const GEMINI_PRICING_SETTINGS_PATH = `${ADMIN_LANGUAGES_PATH}/localization-settings/gemini-pricing`;

export interface AdminLanguageCreateInput {
  readonly locale: string;
  readonly englishName: string;
  readonly nativeName: string;
  readonly textDirection: LanguageTextDirection;
  readonly fallbackLocale?: string;
  readonly enabled?: boolean;
  readonly uiTranslationStatus?: LanguageUiTranslationStatus;
  readonly contentTranslationEnabled?: boolean;
  readonly searchEnabled?: boolean;
  readonly seoIndexingEnabled?: boolean;
  readonly pwaPersistedReadingEnabled?: boolean;
  readonly aliases?: readonly string[];
}

export interface AdminLanguagePatchInput {
  readonly englishName?: string;
  readonly nativeName?: string;
  readonly textDirection?: LanguageTextDirection;
  readonly fallbackLocale?: string;
  readonly enabled?: boolean;
  readonly uiTranslationStatus?: LanguageUiTranslationStatus;
  readonly contentTranslationEnabled?: boolean;
  readonly searchEnabled?: boolean;
  readonly seoIndexingEnabled?: boolean;
  readonly pwaPersistedReadingEnabled?: boolean;
  readonly aliases?: readonly string[];
}

export async function fetchAdminLanguages(): Promise<LanguageRegistryAdminListResponse> {
  return apiRequest<LanguageRegistryAdminListResponse>(ADMIN_LANGUAGES_PATH);
}

export function fetchAdminGeminiPricing(): Promise<LocalizationGeminiPricingSettings> {
  return apiRequest<LocalizationGeminiPricingSettings>(GEMINI_PRICING_SETTINGS_PATH, {
    signal: AbortSignal.timeout(15_000),
  });
}

export function updateAdminGeminiPricing(
  input: LocalizationGeminiPricingUpdate,
): Promise<LocalizationGeminiPricingSettings> {
  return apiRequest<LocalizationGeminiPricingSettings>(GEMINI_PRICING_SETTINGS_PATH, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
    signal: AbortSignal.timeout(15_000),
  });
}

export function fetchLocalizationSynchronizationPlan(
  signal?: AbortSignal,
): Promise<LocalizationSynchronizationPlan> {
  return apiRequest<LocalizationSynchronizationPlan>(LOCALIZATION_SYNCHRONIZATION_PLAN_PATH, { signal });
}

/** Explicit, provider-free observation of one civic content status page. */
export function fetchAdminLanguageContentLocalizationStatus(
  languageId: string,
  options?: { readonly cursor?: string; readonly refresh?: true; readonly signal?: AbortSignal },
): Promise<LocalizationContentStatus> {
  const query = new URLSearchParams();
  if (options?.cursor !== undefined) query.set("cursor", options.cursor);
  if (options?.refresh) query.set("refresh", "1");
  return apiRequest<LocalizationContentStatus>(
    `${ADMIN_LANGUAGES_PATH}/${encodeURIComponent(languageId)}/content-localization-status${query.size ? `?${query}` : ""}`,
    { method: "GET", signal: options?.signal },
  );
}

function activationStatusReconciliationPath(languageId: string): string {
  return `${ADMIN_LANGUAGES_PATH}/${encodeURIComponent(languageId)}/activation-status-reconciliation`;
}

/** Fresh, read-only preflight for one language's activation status. */
export function checkAdminLanguageActivationReconciliation(
  languageId: string,
  signal?: AbortSignal,
): Promise<LocalizationActivationReconciliation> {
  return apiRequest<LocalizationActivationReconciliation>(
    activationStatusReconciliationPath(languageId),
    { method: "GET", signal },
  );
}

/** Re-measure and update activation status only; never start or resume activation. */
export function reconcileAdminLanguageActivationStatus(
  languageId: string,
  token: string,
  signal?: AbortSignal,
): Promise<LocalizationActivationReconciliation> {
  return apiRequest<LocalizationActivationReconciliation>(
    activationStatusReconciliationPath(languageId),
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token }),
      signal,
    },
  );
}

function localizationRecoveryPath(languageId: string): string {
  return `${ADMIN_LANGUAGES_PATH}/${encodeURIComponent(languageId)}/localization-recovery`;
}

export function previewAdminLanguageLocalizationRecovery(
  languageId: string,
  identity: LocalizationRecoveryIdentity,
  signal?: AbortSignal,
): Promise<LocalizationRecoveryPreview> {
  return apiRequest<LocalizationRecoveryPreview>(`${localizationRecoveryPath(languageId)}/preview`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(identity),
    signal,
  });
}

export function startAdminLanguageLocalizationRecovery(
  languageId: string,
  token: string,
  signal?: AbortSignal,
): Promise<LocalizationRecoveryRun> {
  return apiRequest<LocalizationRecoveryRun>(localizationRecoveryPath(languageId), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token }),
    signal,
  });
}

export function fetchAdminLanguageLocalizationRecovery(
  languageId: string,
  runId: string,
  signal?: AbortSignal,
): Promise<LocalizationRecoveryRun> {
  return apiRequest<LocalizationRecoveryRun>(
    `${localizationRecoveryPath(languageId)}/${encodeURIComponent(runId)}`,
    { method: "GET", signal },
  );
}

export function fetchAdminLanguageLocalizationRecoveryActivity(
  languageId: string,
  signal?: AbortSignal,
): Promise<readonly LocalizationRecoveryRun[]> {
  return apiRequest<readonly LocalizationRecoveryRun[]>(localizationRecoveryPath(languageId), {
    method: "GET",
    signal,
  });
}

const GROUPED_RECOVERY_PLAN_PATH = `${ADMIN_LANGUAGES_PATH}/localization-recovery-plans`;

export function buildAdminGroupedLocalizationRecoveryPlan(
  languageIds: readonly string[] | "all",
  signal?: AbortSignal,
): Promise<LocalizationRecoveryPlan> {
  return apiRequest<LocalizationRecoveryPlan>(GROUPED_RECOVERY_PLAN_PATH, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ languageIds }),
    signal,
  });
}

export function fetchAdminGroupedLocalizationRecoveryPlan(
  planId: string,
  signal?: AbortSignal,
): Promise<LocalizationRecoveryPlan> {
  return apiRequest<LocalizationRecoveryPlan>(
    `${GROUPED_RECOVERY_PLAN_PATH}/${encodeURIComponent(planId)}`,
    { method: "GET", signal },
  );
}

export function fetchCurrentAdminGroupedLocalizationRecoveryPlan(
  signal?: AbortSignal,
): Promise<LocalizationRecoveryPlan | null> {
  return apiRequest<LocalizationRecoveryPlan | null>(`${GROUPED_RECOVERY_PLAN_PATH}/current`, {
    method: "GET",
    signal,
  });
}

export function approveAdminGroupedLocalizationRecoveryPlan(
  planId: string,
  signal?: AbortSignal,
): Promise<LocalizationRecoveryPlan> {
  return apiRequest<LocalizationRecoveryPlan>(
    `${GROUPED_RECOVERY_PLAN_PATH}/${encodeURIComponent(planId)}/approve`,
    { method: "POST", signal },
  );
}

export function stopAdminGroupedLocalizationRecoveryPlan(
  planId: string,
  signal?: AbortSignal,
): Promise<LocalizationRecoveryPlan> {
  return apiRequest<LocalizationRecoveryPlan>(
    `${GROUPED_RECOVERY_PLAN_PATH}/${encodeURIComponent(planId)}/stop`,
    { method: "POST", signal },
  );
}

export async function prepareAdminLocalizationWithGemini(
  token: string,
  signal?: AbortSignal,
  acceptEstimatedAllowance?: true,
): Promise<void> {
  await apiRequest<unknown>(`${LOCALIZATION_SYNCHRONIZATION_PLAN_PATH}/prepare-with-gemini`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token, acceptEstimatedAllowance }),
    signal,
  });
}

export async function approveAdminLocalizationReviewBatch(
  batchId: string,
  reviewToken: string,
  signal?: AbortSignal,
): Promise<void> {
  await apiRequest<unknown>(
    `${LOCALIZATION_SYNCHRONIZATION_PLAN_PATH}/translation-review/${encodeURIComponent(batchId)}/approve`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reviewToken }),
      signal,
    },
  );
}

export async function approveAdminLocalizationBulkReview(
  reviewToken: string,
  confirmLanguageNeutral: boolean,
  signal?: AbortSignal,
): Promise<void> {
  await apiRequest<unknown>(
    `${LOCALIZATION_SYNCHRONIZATION_PLAN_PATH}/translation-review/bulk-approve`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reviewToken, confirmLanguageNeutral }),
      signal,
    },
  );
}

export function publishAdminPreparedLocalization(
  languageId: string,
  planToken: string,
  signal?: AbortSignal,
): Promise<LocalizationPreparedPublicationResult> {
  return apiRequest<LocalizationPreparedPublicationResult>(
    `${LOCALIZATION_SYNCHRONIZATION_PLAN_PATH}/${encodeURIComponent(languageId)}/publish-prepared`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ planToken }),
      signal,
    },
  );
}

/** Closure 07 — provider-free localization readiness for one Admin language. */
export async function fetchAdminLanguageLocalizationReadiness(
  languageId: string,
): Promise<LanguageLocalizationReadinessReport> {
  return apiRequest<LanguageLocalizationReadinessReport>(
    `${ADMIN_LANGUAGES_PATH}/${encodeURIComponent(languageId)}/localization-readiness`,
  );
}

/** Explicit async activation — returns job + readiness; no Search/SEO mutation. */
export async function activateAdminLanguageLocalization(
  languageId: string,
): Promise<LanguageActivationAdminView> {
  return apiRequest<LanguageActivationAdminView>(
    `${ADMIN_LANGUAGES_PATH}/${encodeURIComponent(languageId)}/activate-localization`,
    { method: "POST" },
  );
}

/** Refresh durable activation job + measured readiness. */
export async function fetchAdminLanguageActivationStatus(
  languageId: string,
  options?: { readonly observeOnly?: boolean },
): Promise<LanguageActivationAdminView> {
  const query = options?.observeOnly ? "?observeOnly=1" : "";
  return apiRequest<LanguageActivationAdminView>(
    `${ADMIN_LANGUAGES_PATH}/${encodeURIComponent(languageId)}/activation-status${query}`,
  );
}

export async function createAdminLanguage(
  input: AdminLanguageCreateInput,
): Promise<LanguageRegistryAdmin> {
  const created = await apiRequest<LanguageRegistryAdmin>(ADMIN_LANGUAGES_PATH, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  invalidatePublicLanguagesClientCache();
  return created;
}

export async function updateAdminLanguage(
  languageId: string,
  input: AdminLanguagePatchInput,
): Promise<LanguageRegistryAdmin> {
  const updated = await apiRequest<LanguageRegistryAdmin>(
    `${ADMIN_LANGUAGES_PATH}/${encodeURIComponent(languageId)}`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    },
  );
  invalidatePublicLanguagesClientCache();
  return updated;
}

const ADMIN_WEB_UI_PACKS_PATH = "/api/v1/admin/web-ui-message-packs";

export async function fetchAdminWebUiMessagePackPreparation(
  locale: string,
  scope: "public" | "full",
): Promise<WebUiMessagePackPreparation> {
  return apiRequest<WebUiMessagePackPreparation>(
    `${ADMIN_WEB_UI_PACKS_PATH}/${encodeURIComponent(locale)}/preparation?scope=${scope}`,
  );
}

/** Read-only published pack. Does not return the English preparation template. */
export async function fetchAdminPublishedWebUiCatalog(
  locale: string,
): Promise<WebUiPublishedCatalogExport> {
  return apiRequest<WebUiPublishedCatalogExport>(
    `${ADMIN_WEB_UI_PACKS_PATH}/${encodeURIComponent(locale)}/published-catalog`,
  );
}

/**
 * Resolve the optimistic-concurrency token for an Admin pack import.
 * - Existing pack → current revision
 * - Missing pack (404) → null (create-only)
 */
export async function resolveAdminWebUiMessagePackExpectedRevision(
  locale: string,
): Promise<number | null> {
  try {
    const result = await apiRequest<{
      readonly pack: WebUiMessagePackRecord;
    }>(`${ADMIN_WEB_UI_PACKS_PATH}/${encodeURIComponent(locale)}`);
    return result.pack.revision;
  } catch (error) {
    if (error instanceof ApiRequestError && error.status === 404) {
      return null;
    }
    throw error;
  }
}

export function formatWebUiPackRevisionConflictMessage(serverMessage?: string): string {
  const detail = serverMessage?.trim();
  return (
    (detail && detail.length > 0 ? `${detail} ` : "") +
    "The catalog pack was changed by another administrator. Refresh the current pack data, then import again. The previous import was not saved."
  );
}

export async function importAdminWebUiMessagePack(
  locale: string,
  input: {
    readonly messages: WebUiMessageTree;
    readonly status: "draft" | "published";
    readonly sourceNote?: string | null;
    readonly expectedRevision: number | null;
  },
): Promise<{
  readonly pack: WebUiMessagePackRecord;
  readonly validation: WebUiMessagePackValidationReport;
  readonly readiness: LanguageWebUiReadinessSlice;
}> {
  return apiRequest(
    `${ADMIN_WEB_UI_PACKS_PATH}/${encodeURIComponent(locale)}`,
    {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        locale,
        messages: input.messages,
        status: input.status,
        sourceNote: input.sourceNote ?? null,
        expectedRevision: input.expectedRevision,
      }),
    },
  );
}

export async function previewAdminAddMissingWebUiFromPackaged(
  locale: string,
): Promise<WebUiMessagePackAddMissingPreview> {
  return apiRequest<WebUiMessagePackAddMissingPreview>(
    `${ADMIN_WEB_UI_PACKS_PATH}/${encodeURIComponent(locale)}/add-missing-from-packaged`,
  );
}

export async function applyAdminAddMissingWebUiFromPackaged(
  locale: string,
  input: { readonly expectedRevision: number | null },
): Promise<WebUiMessagePackAddMissingResult> {
  return apiRequest<WebUiMessagePackAddMissingResult>(
    `${ADMIN_WEB_UI_PACKS_PATH}/${encodeURIComponent(locale)}/add-missing-from-packaged`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        expectedRevision: input.expectedRevision,
      }),
    },
  );
}

export interface WebUiSelectedUpdateEntry {
  readonly path: string;
  readonly existingValue: string | null;
  readonly proposedValue: string | null;
  readonly errors: readonly string[];
  readonly sourceFingerprint?: string | null;
}

export interface WebUiSelectedSourceReview {
  readonly locale: string;
  readonly path: string;
  readonly value: string;
  readonly sourceFingerprint: string;
}

/** Matches the API planner. Ordinary key selection does not satisfy it. */
export const LANGUAGE_NEUTRAL_REVIEW_REQUIRED =
  "Language-neutral value requires review against the current English source.";

export function languageNeutralSourceReviews(
  locale: string,
  preview: WebUiSelectedUpdatePreview,
): WebUiSelectedSourceReview[] {
  const reviews: WebUiSelectedSourceReview[] = [];
  for (const entry of preview.entries) {
    if (
      entry.proposedValue &&
      entry.sourceFingerprint &&
      entry.errors.includes(LANGUAGE_NEUTRAL_REVIEW_REQUIRED)
    ) {
      reviews.push({
        locale,
        path: entry.path,
        value: entry.proposedValue,
        sourceFingerprint: entry.sourceFingerprint,
      });
    }
  }
  return reviews;
}

export interface WebUiSelectedUpdatePreview {
  readonly locale: string;
  readonly currentRevision: number | null;
  readonly packStatus: "draft" | "published" | null;
  readonly selectedKeyCount: number;
  readonly entries: readonly WebUiSelectedUpdateEntry[];
  readonly validationErrors: readonly string[];
}

export interface WebUiSelectedUpdateResult {
  readonly locale: string;
  readonly pack: WebUiMessagePackRecord;
  readonly updatedKeyCount: number;
  readonly paths: readonly string[];
  readonly readiness: LanguageWebUiReadinessSlice;
}

export async function previewAdminUpdateSelectedWebUiFromPackaged(
  locale: string,
  input: {
    readonly paths: readonly string[];
    readonly sourceReviews?: readonly WebUiSelectedSourceReview[];
  },
): Promise<WebUiSelectedUpdatePreview> {
  return apiRequest<WebUiSelectedUpdatePreview>(
    `${ADMIN_WEB_UI_PACKS_PATH}/${encodeURIComponent(locale)}/update-selected-from-packaged/preview`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        paths: input.paths,
        ...(input.sourceReviews && input.sourceReviews.length > 0
          ? { sourceReviews: input.sourceReviews }
          : {}),
      }),
    },
  );
}

export async function applyAdminUpdateSelectedWebUiFromPackaged(
  locale: string,
  input: {
    readonly expectedRevision: number;
    readonly updates: readonly {
      readonly path: string;
      readonly existingValue: string;
      readonly proposedValue: string;
    }[];
    readonly sourceReviews?: readonly WebUiSelectedSourceReview[];
  },
): Promise<WebUiSelectedUpdateResult> {
  return apiRequest<WebUiSelectedUpdateResult>(
    `${ADMIN_WEB_UI_PACKS_PATH}/${encodeURIComponent(locale)}/update-selected-from-packaged`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        expectedRevision: input.expectedRevision,
        updates: input.updates,
        ...(input.sourceReviews && input.sourceReviews.length > 0
          ? { sourceReviews: input.sourceReviews }
          : {}),
      }),
    },
  );
}

export function formatSelectedWebUiUpdatePreviewMessage(
  preview: WebUiSelectedUpdatePreview,
): string {
  const lines = [
    `Update selected translations for ${preview.locale}.`,
    `Current revision: ${preview.currentRevision ?? "none"}.`,
    `Selected keys: ${preview.selectedKeyCount}.`,
  ];
  for (const entry of preview.entries) {
    lines.push(entry.path);
    lines.push(`Existing: ${entry.existingValue ?? "(missing)"}`);
    lines.push(`Proposed: ${entry.proposedValue ?? "(missing)"}`);
    if (entry.errors.length > 0) {
      lines.push(`Errors: ${entry.errors.join(" ")}`);
    }
  }
  if (preview.validationErrors.length > 0) {
    lines.push(`Validation errors: ${preview.validationErrors.join(" ")}`);
  }
  return lines.join("\n");
}

export function selectedWebUiUpdatePreviewCanApply(
  preview: WebUiSelectedUpdatePreview,
): boolean {
  return (
    preview.currentRevision != null &&
    preview.packStatus === "published" &&
    preview.selectedKeyCount > 0 &&
    preview.validationErrors.length === 0 &&
    preview.entries.length === preview.selectedKeyCount &&
    preview.entries.every(
      (entry) =>
        entry.errors.length === 0 &&
        entry.proposedValue != null &&
        (entry.existingValue != null || entry.proposedValue.length > 0),
    )
  );
}

export interface AdminContentTranslationClassification {
  readonly current: number;
  readonly missing: number;
  readonly stale: number;
  readonly invalid: number;
  readonly failed: number;
  readonly pending: number;
}

export interface AdminContentTranslationCountRow {
  readonly current: number;
  readonly missing: number;
  readonly stale: number;
  readonly invalid: number;
  readonly failed: number;
  readonly pending: number;
}

export interface AdminContentTranslationCoverage extends AdminContentTranslationCountRow {
  readonly checkedSources: number;
  readonly discoveredSources: number;
  readonly identityCount: number;
  readonly coveragePercent: number | null;
  readonly countsArePartial: boolean;
  readonly bySourceKind: readonly ({
    readonly sourceKind: string;
  } & AdminContentTranslationCountRow)[];
  readonly byLocale: readonly ({
    readonly locale: string;
  } & AdminContentTranslationCountRow)[];
  readonly invalidityReasonCodes: readonly {
    readonly code: string;
    readonly count: number;
  }[];
}

export interface AdminContentTranslationAttemptDiagnostic {
  readonly sourceKind: string;
  readonly status: "published" | "failed" | "pending" | "none";
  readonly attemptAt: string | null;
  readonly targetLocales: readonly string[] | null;
  readonly scopeRelation: "selected" | "outside" | "unspecified";
  readonly failureReasonCode: string | null;
  readonly pendingAgeMs: number | null;
  readonly pacingDeferral: "deferred" | "unavailable";
}

export interface AdminContentTranslationExecution {
  readonly published: number;
  readonly failed: number;
  readonly pending: number;
  readonly noAttempt: number;
  readonly outsideScope: number;
  readonly unspecifiedScope: number;
  readonly pacingDeferred: number;
  readonly attempts: readonly AdminContentTranslationAttemptDiagnostic[];
}

export interface AdminContentTranslationEligibility {
  readonly eligibleSources: number;
  readonly excludedPendingSources: number;
  readonly workRemains: boolean;
  readonly countsArePartial: boolean;
  readonly checkedSources: number;
  readonly discoveredSources: number;
  readonly frozen: boolean;
}

export interface AdminContentTranslationCheckResult {
  readonly frozen: boolean;
  readonly scope: {
    readonly locales: readonly string[];
    readonly sourceKinds: readonly string[];
  };
  readonly availableLocales: readonly string[];
  readonly availableSourceKinds: readonly string[];
  readonly countsArePartial: boolean;
  readonly checkedRecords: number;
  readonly discoveredRecords: number;
  readonly classification: AdminContentTranslationClassification;
  readonly eligibleRecoveryRecords: number;
  readonly workRemains: boolean;
  readonly coverage: AdminContentTranslationCoverage;
  readonly execution: AdminContentTranslationExecution;
  readonly eligibility: AdminContentTranslationEligibility;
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

export async function fetchAdminContentTranslationOptions(): Promise<AdminContentTranslationRecoveryOptions> {
  return apiRequest<AdminContentTranslationRecoveryOptions>(
    `${ADMIN_LANGUAGES_PATH}/content-translations/options`,
  );
}

export async function checkAdminContentTranslations(input: {
  readonly locale: string;
  readonly sourceKind: string;
}): Promise<AdminContentTranslationCheckResult> {
  return apiRequest<AdminContentTranslationCheckResult>(
    `${ADMIN_LANGUAGES_PATH}/content-translations/check`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    },
  );
}

export async function updateAdminContentTranslations(input: {
  readonly locale: string;
  readonly sourceKind: string;
}): Promise<AdminContentTranslationUpdateResult> {
  return apiRequest<AdminContentTranslationUpdateResult>(
    `${ADMIN_LANGUAGES_PATH}/content-translations/update`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    },
  );
}

export function formatAddMissingWebUiPreviewMessage(
  preview: WebUiMessagePackAddMissingPreview,
): string {
  if (!preview.packagedCatalogExists) {
    return (
      `No packaged WEB_UI catalog is available for ${preview.locale} in this build. ` +
      `Current pack revision: ${preview.currentRevision ?? "none"}. ` +
      `Existing keys: ${preview.existingKeyCount}.`
    );
  }
  return (
    `Add missing translations for ${preview.locale}. ` +
    `Current revision: ${preview.currentRevision ?? "none (create)"}. ` +
    `Existing keys: ${preview.existingKeyCount}. ` +
    `Missing keys: ${preview.missingKeyCount}. ` +
    `Expected final keys: ${preview.expectedFinalCount}. ` +
    `Existing translation values will be preserved.`
  );
}
