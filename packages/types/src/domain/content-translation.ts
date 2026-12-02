import type { LanguageCode } from "./language.js";

/**
 * Language Architecture Pack 01 — translated-content model.
 *
 * Original Content → preserved permanently.
 * Translation → separate representation.
 * Never overwrite the original with a machine translation.
 */

export type TranslationKind = "machine" | "human" | "author-approved";

export type TranslationFreshness = "current" | "stale" | "regenerating";

export type TranslationProviderId =
  | "deterministic"
  | "gemini"
  | "google_cloud"
  | "deepl"
  | (string & {});

/**
 * Vertical-slice + Pack 02G civic/public source kinds.
 * Task 03 adds explicit lifecycle kinds — do not overload lifecycle_stage.
 */
export type ContentTranslationSourceKind =
  | "initiative"
  | "collaborative_analysis"
  | "petition"
  | "lifecycle_stage"
  | "blog_post"
  | "discussion_comment"
  | "improvement_proposal"
  | "initiative_revision"
  | "decision_session"
  | "collective_decision"
  | "implementation_commitment"
  | "implementation_tracking"
  | "official_response"
  | "public_impact"
  | "civic_archive"
  | "civic_media"
  | "public_news";

/**
 * Reusable translated-content record.
 * Storage strategy may vary by domain (embedded, side collection, projection),
 * but the logical shape remains stable.
 */
export interface TranslatedContentRecord {
  readonly translationId: string;
  readonly sourceKind: ContentTranslationSourceKind;
  readonly sourceRecordId: string;
  /** Version / revision / content hash of the source at translation time. */
  readonly sourceVersion: string;
  readonly sourceLanguage: LanguageCode;
  readonly targetLanguage: LanguageCode;
  /** Structured or plain translated payload — never mutates the source record. */
  readonly translatedContent: Record<string, unknown> | string;
  readonly translationProvider: TranslationProviderId;
  readonly translationKind: TranslationKind;
  readonly createdAt: string;
  readonly updatedAt?: string;
  /** True when sourceVersion no longer matches the live original. */
  readonly stale: boolean;
  readonly freshness: TranslationFreshness;
  /**
   * STEP 15D.14.B.2 — hash of sourceVersion + locale + effective terminology
   * + policy version. Optional for historical rows (legacy_unversioned).
   */
  readonly localizationInputVersion?: string;
}

/**
 * Display resolution for public reading — never empty solely because translation is missing.
 */
export type ResolvedContentPresentationMode =
  | "preferred_translation"
  | "fallback_translation"
  | "original";

export interface ResolvedTranslatedDisplay<TContent = string> {
  readonly presentationMode: ResolvedContentPresentationMode;
  readonly content: TContent;
  readonly activeLanguage: LanguageCode;
  readonly originalLanguage: LanguageCode;
  readonly originalContent: TContent;
  readonly translation: TranslatedContentRecord | null;
  readonly isMachineTranslated: boolean;
  readonly isStale: boolean;
  /** When true, UI should offer View Original. */
  readonly canViewOriginal: boolean;
  /**
   * When true (e.g. translationPreference = ask), UI may offer switching
   * to a current translation while still defaulting to original.
   */
  readonly canViewTranslation: boolean;
}

/**
 * Explicit Author draft translation assistance request.
 * Must never silently replace controlled form values.
 */
export interface TranslateDraftRequest {
  readonly sourceRecordId: string;
  readonly sourceVersion: string;
  readonly sourceLanguage: LanguageCode;
  readonly targetLanguage: LanguageCode;
  readonly draftContent: Record<string, unknown> | string;
  readonly initiativeId?: string;
  readonly sourceKind?: ContentTranslationSourceKind;
}

export interface TranslateDraftResult {
  readonly workingTranslation: TranslatedContentRecord;
  /** Original draft payload unchanged. */
  readonly originalDraftContent: Record<string, unknown> | string;
  readonly originalLanguage: LanguageCode;
}

/**
 * Pack 02G / Step 06C.1 — how translation generation was requested.
 * Same engine/loader/provider/persistence; different locale eligibility gates.
 *
 * - `on_demand`: explicit/manual/user-triggered (enabled locale sufficient)
 * - `automatic_warm`: background Extended Localization warming
 *   (requires contentTranslationEnabled; unchanged contract)
 * - `search_discovery`: Search discovery compact CT warm
 *   (requires enabled + searchEnabled; independent of contentTranslationEnabled /
 *   WEB_UI / PLP / SEO / languageDataReady)
 */
