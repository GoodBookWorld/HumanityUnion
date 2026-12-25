/**
 * Pack 02G Task 07C / 07E.1 / 08J / 08K.2.1 — post-provider structured
 * translation validation before persistence.
 *
 * Pack 08K.2.1 — throws ContentTranslationValidationError with reason codes.
 */

import type { ContentTranslationSourceKind, LanguageCode } from "@hu/types";
import { findSubstantiveUntranslatedProse } from "@hu/types";

import {
  CONTENT_TRANSLATION_CIVIC_TITLE_FIELDS,
  CONTENT_TRANSLATION_FIELD_ALLOWLIST,
  hasReliableContentSourceLanguage,
  isRedundantTargetLanguage,
} from "./content-translation-eligibility.js";
import { ContentTranslationValidationError } from "./content-translation-failure-metadata.js";
import {
  isNonTranslatableFieldKey,
  resolveAutomaticTranslationFieldKeys,
} from "./non-translatable-policy.js";
import { TranslationProviderError } from "./translation.config.js";

/**
 * Pack 1.2 — every eligible non-empty source field must have a non-empty
 * translated counterpart before CURRENT upsert. Optional/empty source fields
 * are skipped. Does not require prose change (title/prose validators cover that).
 */
export function assertEligibleSourceFieldsFullyTranslated(input: {
  readonly sourceKind: ContentTranslationSourceKind;
  readonly sourceFields: Readonly<Record<string, string>>;
  readonly translatedFields: Readonly<Record<string, string>>;
}): void {
  const eligibleKeys = resolveAutomaticTranslationFieldKeys({
    sourceFields: input.sourceFields,
    compatibilityAllowlist:
      CONTENT_TRANSLATION_FIELD_ALLOWLIST[input.sourceKind] as readonly string[],
  }).filter((key) => {
    const sourceValue = input.sourceFields[key];
    return typeof sourceValue === "string" && sourceValue.trim().length > 0;
  });

  for (const key of eligibleKeys) {
    const translatedValue =
      typeof input.translatedFields[key] === "string"
        ? input.translatedFields[key]!.trim()
        : "";
    if (!translatedValue) {
      throw new ContentTranslationValidationError(
        "MISSING_REQUIRED_PATH",
        `Translation provider omitted required eligible field "${key}".`,
        "malformed_response",
      );
    }
  }
}

/**
 * After structured JSON parse, before persistence.
 * Individual fields may stay identical (URLs, proper nouns); rejecting only when
 * every eligible non-empty source field is byte-identical to the translation.
 */
export function assertTranslatedProseChangedFromSource(input: {
  readonly sourceKind: ContentTranslationSourceKind;
  readonly sourceLanguage: LanguageCode;
  readonly targetLanguage: LanguageCode;
  readonly sourceFields: Readonly<Record<string, string>>;
  readonly translatedFields: Readonly<Record<string, string>>;
}): void {
  if (input.sourceLanguage === input.targetLanguage) {
    return;
  }

  const eligibleKeys = resolveAutomaticTranslationFieldKeys({
    sourceFields: input.sourceFields,
    compatibilityAllowlist:
      CONTENT_TRANSLATION_FIELD_ALLOWLIST[input.sourceKind] as readonly string[],
  }).filter((key) => {
    const sourceValue = input.sourceFields[key];
    return typeof sourceValue === "string" && sourceValue.trim().length > 0;
  });

  if (eligibleKeys.length === 0) {
    return;
  }

  const presentKeys = eligibleKeys.filter(
    (key) =>
      typeof input.translatedFields[key] === "string" &&
      input.translatedFields[key]!.trim().length > 0,
  );
  if (presentKeys.length === 0) {
    throw new ContentTranslationValidationError(
      "EMPTY_TRANSLATION",
      "Translation provider returned no eligible non-empty translated fields.",
      "malformed_response",
    );
  }

  const anyChanged = eligibleKeys.some((key) => {
    const sourceValue = input.sourceFields[key]!.trim();
    const translatedValue =
      typeof input.translatedFields[key] === "string"
        ? input.translatedFields[key]!.trim()
        : "";
    return translatedValue !== sourceValue;
  });

  if (!anyChanged && hasReliableContentSourceLanguage(input.sourceKind)) {
    throw new ContentTranslationValidationError(
      "UNCHANGED_SOURCE_PROSE",
      "Translation provider returned unchanged source text for all eligible fields.",
      "malformed_response",
    );
  }
}

