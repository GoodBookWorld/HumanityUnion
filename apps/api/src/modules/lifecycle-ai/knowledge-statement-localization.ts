/**
 * HU-AI-07B — resolve published knowledge translations.
 * The corpus stays canonical. A locale pack is used only when it is published
 * and its stored English fingerprint matches the source version.
 */
import { normalizeLanguageRegistryLocaleKey, type WebUiMessageTree } from "@hu/types";
import { fingerprintWebUiEnglishLeaf } from "../web-ui-message-packs/web-ui-draft-builder.js";
import { classifyWebUiCatalogLeaves } from "../web-ui-message-packs/web-ui-leaf-reuse.js";
import { flattenWebUiCatalogLeaves } from "../web-ui-message-packs/web-ui-catalog-parity.js";
import { getPublishedWebUiMessagePackByLocale } from "../web-ui-message-packs/web-ui-message-pack.repository.js";
import { resolveAssistanceTextDirection } from "./external-assistance-response-contract.js";
import { platformKnowledgeStatementDigest } from "./platform-knowledge/bind-module.js";
import { knowledgeLocalizationEnglishLeaves } from "./platform-knowledge/localization-answer-key-manifest.js";

export type KnowledgeTranslationStatus = "source_english" | "english_fallback" | "localized" | "mixed";

export interface KnowledgeTranslationSnapshot {
  readonly locale: string;
  readonly values: Readonly<Record<string, string>>;
  readonly fingerprints: Readonly<Record<string, string>>;
}

export interface LocalizedKnowledgeText {
  readonly text: string;
  readonly language: string;
  readonly direction: "ltr" | "rtl";
  readonly status: Exclude<KnowledgeTranslationStatus, "mixed">;
}

const LRI = "\u2066";
const PDI = "\u2069";

let testSnapshot: KnowledgeTranslationSnapshot | null | undefined;

export function setPublishedKnowledgeTranslationsForTests(
  snapshot: KnowledgeTranslationSnapshot | null | undefined,
): void {
  testSnapshot = snapshot;
}

export function resetPublishedKnowledgeTranslationsForTests(): void {
  testSnapshot = undefined;
}

/** Fact keys use statementDigest. Every other sentence uses the English leaf fingerprint. */
export function knowledgeStatementSourceVersion(key: string, english: string): string {
  if (key.startsWith("platformKnowledge.fact.")) {
    return platformKnowledgeStatementDigest(english);
  }
  return fingerprintWebUiEnglishLeaf(english);
}

export function resolveLocalizedKnowledgeText(input: {
  readonly locale: string;
  readonly key: string;
  readonly english: string;
  readonly published: KnowledgeTranslationSnapshot | null;
  readonly sourceVersion?: string;
}): LocalizedKnowledgeText {
  const locale = input.locale.trim() || "en";
  const englishText: LocalizedKnowledgeText = {
    text: input.english,
    language: "en",
    direction: "ltr",
    status: locale === "en" ? "source_english" : "english_fallback",
  };
  if (locale === "en" || !input.published || input.published.locale !== locale) {
    return englishText;
  }
  const value = input.published.values[input.key];
  const sourceVersion = input.sourceVersion ?? knowledgeStatementSourceVersion(input.key, input.english);
  if (typeof value !== "string" || value.trim().length === 0) return englishText;
  if (input.published.fingerprints[input.key] !== sourceVersion) return englishText;
  return {
    text: value,
    language: locale,
    direction: resolveAssistanceTextDirection(locale),
    status: "localized",
  };
}

export function combineLocalizedKnowledgeText(
  parts: readonly LocalizedKnowledgeText[],
  joiner = "",
): {
  readonly text: string;
  readonly responseLanguage: string;
  readonly translationStatus: KnowledgeTranslationStatus;
  readonly direction: "ltr" | "rtl";
} {
  const present = parts.filter((part) => part.text.length > 0);
  if (present.length === 0) {
    return { text: "", responseLanguage: "en", translationStatus: "source_english", direction: "ltr" };
  }
  const localized = present.filter((part) => part.status === "localized");
  const english = present.filter((part) => part.status !== "localized");
  if (localized.length === 0) {
    const status = present.every((part) => part.status === "source_english")
      ? "source_english"
      : "english_fallback";
    return {
      text: present.map((part) => part.text).join(joiner),
      responseLanguage: "en",
      translationStatus: status,
      direction: "ltr",
    };
  }
  if (english.length === 0) {
    const language = localized[0]!.language;
    const same = localized.every((part) => part.language === language);
    return {
      text: present.map((part) => part.text).join(joiner),
      responseLanguage: same ? language : "mixed",
      translationStatus: same ? "localized" : "mixed",
      direction: localized[0]!.direction,
    };
  }
  const surroundingRtl = localized.some((part) => part.direction === "rtl");
  const text = present
    .map((part) =>
      surroundingRtl && part.language === "en" ? `${LRI}${part.text}${PDI}` : part.text,
    )
    .join(joiner);
  return {
    text,
    responseLanguage: "mixed",
    translationStatus: "mixed",
    direction: surroundingRtl ? "rtl" : "ltr",
  };
}

