/**
 * Admin WEB_UI message pack services — data import only (no TranslationProvider).
 */

import type {
  LocalizationPreparedPublicationResult,
  WebUiMessagePackAddMissingPreview,
  WebUiMessagePackAddMissingResult,
  WebUiMessagePackAdminListResponse,
  WebUiMessagePackExpectedRevision,
  WebUiMessagePackPreparation,
  WebUiMessagePackPreparationScope,
  WebUiMessagePackRecord,
  WebUiMessageTree,
  WebUiPublishedCatalogExport,
} from "@hu/types";
import { isWebUiMessagePackStatus, normalizeLanguageRegistryLocaleKey } from "@hu/types";

import {
  AdministrationForbiddenError,
  AdministrationUnauthorizedError,
  AdministrationValidationError,
} from "../administration/administration.errors.js";
import { findAuthUserById } from "../auth/auth-user.repository.js";
import {
  listPersistedLanguageRegistry,
  resolveLanguageRegistryLocale,
} from "../language/language-registry/language-registry.repository.js";
import { LanguageRegistryNotFoundError } from "../language/language-registry/language-registry.errors.js";
import {
  inspectLocalizationSynchronization,
  planLocalizationSynchronization,
} from "../language/localization-synchronization-plan.service.js";
import { executeWebUiPreparation } from "./web-ui-preparation.js";
import { readWebUiGeminiPricingSettings, saveWebUiGeminiPricingSettings } from "./web-ui-gemini-pricing.js";
import { assessWebUiCatalogReadinessForLocale } from "../language/language-localization-activation/assess-web-ui-catalog-readiness.js";
import { getLatestLanguageActivationJobByLocale } from "../language/language-localization-activation/language-activation-job.repository.js";
import {
  countWebUiStringLeaves,
  mergeMissingPackagedWebUiMessages,
} from "./merge-missing-packaged-web-ui-messages.js";
import { assistantLocalizationSourceFingerprint } from "./assistant-localization-scope.js";
import { projectPublishedWebUiCatalog } from "./published-web-ui-catalog-export.js";
import { loadPackagedWebUiCatalog } from "./packaged-web-ui-catalog.js";
import { readCatalogInputs, readPackagedCatalog } from "./observe-web-ui-synchronization.js";
import {
  inspectLocalizationCatalogWriteGate,
  readLocalizationCatalogWriteMode,
  type LocalizationCatalogWriteGateDependencies,
} from "./localization-catalog-write-gate.js";
import { runWithExpectedWebUiCatalogEpoch } from "./web-ui-catalog-write-guard.js";
import {
  countTranslationOperations,
  createReviewedTargetTree,
  planReviewedWebUiPublication,
  type VerifiedTranslationOperation,
} from "./plan-reviewed-web-ui-publication.js";
import {
  observeLocaleTranslationReview,
  readTranslationReviewContext,
  type TranslationReviewContext,
} from "./plan-translation-review.js";
import { mergeFrozenRuntimeReviews } from "./runtime-translation-discovery.js";
import {
  freezeRuntimeTranslationReview,
  recordTranslationReviewApproval,
} from "./translation-review-evidence.js";
import {
  isBulkApprovableReviewBatch,
  isLanguageNeutralReviewBatch,
} from "./localization-bulk-review.js";
import { readWebUiDiscoveryBaseline } from "./web-ui-discovery-baseline.js";
import {
  planSelectedPackagedWebUiUpdates,
  type SelectedPackagedReplacement,
  type SelectedSourceReview,
  type WebUiSelectedUpdatePreview,
  type WebUiSelectedUpdateResult,
} from "./plan-selected-packaged-web-ui-updates.js";
import {
  WebUiMessagePackNotFoundError,
  WebUiMessagePackRevisionConflictError,
  WebUiMessagePackValidationError,
} from "./web-ui-message-pack.errors.js";
import {
  compareAndSetWebUiMessagePack,
  getPublishedWebUiMessagePackByLocale,
  getWebUiMessagePackByLocale,
  listWebUiMessagePacks,
  requireWebUiMessagePackByLocale,
} from "./web-ui-message-pack.repository.js";
import {
  collectStringPaths,
  existingWebUiLeavesChanged,
  listBlockingWebUiFoundationFailures,
  loadBundledEnglishWebUiMessagePack,
  readWebUiStringLeaf,
  selectEnglishWebUiMessages,
  validateWebUiMessageTreeAgainstEnglish,
  webUiFoundationFailuresBlockPersist,
} from "./web-ui-message-pack.validate.js";

type AdminActor = {
  userId: string;
  participantId: string;
};

let adminAssertOverrideForTests: ((userId: string) => Promise<AdminActor>) | null = null;

export function setWebUiMessagePackAdminAssertOverrideForTests(
  override: ((userId: string) => Promise<AdminActor>) | null,
): void {
  adminAssertOverrideForTests = override;
}

async function assertAdminActor(userId: string): Promise<AdminActor> {
  if (adminAssertOverrideForTests) {
    return adminAssertOverrideForTests(userId);
  }
  if (!userId.trim()) {
    throw new AdministrationUnauthorizedError();
  }
  const user = await findAuthUserById(userId);
  if (!user) {
    throw new AdministrationUnauthorizedError();
  }
  if (user.role !== "admin") {
    throw new AdministrationForbiddenError("Administrator access is required.");
  }
  return { userId: user.userId, participantId: user.memberId };
}