/**
 * Designated civic titles may stay in the original spelling when another
 * eligible field changed. An unchanged title is rejected when it is the only
 * eligible field. No locale-specific exceptions.
 */
export function assertCivicTitleFieldsTranslatedFromSource(input: {
  readonly sourceKind: ContentTranslationSourceKind;
  readonly sourceLanguage: LanguageCode;
  readonly targetLanguage: LanguageCode;
  readonly sourceFields: Readonly<Record<string, string>>;
  readonly translatedFields: Readonly<Record<string, string>>;
}): void {
  if (input.sourceLanguage === input.targetLanguage) {
    return;
  }

  const eligibleKeys = resolveAutomaticTranslationFieldKeys({
    sourceFields: input.sourceFields,
    compatibilityAllowlist:
      CONTENT_TRANSLATION_FIELD_ALLOWLIST[input.sourceKind] as readonly string[],
  }).filter((key) => {
    const sourceValue = input.sourceFields[key];
    return typeof sourceValue === "string" && sourceValue.trim().length > 0;
  });
  const changedKeys = new Set(
    eligibleKeys.filter((key) => {
      const sourceValue = input.sourceFields[key]!.trim();
      const translatedValue =
        typeof input.translatedFields[key] === "string"
          ? input.translatedFields[key]!.trim()
          : "";
      return translatedValue.length > 0 && translatedValue !== sourceValue;
    }),
  );

  const titleKeys = CONTENT_TRANSLATION_CIVIC_TITLE_FIELDS[input.sourceKind] as readonly string[];
  for (const key of titleKeys) {
    const sourceValue = input.sourceFields[key];
    if (typeof sourceValue !== "string" || sourceValue.trim().length === 0) {
      continue;
    }
    const translatedValue =
      typeof input.translatedFields[key] === "string"
        ? input.translatedFields[key]!.trim()
        : "";
    if (!translatedValue) {
      throw new ContentTranslationValidationError(
        "MISSING_REQUIRED_PATH",
        `Translation provider omitted civic title/heading field "${key}".`,
        "malformed_response",
      );
    }
    if (translatedValue === sourceValue.trim()) {
      if (!hasReliableContentSourceLanguage(input.sourceKind)) {
        continue;
      }
      const anotherEligibleFieldChanged = eligibleKeys.some(
        (other) => other !== key && changedKeys.has(other),
      );
      if (anotherEligibleFieldChanged) {
        continue;
      }
      throw new ContentTranslationValidationError(
        "UNCHANGED_CIVIC_TITLE",
        `Translation provider left civic title/heading field "${key}" unchanged.`,
        "malformed_response",
      );
    }
  }
}

/**
 * A changed title or sibling field must not persist unchanged substantive prose.
 * Language-independent values and civic titles are exempt. Human approval does
 * not pass through this provider validator.
 */