export type ContentTranslationIntent =
  | "on_demand"
  | "automatic_warm"
  | "search_discovery";

/**
 * Canonical work identity for persistence uniqueness + future warm-job dedupe.
 * Matches Mongo unique index: sourceKind + sourceRecordId + sourceVersion + targetLanguage.
 */
export interface ContentTranslationWorkIdentity {
  readonly sourceKind: ContentTranslationSourceKind;
  readonly sourceRecordId: string;
  readonly sourceVersion: string;
  readonly targetLanguage: LanguageCode;
}

/**
 * Durable warm-request command (source-level).
 * Distinct from catalogue result events TranslationPublished / TranslationCorrected.
 *
 * Consumer reloads authoritative source + Registry targets at execution.
 * Do not embed translated text, provider prompts, private fields, or locale snapshots.
 */
export const CONTENT_TRANSLATION_WARM_REQUESTED = "ContentTranslationWarmRequested" as const;

export type ContentTranslationWarmRequestedCommandName =
  typeof CONTENT_TRANSLATION_WARM_REQUESTED;

/** Why a source-level warm was requested (observability only). */
export type ContentTranslationWarmReason =
  | "public_mutation"
  | "public_update"
  | "operator_manual"
  | "operator_backfill"
  /** Pack 08K.2.2 — gated residual retry of ready identities only. */
  | "operator_residual_retry"
  /** Step 06C.1 — Admin searchEnabled false→true Initiative discovery enqueue. */
  | "search_discovery_enable";

export interface ContentTranslationWarmRequestedCommand {
  readonly commandName: ContentTranslationWarmRequestedCommandName;
  readonly sourceKind: ContentTranslationSourceKind;
  readonly sourceRecordId: string;
  readonly requestedAt: string;
  readonly reason: ContentTranslationWarmReason;
  /**
   * Optional locale constraint (Pack 08K.2.2 residual retry).
   * When set, consumer intersects with Registry automatic targets and processes
   * ONLY these locales — never unrelated CURRENT/blocked identities.
   * Omit for normal mutation/backfill full Registry fan-out.
   */
  readonly targetLocales?: readonly LanguageCode[];
  /**
   * Pack 08K.2.6 — optional architecture retry basis recorded on the attempt
   * (e.g. EXACT_FAILURE_REASON_PROPAGATION_08K25). Observability / idempotency only.
   */
  readonly architectureRetryBasis?: string;
  /**
   * Source version this warm was requested for.
   * Optional so historical outbox rows without it remain readable.
   * Not backfilled onto legacy attempts.
   */
  readonly sourceVersion?: string;
}

/**
 * A source-equivalent value that is not substantive prose.
 * Short tokens, identifiers, numbers, URLs, acronyms, and short proper names
 * may stay unchanged. Multi-word sentences and longer prose may not.
 */