function assertTargetLocaleIsNotEnglish(locale: string): void {
  if (normalizeLanguageRegistryLocaleKey(locale) === "en") {
    throw new WebUiMessagePackValidationError(
      "The canonical English catalog cannot be replaced by a locale pack.",
    );
  }
}

async function resolvePackLocale(locale: string): Promise<string> {
  const trimmed = locale.trim();
  if (!trimmed) {
    throw new AdministrationValidationError("locale is required.");
  }
  const registry = await resolveLanguageRegistryLocale(trimmed);
  if (!registry) {
    throw new WebUiMessagePackValidationError(
      `Locale is not in Language Registry: ${trimmed}`,
    );
  }
  assertTargetLocaleIsNotEnglish(registry.locale);
  return registry.locale;
}

export async function listAdminWebUiMessagePacks(input: {
  readonly actorUserId: string;
}): Promise<WebUiMessagePackAdminListResponse> {
  await assertAdminActor(input.actorUserId);
  return { packs: await listWebUiMessagePacks() };
}

export async function getAdminWebUiMessagePack(input: {
  readonly actorUserId: string;
  readonly locale: string;
}): Promise<{
  readonly pack: WebUiMessagePackRecord;
  readonly readiness: Awaited<ReturnType<typeof assessWebUiCatalogReadinessForLocale>>;
}> {
  await assertAdminActor(input.actorUserId);
  const pack = await requireWebUiMessagePackByLocale(input.locale);
  const readiness = await assessWebUiCatalogReadinessForLocale({
    locale: pack.locale,
  });
  return { pack, readiness };
}

/**
 * Administrator read of the published pack only.
 * Does not create fingerprints, merge English, or write the pack.
 */
export async function readAdminPublishedWebUiCatalog(input: {
  readonly actorUserId: string;
  readonly locale: string;
}): Promise<WebUiPublishedCatalogExport> {
  await assertAdminActor(input.actorUserId);
  const locale = input.locale.trim();
  if (!locale) {
    throw new AdministrationValidationError("locale is required.");
  }
  const pack = await getPublishedWebUiMessagePackByLocale(locale);
  const exported = projectPublishedWebUiCatalog(pack);
  if (!exported) {
    throw new WebUiMessagePackNotFoundError(
      `No published WEB_UI catalog exists for ${locale}.`,
    );
  }
  return exported;
}

export async function upsertAdminWebUiMessagePack(input: {
  readonly actorUserId: string;
  readonly body: unknown;
}): Promise<{
  readonly pack: WebUiMessagePackRecord;
  readonly validation: ReturnType<typeof validateWebUiMessageTreeAgainstEnglish>;
  readonly readiness: Awaited<ReturnType<typeof assessWebUiCatalogReadinessForLocale>>;
}> {
  const admin = await assertAdminActor(input.actorUserId);
  const body = (input.body ?? {}) as Record<string, unknown>;
  const locale = typeof body.locale === "string" ? body.locale.trim() : "";
  const canonicalLocale = await resolvePackLocale(locale);

  if (body.messages == null || typeof body.messages !== "object" || Array.isArray(body.messages)) {
    throw new AdministrationValidationError("messages object is required.");
  }

  if (!Object.prototype.hasOwnProperty.call(body, "expectedRevision")) {
    throw new AdministrationValidationError(
      "expectedRevision is required (number for update, null for create).",
    );
  }

  const expectedRevisionRaw = body.expectedRevision;
  let expectedRevision: number | null;
  if (expectedRevisionRaw === null) {
    expectedRevision = null;
  } else if (
    typeof expectedRevisionRaw === "number" &&
    Number.isInteger(expectedRevisionRaw) &&
    expectedRevisionRaw >= 1
  ) {
    expectedRevision = expectedRevisionRaw;
  } else {
    throw new AdministrationValidationError(
      "expectedRevision must be a positive integer or null.",
    );
  }

  const statusRaw = body.status;
  const status =
    statusRaw === undefined
      ? "published"
      : isWebUiMessagePackStatus(statusRaw)
        ? statusRaw
        : null;
  if (status == null) {
    throw new AdministrationValidationError("status must be draft or published.");
  }

  const messages = body.messages as WebUiMessageTree;
  const validation = validateWebUiMessageTreeAgainstEnglish(messages);
  const previous = expectedRevision === null
    ? null
    : await getWebUiMessagePackByLocale(canonicalLocale);
  const previousEvidence = previous?.sourceFingerprintsByPath ?? null;
  const retainedEvidence = previous && previousEvidence && Object.fromEntries(
    Object.entries(previousEvidence).filter(([path]) => {
      const oldValue = readWebUiStringLeaf(previous.messages, path);
      return oldValue !== undefined && readWebUiStringLeaf(messages, path) === oldValue;
    }),
  );
  const pack = await compareAndSetWebUiMessagePack({
    locale: canonicalLocale,
    messages,
    status,
    sourceNote: typeof body.sourceNote === "string" ? body.sourceNote : null,
    updatedByParticipantId: admin.participantId,
    auditAdministrativeWrite: true,
    expectedRevision,
    ...(previous && {
      // Import is not a semantic review. A changed target must not inherit the
      // evidence for the old wording, even if English has not changed.
      expectedSourceFingerprintsByPath: previousEvidence,
      sourceFingerprintsByPath: retainedEvidence,
    }),
  });
  const readiness = await assessWebUiCatalogReadinessForLocale({
    locale: pack.locale,
  });
  return { pack, validation, readiness };
}