export async function loadPublishedKnowledgeTranslations(
  locale: string,
): Promise<KnowledgeTranslationSnapshot | null> {
  if (testSnapshot !== undefined) return testSnapshot;
  const normalized = locale.trim();
  if (!normalized || normalized === "en") return null;
  try {
    const pack = await getPublishedWebUiMessagePackByLocale(normalized);
    if (!pack || pack.status !== "published") return null;
    return {
      locale: pack.locale,
      values: Object.fromEntries(flattenWebUiCatalogLeaves(pack.messages)),
      fingerprints: { ...(pack.sourceFingerprintsByPath ?? {}) },
    };
  } catch {
    return null;
  }
}

export function classifyKnowledgeTranslationLeaves(input: {
  readonly published: KnowledgeTranslationSnapshot | null;
}): { readonly missing: number; readonly stale: number; readonly current: number } {
  const english = knowledgeLocalizationEnglishLeaves();
  const decisions = classifyWebUiCatalogLeaves({
    englishFlat: english,
    mongo: input.published ? (unflattenValues(input.published.values) as WebUiMessageTree) : null,
    mongoSourceFingerprintsByPath: input.published?.fingerprints ?? null,
    packaged: null,
    bundled: null,
  });
  let missing = 0;
  let stale = 0;
  let current = 0;
  for (const key of Object.keys(english)) {
    const decision = decisions.get(key);
    if (decision?.classification === "REUSE_CURRENT") current += 1;
    else if (decision?.classification === "STALE_SOURCE") stale += 1;
    else missing += 1;
  }
  return { missing, stale, current };
}

type PublishedKnowledgePack = Awaited<ReturnType<typeof getPublishedWebUiMessagePackByLocale>>;

let publishedPackReaderForTests: ((locale: string) => Promise<PublishedKnowledgePack>) | null = null;

/** Test seam for a repository read that throws. Production uses the published-pack repository. */
export function setPublishedKnowledgePackReaderForTests(
  reader: ((locale: string) => Promise<PublishedKnowledgePack>) | null,
): void {
  publishedPackReaderForTests = reader;
}

export type PublishedKnowledgeInspection =
  | {
      readonly status: "source_locale" | "unavailable";
      readonly locale: string;
      readonly published: false;
      readonly missing: null;
      readonly stale: null;
      readonly current: null;
    }
  | {
      readonly status: "no_published_pack";
      readonly locale: string;
      readonly published: false;
      readonly missing: number;
      readonly stale: number;
      readonly current: number;
    }
  | {
      readonly status: "published";
      readonly locale: string;
      readonly published: true;
      readonly missing: number;
      readonly stale: number;
      readonly current: number;
    };

/**
 * Read the published WEB UI pack for one locale and classify registered knowledge leaves.
 * A missing pack is a verified absence. A repository throw is unavailable data, not a missing translation.
 * Packaged and bundled catalogs are never treated as published.
 */
export async function inspectPublishedKnowledgeTranslations(
  locale: string,
): Promise<PublishedKnowledgeInspection> {
  const normalized = normalizeLanguageRegistryLocaleKey(locale);
  if (!normalized) {
    throw new Error("locale is required.");
  }
  if (normalized === "en") {
    return {
      status: "source_locale",
      locale: normalized,
      published: false,
      missing: null,
      stale: null,
      current: null,
    };
  }
  try {
    const reader = publishedPackReaderForTests ?? getPublishedWebUiMessagePackByLocale;
    const pack = await reader(normalized);
    if (!pack || pack.status !== "published") {
      const counts = classifyKnowledgeTranslationLeaves({ published: null });
      return {
        status: "no_published_pack",
        locale: normalized,
        published: false,
        missing: counts.missing,
        stale: counts.stale,
        current: counts.current,
      };
    }
    const counts = classifyKnowledgeTranslationLeaves({
      published: {
        locale: pack.locale,
        values: Object.fromEntries(flattenWebUiCatalogLeaves(pack.messages)),
        fingerprints: { ...(pack.sourceFingerprintsByPath ?? {}) },
      },
    });
    return {
      status: "published",
      locale: pack.locale,
      published: true,
      missing: counts.missing,
      stale: counts.stale,
      current: counts.current,
    };
  } catch {
    return {
      status: "unavailable",
      locale: normalized,
      published: false,
      missing: null,
      stale: null,
      current: null,
    };
  }
}

function unflattenValues(values: Readonly<Record<string, string>>): Record<string, unknown> {
  const root: Record<string, unknown> = {};
  for (const [pathKey, value] of Object.entries(values)) {
    const segments = pathKey.split(".");
    let cursor = root;
    for (let index = 0; index < segments.length - 1; index += 1) {
      const segment = segments[index] ?? "";
      const next = cursor[segment];
      if (next == null || typeof next !== "object" || Array.isArray(next)) cursor[segment] = {};
      cursor = cursor[segment] as Record<string, unknown>;
    }
    cursor[segments[segments.length - 1] ?? ""] = value;
  }
  return root;
}