export function isLanguageIndependentSourceValue(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) {
    return true;
  }
  if (/^(https?:\/\/|mailto:)/i.test(trimmed)) {
    return true;
  }
  if (/^[0-9a-f]{8}-[0-9a-f-]{13,}$/i.test(trimmed)) {
    return true;
  }
  if (/^[\d\s.,:%+\-/]+$/.test(trimmed)) {
    return true;
  }
  const words = trimmed.split(/\s+/).filter(Boolean);
  if (/[.!?]/.test(trimmed) && words.length >= 2) {
    return false;
  }
  if (words.length >= 5) {
    return false;
  }
  if (words.length >= 2 && trimmed.length > 48) {
    return false;
  }
  if (/^[A-Za-z0-9_.:/@#-]{1,64}$/.test(trimmed)) {
    return true;
  }
  if (
    words.length <= 4 &&
    words.every(
      (word) =>
        /^[\p{Lu}][\p{L}\p{M}'’.-]{0,40}$/u.test(word) ||
        /^[A-Z0-9][A-Z0-9&.-]{0,16}$/.test(word),
    )
  ) {
    return true;
  }
  return false;
}

export type SubstantiveProseGap = {
  readonly path: string;
  readonly reason: "untranslated" | "malformed";
};

function pushGap(
  gaps: SubstantiveProseGap[],
  path: string,
  reason: SubstantiveProseGap["reason"],
): void {
  gaps.push({ path, reason });
}

function sameJsonStructure(source: unknown, translated: unknown, path: string, gaps: SubstantiveProseGap[]): void {
  if (typeof source === "string") {
    if (typeof translated !== "string") {
      pushGap(gaps, path, "malformed");
      return;
    }
    if (
      source.trim().length > 0 &&
      source.trim() === translated.trim() &&
      !isLanguageIndependentSourceValue(source)
    ) {
      pushGap(gaps, path, "untranslated");
    }
    return;
  }
  if (typeof source === "number" || typeof source === "boolean" || source == null) {
    if (source !== translated) {
      pushGap(gaps, path, "malformed");
    }
    return;
  }
  if (Array.isArray(source)) {
    if (!Array.isArray(translated) || translated.length !== source.length) {
      pushGap(gaps, path, "malformed");
      return;
    }
    source.forEach((item, index) => {
      sameJsonStructure(item, translated[index], `${path}[${index}]`, gaps);
    });
    return;
  }
  if (source && typeof source === "object") {
    if (!translated || typeof translated !== "object" || Array.isArray(translated)) {
      pushGap(gaps, path, "malformed");
      return;
    }
    const translatedRecord = translated as Record<string, unknown>;
    for (const [key, value] of Object.entries(source)) {
      sameJsonStructure(value, translatedRecord[key], `${path}.${key}`, gaps);
    }
  }
}

function gapForStringField(path: string, source: string, translated: string): SubstantiveProseGap | null {
  const sourceTrimmed = source.trim();
  const translatedTrimmed = translated.trim();
  if (!sourceTrimmed || sourceTrimmed !== translatedTrimmed) {
    return null;
  }
  const structured = sourceTrimmed.startsWith("{") || sourceTrimmed.startsWith("[");
  if (!structured) {
    return isLanguageIndependentSourceValue(sourceTrimmed)
      ? null
      : { path, reason: "untranslated" };
  }
  let sourceJson: unknown;
  let translatedJson: unknown;
  try {
    sourceJson = JSON.parse(sourceTrimmed) as unknown;
  } catch {
    return isLanguageIndependentSourceValue(sourceTrimmed)
      ? null
      : { path, reason: "untranslated" };
  }
  try {
    translatedJson = JSON.parse(translatedTrimmed) as unknown;
  } catch {
    return { path, reason: "malformed" };
  }
  const nested: SubstantiveProseGap[] = [];
  sameJsonStructure(sourceJson, translatedJson, path, nested);
  return nested[0] ?? null;
}

/**
 * Machine-translation gaps where a changed field must not conceal unchanged
 * substantive prose. Civic title keys may be exempt. Language-independent
 * values are not gaps.
 */
export function findSubstantiveUntranslatedProse(input: {
  readonly originalFields: Readonly<Record<string, string>>;
  readonly localizedFields: Readonly<Record<string, string>>;
  readonly exemptKeys?: readonly string[];
}): readonly SubstantiveProseGap[] {
  const exempt = new Set(input.exemptKeys ?? []);
  const gaps: SubstantiveProseGap[] = [];
  for (const [key, sourceValue] of Object.entries(input.originalFields)) {
    if (exempt.has(key) || typeof sourceValue !== "string" || !sourceValue.trim()) {
      continue;
    }
    const localized = input.localizedFields[key];
    if (typeof localized !== "string") {
      continue;
    }
    const structured = sourceValue.trim().startsWith("{") || sourceValue.trim().startsWith("[");
    if (structured && sourceValue.trim() === localized.trim()) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(sourceValue) as unknown;
      } catch {
        parsed = null;
      }
      if (parsed && typeof parsed === "object") {
        const nested: SubstantiveProseGap[] = [];
        sameJsonStructure(parsed, parsed, key, nested);
        gaps.push(...nested);
        continue;
      }
    }
    if (structured && sourceValue.trim() !== localized.trim()) {
      let sourceJson: unknown;
      try {
        sourceJson = JSON.parse(sourceValue) as unknown;
      } catch {
        const plain = gapForStringField(key, sourceValue, localized);
        if (plain) {
          gaps.push(plain);
        }
        continue;
      }
      let translatedJson: unknown;
      try {
        translatedJson = JSON.parse(localized) as unknown;
      } catch {
        gaps.push({ path: key, reason: "malformed" });
        continue;
      }
      sameJsonStructure(sourceJson, translatedJson, key, gaps);
      continue;
    }
    const plain = gapForStringField(key, sourceValue, localized);
    if (plain) {
      gaps.push(plain);
    }
  }
  return gaps;
}