export async function getAdminWebUiMessagePackOrNull(input: {
  readonly actorUserId: string;
  readonly locale: string;
}): Promise<WebUiMessagePackRecord | null> {
  await assertAdminActor(input.actorUserId);
  return getWebUiMessagePackByLocale(input.locale);
}

function mergeSelectedSourceFingerprints(input: {
  readonly existing: Readonly<Record<string, string>> | null | undefined;
  readonly paths: readonly string[];
}): Record<string, string> {
  const english = loadBundledEnglishWebUiMessagePack();
  const next: Record<string, string> = { ...(input.existing ?? {}) };
  for (const pathKey of input.paths) {
    const englishValue = readWebUiStringLeaf(english as WebUiMessageTree, pathKey);
    if (typeof englishValue !== "string") {
      continue;
    }
    next[pathKey] = assistantLocalizationSourceFingerprint(pathKey, englishValue);
  }
  return next;
}

function parseExpectedRevision(raw: unknown): WebUiMessagePackExpectedRevision {
  if (raw === null) {
    return null;
  }
  if (typeof raw === "number" && Number.isInteger(raw) && raw >= 1) {
    return raw;
  }
  throw new AdministrationValidationError(
    "expectedRevision must be a positive integer or null.",
  );
}

function requirePackagedCatalog(locale: string): WebUiMessageTree {
  const packaged = loadPackagedWebUiCatalog(locale);
  if (!packaged) {
    throw new WebUiMessagePackValidationError(
      `No packaged WEB_UI catalog is available for locale ${locale} in this build.`,
    );
  }
  return packaged;
}

/**
 * Admin read-only preview: compare published pack vs packaged locale catalog.
 * No writes. No provider calls.
 */
export async function previewAdminAddMissingWebUiFromPackaged(input: {
  readonly actorUserId: string;
  readonly locale: string;
}): Promise<WebUiMessagePackAddMissingPreview> {
  await assertAdminActor(input.actorUserId);
  const locale = await resolvePackLocale(input.locale);
  const packaged = loadPackagedWebUiCatalog(locale);
  const packagedCatalogExists = packaged != null;
  const published = await getPublishedWebUiMessagePackByLocale(locale);

  if (!packagedCatalogExists) {
    const existingKeyCount = countWebUiStringLeaves(published?.messages ?? null);
    return {
      locale,
      currentRevision: published?.revision ?? null,
      existingKeyCount,
      missingKeyCount: 0,
      expectedFinalCount: existingKeyCount,
      packagedCatalogExists: false,
      packStatus: published?.status ?? null,
    };
  }

  const merge = mergeMissingPackagedWebUiMessages({
    existing: published?.messages ?? null,
    packaged,
  });

  return {
    locale,
    currentRevision: published?.revision ?? null,
    existingKeyCount: merge.existingKeyCount,
    missingKeyCount: merge.missingKeyCount,
    expectedFinalCount: merge.expectedFinalCount,
    packagedCatalogExists: true,
    packStatus: published?.status ?? null,
  };
}

/**
 * Admin apply: additive merge of missing packaged leaves into the published pack.
 * Preserves every existing leaf. Uses revision CAS. No-op skips the write.
 */