export function assertSubstantiveProseTranslated(input: {
  readonly sourceKind: ContentTranslationSourceKind;
  readonly sourceLanguage?: LanguageCode;
  readonly targetLanguage?: LanguageCode;
  readonly sourceFields: Readonly<Record<string, string>>;
  readonly translatedFields: Readonly<Record<string, string>>;
}): void {
  if (
    input.sourceLanguage &&
    input.targetLanguage &&
    isRedundantTargetLanguage({
      sourceLanguage: input.sourceLanguage,
      targetLanguage: input.targetLanguage,
    })
  ) {
    return;
  }
  const gaps = findSubstantiveUntranslatedProse({
    originalFields: input.sourceFields,
    localizedFields: input.translatedFields,
    exemptKeys: CONTENT_TRANSLATION_CIVIC_TITLE_FIELDS[input.sourceKind],
  });
  const actionableGaps = hasReliableContentSourceLanguage(input.sourceKind)
    ? gaps
    : gaps.filter((gap) => gap.reason === "malformed");
  if (actionableGaps.length === 0) {
    return;
  }
  throw new ContentTranslationValidationError(
    "SUBSTANTIVE_PROSE_UNTRANSLATED",
    "Translation provider left substantive prose unchanged or malformed.",
    "malformed_response",
  );
}

/**
 * Structured JSON fields must parse and keep the source object/array shape.
 * This reuses the existing structure-matching rules and never invents missing prose.
 */
export function assertStructuredJsonIntegrity(input: {
  readonly sourceFields: Readonly<Record<string, string>>;
  readonly translatedFields: Readonly<Record<string, string>>;
}): void {
  const malformed = findSubstantiveUntranslatedProse({
    originalFields: input.sourceFields,
    localizedFields: input.translatedFields,
  }).filter((gap) => gap.reason === "malformed");
  if (malformed.length === 0) {
    for (const [key, sourceValue] of Object.entries(input.sourceFields)) {
      if (typeof sourceValue !== "string") continue;
      const trimmed = sourceValue.trim();
      if (!(trimmed.startsWith("{") || trimmed.startsWith("["))) continue;
      const translated = input.translatedFields[key];
      if (typeof translated !== "string" || !translated.trim()) {
        throw new ContentTranslationValidationError(
          "INVALID_PROVIDER_PAYLOAD",
          "Translation provider omitted a structured JSON field.",
          "malformed_response",
          null,
          null,
          "malformed_json",
        );
      }
      try {
        JSON.parse(trimmed);
        JSON.parse(translated);
      } catch {
        throw new ContentTranslationValidationError(
          "INVALID_PROVIDER_PAYLOAD",
          "Translation provider returned malformed structured JSON.",
          "malformed_response",
          null,
          null,
          "malformed_json",
        );
      }
    }
    return;
  }
  throw new ContentTranslationValidationError(
    "INVALID_PROVIDER_PAYLOAD",
    "Translation provider returned malformed or structurally inconsistent JSON.",
    "malformed_response",
    null,
    null,
    "malformed_json",
  );
}

/**
 * Keep only source projection keys that are AUTO_TRANSLATABLE.
 * Pack 08J — unknown semantic keys on the source bag are kept without a
 * central allowlist edit; NON_TRANSLATABLE keys and invented keys are dropped.
 */
export function filterTranslatedFieldsToSourceAllowlist(input: {
  readonly sourceKind: ContentTranslationSourceKind;
  readonly sourceFields: Readonly<Record<string, string>>;
  readonly translatedFields: Readonly<Record<string, string>>;
}): Record<string, string> {
  const eligible = new Set(
    resolveAutomaticTranslationFieldKeys({
      sourceFields: input.sourceFields,
      compatibilityAllowlist:
        CONTENT_TRANSLATION_FIELD_ALLOWLIST[input.sourceKind] as readonly string[],
    }),
  );
  const filtered: Record<string, string> = {};
  for (const [key, value] of Object.entries(input.translatedFields)) {
    if (typeof value !== "string") {
      continue;
    }
    if (isNonTranslatableFieldKey(key)) {
      continue;
    }
    if (!(key in input.sourceFields)) {
      continue;
    }
    if (!eligible.has(key)) {
      continue;
    }
    filtered[key] = value;
  }
  return filtered;
}

/** Re-export for callers that only import validation helpers. */
export { ContentTranslationValidationError, TranslationProviderError };