export async function applyAdminAddMissingWebUiFromPackaged(input: {
  readonly actorUserId: string;
  readonly locale: string;
  readonly body: unknown;
}): Promise<WebUiMessagePackAddMissingResult> {
  const admin = await assertAdminActor(input.actorUserId);
  const locale = await resolvePackLocale(input.locale);
  const body = (input.body ?? {}) as Record<string, unknown>;

  if (!Object.prototype.hasOwnProperty.call(body, "expectedRevision")) {
    throw new AdministrationValidationError(
      "expectedRevision is required (number for update, null for create).",
    );
  }
  const expectedRevision = parseExpectedRevision(body.expectedRevision);
  const packaged = requirePackagedCatalog(locale);

  // Re-read current published pack at apply time (not a GET-then-PUT concurrency mechanism;
  // the write below is still atomic CAS / insertOne).
  const published = await getPublishedWebUiMessagePackByLocale(locale);

  if (published) {
    if (expectedRevision === null) {
      throw new WebUiMessagePackRevisionConflictError(
        `WEB_UI message pack already exists for locale ${locale}.`,
      );
    }
    if (published.revision !== expectedRevision) {
      throw new WebUiMessagePackRevisionConflictError(
        `WEB_UI message pack revision conflict for locale ${locale} (expected ${expectedRevision}).`,
      );
    }

    const merge = mergeMissingPackagedWebUiMessages({
      existing: published.messages,
      packaged,
    });

    if (!merge.changed) {
      const readiness = await assessWebUiCatalogReadinessForLocale({ locale: published.locale });
      const validation = validateWebUiMessageTreeAgainstEnglish(published.messages);
      return {
        locale: published.locale,
        pack: published,
        addedKeyCount: 0,
        existingKeyCount: merge.existingKeyCount,
        missingKeyCount: 0,
        expectedFinalCount: merge.expectedFinalCount,
        changed: false,
        validation,
        readiness,
      };
    }

    const validation = validateWebUiMessageTreeAgainstEnglish(merge.messages);
    if (existingWebUiLeavesChanged(published.messages, merge.messages)) {
      throw new WebUiMessagePackValidationError(
        "Existing published WEB_UI values cannot be changed by Add missing translations.",
      );
    }
    if (
      webUiFoundationFailuresBlockPersist(
        listBlockingWebUiFoundationFailures({
          existing: published.messages,
          next: merge.messages,
        }),
      )
    ) {
      throw new WebUiMessagePackValidationError(
        "Merged WEB_UI catalog failed English foundation validation.",
      );
    }

    // A source-evidence stamp can change without advancing the pack revision.
    const observedFingerprints = published.sourceFingerprintsByPath ?? null;
    const pack = await compareAndSetWebUiMessagePack({
      locale: published.locale,
      messages: merge.messages,
      status: published.status,
      sourceNote: published.sourceNote ?? null,
      updatedByParticipantId: admin.participantId,
      auditAdministrativeWrite: true,
      sourceFingerprintsByPath: observedFingerprints,
      expectedSourceFingerprintsByPath: observedFingerprints,
      expectedRevision,
      preserveExistingPublishedLeaves: true,
    });
    const readiness = await assessWebUiCatalogReadinessForLocale({ locale: pack.locale });
    return {
      locale: pack.locale,
      pack,
      addedKeyCount: merge.missingKeyCount,
      existingKeyCount: merge.existingKeyCount,
      missingKeyCount: merge.missingKeyCount,
      expectedFinalCount: merge.expectedFinalCount,
      changed: true,
      validation,
      readiness,
    };
  }

  // No published pack — create-only from packaged catalog.
  if (expectedRevision !== null) {
    throw new WebUiMessagePackRevisionConflictError(
      `WEB_UI message pack revision conflict for locale ${locale} (expected ${expectedRevision}).`,
    );
  }

  // Draft-only pack at same localeKey would conflict on insert (unique index) → 409.
  const anyPack = await getWebUiMessagePackByLocale(locale);
  if (anyPack) {
    throw new WebUiMessagePackRevisionConflictError(
      `WEB_UI message pack already exists for locale ${locale}.`,
    );
  }

  const merge = mergeMissingPackagedWebUiMessages({
    existing: null,
    packaged,
  });
  const validation = validateWebUiMessageTreeAgainstEnglish(merge.messages);
  if (
    validation.rejectedUnknownPaths.length > 0 ||
    validation.rejectedNonStringPaths.length > 0 ||
    validation.placeholderMismatchPaths.length > 0
  ) {
    throw new WebUiMessagePackValidationError(
      "Packaged WEB_UI catalog failed English foundation validation.",
    );
  }

  const pack = await compareAndSetWebUiMessagePack({
    locale,
    messages: merge.messages,
    status: "published",
    sourceNote: "admin-add-missing-from-packaged",
    updatedByParticipantId: admin.participantId,
    auditAdministrativeWrite: true,
    expectedRevision: null,
    preserveExistingPublishedLeaves: true,
  });
  const readiness = await assessWebUiCatalogReadinessForLocale({ locale: pack.locale });
  return {
    locale: pack.locale,
    pack,
    addedKeyCount: merge.missingKeyCount,
    existingKeyCount: 0,
    missingKeyCount: merge.missingKeyCount,
    expectedFinalCount: merge.expectedFinalCount,
    changed: true,
    validation,
    readiness,
  };
}

interface SelectedUpdateBody {
  readonly expectedRevision?: unknown;
  readonly paths?: unknown;
  readonly updates?: unknown;
  readonly sourceReviews?: unknown;
  readonly messages?: unknown;
  readonly status?: unknown;
}

function assertSelectedUpdateBodyHasNoCatalog(body: SelectedUpdateBody): void {
  if (Object.prototype.hasOwnProperty.call(body, "messages")) {
    throw new AdministrationValidationError(
      "Full catalog replacement is not accepted by Update selected translations.",
    );
  }
  if (Object.prototype.hasOwnProperty.call(body, "status")) {
    throw new AdministrationValidationError(
      "Update selected translations cannot change published status.",
    );
  }
}

function parseSelectedPaths(raw: unknown): string[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new AdministrationValidationError("paths must list at least one selected key.");
  }
  const paths: string[] = [];
  for (const entry of raw) {
    if (typeof entry !== "string" || entry.trim().length === 0) {
      throw new AdministrationValidationError("Each selected path must be a string.");
    }
    paths.push(entry.trim());
  }
  return paths;
}

function parseSelectedReplacements(raw: unknown): SelectedPackagedReplacement[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new AdministrationValidationError("updates must list at least one selected key.");
  }
  const updates: SelectedPackagedReplacement[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new AdministrationValidationError("Each selected update must be an object.");
    }
    const record = entry as Record<string, unknown>;
    if (typeof record.path !== "string" || record.path.trim().length === 0) {
      throw new AdministrationValidationError("Each selected update requires a path.");
    }
    if (typeof record.existingValue !== "string" || typeof record.proposedValue !== "string") {
      throw new AdministrationValidationError(
        "Each selected update requires string existingValue and proposedValue.",
      );
    }
    updates.push({
      path: record.path.trim(),
      existingValue: record.existingValue,
      proposedValue: record.proposedValue,
    });
  }
  return updates;
}

function parseSourceReviews(raw: unknown): SelectedSourceReview[] {
  if (raw == null) {
    return [];
  }
  if (!Array.isArray(raw)) {
    throw new AdministrationValidationError("sourceReviews must be an array.");
  }
  const reviews: SelectedSourceReview[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new AdministrationValidationError("Each source review must be an object.");
    }
    const record = entry as Record<string, unknown>;
    if (
      typeof record.locale !== "string" ||
      record.locale.trim().length === 0 ||
      typeof record.path !== "string" ||
      record.path.trim().length === 0 ||
      typeof record.value !== "string" ||
      record.value.length === 0 ||
      typeof record.sourceFingerprint !== "string" ||
      record.sourceFingerprint.trim().length === 0
    ) {
      throw new AdministrationValidationError(
        "Each source review requires locale, path, value, and sourceFingerprint.",
      );
    }
    reviews.push({
      locale: record.locale.trim(),
      path: record.path.trim(),
      value: record.value,
      sourceFingerprint: record.sourceFingerprint.trim(),
    });
  }
  return reviews;
}

function selectedUpdateFailureMessage(plan: {
  readonly validationErrors: readonly string[];
  readonly entries: readonly { readonly path: string; readonly errors: readonly string[] }[];
}): string {
  const details = [
    ...plan.validationErrors,
    ...plan.entries.flatMap((entry) => entry.errors.map((error) => `${entry.path}: ${error}`)),
  ];
  return details[0] ?? "Selected WEB_UI translations failed validation.";
}

/**
 * Admin read-only preview of explicit packaged replacements.
 * No writes. No provider calls. Unlisted catalog differences are ignored.
 */
export async function previewAdminUpdateSelectedWebUiFromPackaged(input: {
  readonly actorUserId: string;
  readonly locale: string;
  readonly body: unknown;
}): Promise<WebUiSelectedUpdatePreview> {
  await assertAdminActor(input.actorUserId);
  const locale = await resolvePackLocale(input.locale);
  const body = (input.body ?? {}) as SelectedUpdateBody;
  assertSelectedUpdateBodyHasNoCatalog(body);
  const paths = parseSelectedPaths(body.paths);
  const packaged = loadPackagedWebUiCatalog(locale);
  const published = await getPublishedWebUiMessagePackByLocale(locale);
  const plan = planSelectedPackagedWebUiUpdates({
    paths,
    published: published?.messages ?? null,
    packaged,
    locale,
    sourceFingerprintsByPath: published?.sourceFingerprintsByPath ?? {},
    sourceReviews: parseSourceReviews(body.sourceReviews),
  });
  return {
    locale,
    currentRevision: published?.revision ?? null,
    packStatus: published?.status ?? null,
    selectedKeyCount: paths.length,
    entries: plan.entries,
    validationErrors: plan.validationErrors,
  };
}

/**
 * Replace only the confirmed published leaves with packaged catalog values.
 * One revision compare-and-set writes every selected key or none.
 */
export async function applyAdminUpdateSelectedWebUiFromPackaged(input: {
  readonly actorUserId: string;
  readonly locale: string;
  readonly body: unknown;
}): Promise<WebUiSelectedUpdateResult> {
  const admin = await assertAdminActor(input.actorUserId);
  const locale = await resolvePackLocale(input.locale);
  const body = (input.body ?? {}) as SelectedUpdateBody;
  assertSelectedUpdateBodyHasNoCatalog(body);
  if (!Object.prototype.hasOwnProperty.call(body, "expectedRevision")) {
    throw new AdministrationValidationError(
      "expectedRevision is required (number for update, null for create).",
    );
  }
  const expectedRevision = parseExpectedRevision(body.expectedRevision);
  if (expectedRevision === null) {
    throw new WebUiMessagePackValidationError(
      "Selected translation updates require an existing published revision.",
    );
  }
  const updates = parseSelectedReplacements(body.updates);
  const packaged = loadPackagedWebUiCatalog(locale);
  const published = await getPublishedWebUiMessagePackByLocale(locale);
  if (!published) {
    throw new WebUiMessagePackRevisionConflictError(
      `WEB_UI message pack revision conflict for locale ${locale} (expected ${expectedRevision}).`,
    );
  }
  if (published.revision !== expectedRevision) {
    throw new WebUiMessagePackRevisionConflictError(
      `WEB_UI message pack revision conflict for locale ${locale} (expected ${expectedRevision}).`,
    );
  }

  const pack = await publishSelectedWebUiFromPackaged({
    published,
    packaged,
    updates,
    reviewLocale: locale,
    sourceReviews: parseSourceReviews(body.sourceReviews),
    admin,
  });
  const readiness = await assessWebUiCatalogReadinessForLocale({ locale: pack.locale });
  return {
    locale: pack.locale,
    pack,
    updatedKeyCount: updates.length,
    paths: updates.map((update) => update.path),
    readiness,
  };
}

async function publishSelectedWebUiFromPackaged(
  input: {
    readonly published: WebUiMessagePackRecord;
    readonly packaged: WebUiMessageTree | null;
    readonly updates: readonly SelectedPackagedReplacement[];
    readonly reviewLocale?: string;
    readonly sourceReviews?: readonly SelectedSourceReview[] | null;
    readonly verifiedOperations?: ReadonlyMap<string, VerifiedTranslationOperation>;
    readonly admin: AdminActor;
  },
  persist = compareAndSetWebUiMessagePack,
): Promise<WebUiMessagePackRecord> {
  const { published, packaged, updates, verifiedOperations } = input;
  const paths = updates.map((update) => update.path);
  const plan = planSelectedPackagedWebUiUpdates({
    paths,
    published: published.messages,
    packaged,
    replacements: updates,
    locale: input.reviewLocale ?? published.locale,
    sourceFingerprintsByPath: published.sourceFingerprintsByPath ?? {},
    sourceReviews: input.sourceReviews,
  });
  if (
    plan.validationErrors.length > 0 ||
    plan.entries.some((entry) => entry.errors.length > 0) ||
    plan.messages == null
  ) {
    throw new WebUiMessagePackValidationError(selectedUpdateFailureMessage(plan));
  }
  if (
    verifiedOperations &&
    plan.entries.some((entry) => {
      const expected = verifiedOperations.get(entry.path);
      return !expected || entry.existingValue !== expected.expectedTarget ||
        entry.proposedValue !== expected.value || entry.sourceFingerprint !== expected.fingerprint;
    })
  ) {
    throw new WebUiMessagePackValidationError(
      "Reviewed translations no longer match the selected publication source or wording. Check synchronization status again.",
    );
  }

  return persist({
    locale: published.locale,
    messages: plan.messages,
    status: published.status,
    sourceNote: published.sourceNote ?? null,
    updatedByParticipantId: input.admin.participantId,
    auditAdministrativeWrite: true,
    expectedRevision: published.revision,
    expectedSourceFingerprintsByPath: published.sourceFingerprintsByPath ?? null,
    allowedChangedPaths: paths,
    ...(verifiedOperations && {
      recordTranslationReviewKeys: [...verifiedOperations.values()].flatMap(
        ({ operationKey }) => operationKey ? [operationKey] : [],
      ),
    }),
    sourceFingerprintsByPath: verifiedOperations
      ? {
          ...published.sourceFingerprintsByPath,
          ...Object.fromEntries([...verifiedOperations].map(([path, operation]) => [path, operation.fingerprint])),
        }
      : mergeSelectedSourceFingerprints({ existing: published.sourceFingerprintsByPath, paths }),
  });
}

const preparedPublicationDependencies = {
  listLanguages: listPersistedLanguageRegistry,
  catalogInputs: readCatalogInputs,
  packaged: readPackagedCatalog,
  published: getPublishedWebUiMessagePackByLocale,
  activation: getLatestLanguageActivationJobByLocale,
  persist: compareAndSetWebUiMessagePack,
};

const translationReviewApprovalDependencies = {
  readPlan: planLocalizationSynchronization,
  recordApproval: recordTranslationReviewApproval,
};

export async function getAdminWebUiGeminiPricing(actorUserId: string) {
  await assertAdminActor(actorUserId);
  return readWebUiGeminiPricingSettings();
}

export async function updateAdminWebUiGeminiPricing(actorUserId: string, body: unknown) {
  const admin = await assertAdminActor(actorUserId);
  return saveWebUiGeminiPricingSettings(admin.participantId, body);
}

export async function prepareAdminWebUiTranslationsWithGemini(input: {
  readonly actorUserId: string;
  readonly body: unknown;
}) {
  const admin = await assertAdminActor(input.actorUserId);
  if (!input.body || typeof input.body !== "object" ||
    Object.keys(input.body).some((key) => key !== "token" && key !== "acceptEstimatedAllowance") ||
    ("acceptEstimatedAllowance" in input.body && input.body.acceptEstimatedAllowance !== true) ||
    !("token" in input.body) || typeof input.body.token !== "string" ||
    !/^[a-f0-9]{64}$/.test(input.body.token)) {
    throw new AdministrationValidationError("A valid Gemini preparation token is required.");
  }
  return executeWebUiPreparation({
    token: input.body.token,
    ...("acceptEstimatedAllowance" in input.body && { acceptEstimatedAllowance: true }),
    approvedBy: admin.participantId,
    readScope: async () => (await inspectLocalizationSynchronization({ actorUserId: input.actorUserId })).scope,
  });
}

/** Explicit approval records an immutable receipt; it does not touch any catalog. */
export async function approveAdminTranslationReview(
  input: { readonly actorUserId: string; readonly batchId: string; readonly body: unknown },
  deps = translationReviewApprovalDependencies,
) {
  const admin = await assertAdminActor(input.actorUserId);
  if (!input.body || typeof input.body !== "object" ||
    Object.keys(input.body).length !== 1 || !("reviewToken" in input.body) ||
    typeof input.body.reviewToken !== "string" || !/^[a-f0-9]{64}$/.test(input.body.reviewToken)) {
    throw new AdministrationValidationError("A valid translation review token is required.");
  }
  const plan = await deps.readPlan({ actorUserId: input.actorUserId });
  const batch = plan.reviewBatches?.find(({ id }) => id === input.batchId);
  if (!batch || batch.state !== "review" || batch.reviewToken !== input.body.reviewToken) {
    throw new WebUiMessagePackRevisionConflictError(
      "The review is no longer applicable or was already approved. Refresh before approving.",
    );
  }
  const receipt = {
    evidenceDigest: batch.evidenceDigest,
    approvedAt: new Date().toISOString(),
    approvedByParticipantId: admin.participantId,
  };
  const frozen = freezeRuntimeTranslationReview(batch);
  const approval = frozen
    ? await deps.recordApproval(receipt, frozen)
    : await deps.recordApproval(receipt);
  return { batchId: batch.id, approvedAt: approval.approvedAt };
}

/** Approve the exact currently reviewable set. Catalogs stay unchanged. */
export async function approveAdminBulkTranslationReview(
  input: { readonly actorUserId: string; readonly body: unknown },
  deps = translationReviewApprovalDependencies,
) {
  const admin = await assertAdminActor(input.actorUserId);
  if (!input.body || typeof input.body !== "object" ||
    Object.keys(input.body).some((key) => key !== "reviewToken" && key !== "confirmLanguageNeutral") ||
    !("reviewToken" in input.body) || typeof input.body.reviewToken !== "string" ||
    !/^[a-f0-9]{64}$/.test(input.body.reviewToken) ||
    ("confirmLanguageNeutral" in input.body && typeof input.body.confirmLanguageNeutral !== "boolean")) {
    throw new AdministrationValidationError("A valid bulk translation review token is required.");
  }
  const confirmLanguageNeutral = "confirmLanguageNeutral" in input.body && input.body.confirmLanguageNeutral === true;
  const plan = await deps.readPlan({ actorUserId: input.actorUserId });
  const bulk = plan.bulkReview;
  if (!bulk?.reviewToken || bulk.reviewToken !== input.body.reviewToken) {
    throw new WebUiMessagePackRevisionConflictError(
      "The bulk review is no longer applicable or was already approved. Refresh before approving.",
    );
  }
  if (bulk.languageNeutralConfirmationRequired && !confirmLanguageNeutral) {
    throw new AdministrationValidationError(
      "Language-neutral translations require explicit confirmation before bulk approval.",
    );
  }
  const batches = (plan.reviewBatches ?? []).filter((batch) =>
    isBulkApprovableReviewBatch(batch) &&
    (confirmLanguageNeutral || !isLanguageNeutralReviewBatch(batch)),
  );
  if (batches.length === 0) {
    throw new WebUiMessagePackRevisionConflictError(
      "The bulk review is no longer applicable or was already approved. Refresh before approving.",
    );
  }
  const approvedAt = new Date().toISOString();
  const approved: { batchId: string; approvedAt: string }[] = [];
  for (const batch of batches) {
    const receipt = {
      evidenceDigest: batch.evidenceDigest,
      approvedAt,
      approvedByParticipantId: admin.participantId,
    };
    const frozen = freezeRuntimeTranslationReview(batch);
    const approval = frozen
      ? await deps.recordApproval(receipt, frozen)
      : await deps.recordApproval(receipt);
    approved.push({ batchId: batch.id, approvedAt: approval.approvedAt });
  }
  return {
    approvedCount: approved.length,
    approvedAt,
    translationProviderCalls: 0 as const,
    batches: approved,
  };
}

/** Recompute the allowlisted plan and apply exactly one atomic selected update. */
export async function publishAdminPreparedWebUiTranslations(
  input: {
    readonly actorUserId: string;
    readonly languageId: string;
    readonly body: unknown;
  },
  deps: typeof preparedPublicationDependencies & LocalizationCatalogWriteGateDependencies & {
    readonly reviewContext?: typeof readTranslationReviewContext;
    readonly runtimeBaseline?: typeof readWebUiDiscoveryBaseline;
    readonly mergeRuntime?: typeof mergeFrozenRuntimeReviews;
    readonly withExpectedEpoch?: typeof runWithExpectedWebUiCatalogEpoch;
  } = preparedPublicationDependencies,
): Promise<LocalizationPreparedPublicationResult> {
  const admin = await assertAdminActor(input.actorUserId);
  if (
    !input.body ||
    typeof input.body !== "object" ||
    Object.keys(input.body).length !== 1 ||
    !("planToken" in input.body) ||
    typeof input.body.planToken !== "string" ||
    !/^[a-f0-9]{64}$/.test(input.body.planToken)
  ) {
    throw new AdministrationValidationError("A valid synchronization plan token is required.");
  }
  const record = (await deps.listLanguages()).find(
    (language) => language.languageId === input.languageId && language.enabled,
  );
  if (!record) throw new LanguageRegistryNotFoundError("Active language not found.");
  const writeMode = readLocalizationCatalogWriteMode(deps);
  const parentStatus = writeMode === "legacy"
    ? (await deps.activation(record.locale))?.status ?? null
    : null;
  const writeGate = await inspectLocalizationCatalogWriteGate(writeMode, record.locale, parentStatus, deps);
  if (writeGate.status.state !== "available") {
    throw new WebUiMessagePackRevisionConflictError(
      writeGate.blocker ?? "The prepared publication plan is no longer applicable. Check synchronization status again.",
    );
  }
  const [published, reviewContext] = await Promise.all([
    deps.published(record.locale),
    deps === preparedPublicationDependencies || deps.reviewContext
      ? (deps.reviewContext ?? readTranslationReviewContext)()
      : { batches: [], approvals: new Map() } satisfies TranslationReviewContext,
  ]);
  const packaged = deps.packaged(record.locale).messages;
  const target = {
    languageId: record.languageId,
    locale: record.locale,
    catalogs: deps.catalogInputs(),
    packaged,
    published,
    activation: writeGate.plannerActivation,
  };
  const staticReview = observeLocaleTranslationReview(reviewContext, target);
  const baseline = !("unavailable" in reviewContext && reviewContext.unavailable) &&
    (deps === preparedPublicationDependencies || deps.runtimeBaseline)
    ? await (deps.runtimeBaseline ?? readWebUiDiscoveryBaseline)() : null;
  const context = baseline?.status === "ready"
    ? await (deps.mergeRuntime ?? mergeFrozenRuntimeReviews)(reviewContext, target, staticReview)
        // A runtime receipt is never executable on a failed read. The separate
        // legacy evidence can still execute if its own token is unchanged.
        .catch(() => reviewContext)
    : reviewContext;
  const review = context === reviewContext ? staticReview : observeLocaleTranslationReview(context, target);
  const current = planReviewedWebUiPublication(target, context, review, writeGate.epoch);
  if (!published || !current?.plan.planToken || current.plan.planToken !== input.body.planToken) {
    throw new WebUiMessagePackRevisionConflictError(
      "The prepared publication plan is no longer applicable. Check synchronization status again.",
    );
  }
  const { operations } = current;
  const { epoch } = writeGate;
  const pack = await publishSelectedWebUiFromPackaged(
    {
      admin,
      published,
      packaged: createReviewedTargetTree(operations),
      updates: operations.map(({ path, value, expectedTarget }) => ({
        path,
        existingValue: expectedTarget ?? "",
        proposedValue: value,
      })),
      sourceReviews: operations.map(({ path, value, fingerprint }) => ({
        locale: published.locale, path, value, sourceFingerprint: fingerprint,
      })),
      verifiedOperations: new Map(operations.map((operation) => [operation.path, operation])),
    },
    epoch === undefined ? deps.persist : (write) =>
      (deps.withExpectedEpoch ?? runWithExpectedWebUiCatalogEpoch)(epoch, () => deps.persist(write)),
  );
  // Verify the exact post-image of the atomic write, not a later read that
  // could already reflect another administrator's valid publication.
  if (
    pack.packId !== published.packId ||
    pack.locale !== published.locale ||
    pack.status !== "published" ||
    pack.revision !== published.revision + 1 ||
    operations.some(
      ({ path, value, fingerprint, operationKey }) =>
        readWebUiStringLeaf(pack.messages, path) !== value ||
        pack.sourceFingerprintsByPath?.[path] !== fingerprint ||
        (operationKey && !pack.appliedTranslationReviewKeys?.includes(operationKey)),
    )
  ) {
    throw new Error("Could not verify the prepared publication post-image.");
  }
  return {
    locale: pack.locale,
    publishedKeyCount: operations.length,
    previousRevision: published.revision,
    publishedRevision: pack.revision,
    publishedAt: pack.updatedAt,
    reviewCount: current.plan.reviewCount,
    translationProviderCalls: 0,
    ...(current.plan.operationCounts ? { operationCounts: countTranslationOperations(operations) } : {}),
  };
}

export async function prepareAdminWebUiMessagePack(input: {
  readonly actorUserId: string;
  readonly locale: string;
  readonly scope: WebUiMessagePackPreparationScope;
}): Promise<WebUiMessagePackPreparation> {
  await assertAdminActor(input.actorUserId);
  const locale = await resolvePackLocale(input.locale);
  const selected = selectEnglishWebUiMessages(input.scope);
  const pack = await getWebUiMessagePackByLocale(locale);
  const publicReadiness = await assessWebUiCatalogReadinessForLocale({ locale });
  const participantReadiness = await assessWebUiCatalogReadinessForLocale({
    locale,
    scope: "participant",
  });
  const fullReadiness = await assessWebUiCatalogReadinessForLocale({
    locale,
    requiredPaths: collectStringPaths(loadBundledEnglishWebUiMessagePack()),
  });
  return {
    locale,
    scope: input.scope,
    source: "english-catalog",
    publicRequiredKeyCount: selected.publicRequiredKeyCount,
    participantRequiredKeyCount: selected.participantRequiredKeyCount,
    fullCatalogKeyCount: selected.fullCatalogKeyCount,
    pack: pack ? { status: pack.status, revision: pack.revision } : null,
    publicReadiness,
    participantReadiness,
    fullCatalog: {
      requiredKeyCount: fullReadiness.requiredKeyCount,
      missingKeyCount: fullReadiness.missingKeyCount,
      emptyKeyCount: fullReadiness.emptyKeyCount,
      dataReady: fullReadiness.dataReady,
    },
    messages: selected.messages,
  };
}
