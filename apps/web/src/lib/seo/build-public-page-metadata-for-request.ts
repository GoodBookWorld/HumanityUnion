/**
 * Step 07C.2 — request-aware public SEO canonical + hreflang adapter.
 *
 * Resolves self-canonical and language alternates from:
 * - locale-free entity canonical path (caller)
 * - current Pack 2.1 SEO document resolution (request headers / URL)
 * - request-cached public Language Registry catalog
 *
 * No provider / CT / PLP work. Sync `buildPublicPageMetadata` remains the emitter.
 */

import type { Metadata } from "next";
import { cache } from "react";
import {
  DEFAULT_PLATFORM_LANGUAGE,
  isSeoIndexableLanguage,
  normalizeLanguageRegistryLocaleKey,
  type PublicSeoLocaleRoutingCatalogEntry,
} from "@hu/types";

import {
  listPublicSeoRoutingCatalogForRequest,
  loadPublicSeoRoutingCatalogSnapshot,
  readPublicSeoMetadataEquivalenceSignals,
  resolvePublicSeoLocaleDocumentForRequest,
  type PublicSeoMetadataEquivalenceSignals,
} from "../../features/language/resolve-document-locale";
import {
  buildPublicPageMetadata,
  type BuildPublicPageMetadataInput,
} from "./build-public-page-metadata";
import {
  resolvePublicSeoHreflangPaths,
  resolvePublicSeoSelfCanonicalPath,
  toNextMetadataLanguageAlternates,
} from "./hreflang-policy";
import { buildPublicSeoLocalizedVariantPredicate } from "./public-seo-localized-eligibility-loader";
import {
  acquireSeoMetadataEligibilityPermit,
  releaseSeoMetadataEligibilityPermit,
} from "./seo-metadata-eligibility-gate";
import { shareInFlightSeoMetadataResolution, seoMetadataEquivalenceKey } from "./seo-metadata-inflight-dedupe";
import { withSeoMetadataOperation } from "../system-health/web-memory-sampler";
import {
  normalizeCanonicalPath,
  resolvePublicSiteOrigin,
  toAbsolutePublicUrl,
} from "./public-site-url";

export type ResolvePublicSeoMetadataDocumentPathsInput = {
  /** Locale-free entity path, e.g. `/initiatives/public/{id}`. */
  readonly localeFreeCanonicalPath: string;
  /** Optional catalog override for tests. */
  readonly catalog?: readonly PublicSeoLocaleRoutingCatalogEntry[];
  /** Optional document overrides for deterministic tests. */
  readonly urlLocaleSegment?: string | null;
  readonly pathname?: string | null;
  /**
   * Signals already read in the caller's request context.
   * When set, the shared resolution does not call `headers()` or `cookies()`.
   */
  readonly capturedSignals?: PublicSeoMetadataEquivalenceSignals;
  /** Skip React `cache()` so a shared resolution does not use another request's store. */
  readonly useUncachedCatalog?: boolean;
  /**
   * Page-specific localized eligibility. Production (no catalog override)
   * loads owner evidence. Tests that pass `catalog` keep route-level alternates
   * unless they supply this predicate.
   */
  readonly isLocalizedVariantEligible?: (
    localeFreePath: string,
    locale: string,
  ) => boolean;
};

export type ResolvedPublicSeoMetadataDocumentPaths = {
  readonly localeFreePath: string;
  readonly selfCanonicalPath: string;
  /** Null when alternates must not be emitted (outside perimeter / empty / failure). */
  readonly languageAlternates: Readonly<Record<string, string>> | null;
  /**
   * Locale-prefixed request whose page has no authoritative localized
   * representation. Canonical collapses to the locale-free document and the
   * response must not be indexed as its own localized document.
   */
  readonly suppressLocalizedIndexing: boolean;
};

function listSeoIndexableLocales(
  catalog: readonly PublicSeoLocaleRoutingCatalogEntry[],
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const row of catalog) {
    if (
      !isSeoIndexableLanguage({
        enabled: row.enabled === true,
        seoIndexingEnabled: row.seoIndexingEnabled === true,
      })
    ) {
      continue;
    }
    const locale = row.locale.trim();
    const key = normalizeLanguageRegistryLocaleKey(locale);
    if (!locale || !key || seen.has(key)) {
      continue;
    }
    seen.add(key);
    out.push(locale);
  }
  return out.sort((a, b) => a.localeCompare(b));
}

/**
 * Derive self-canonical + hreflang paths for the current request.
 */
function hasExplicitMetadataIdentity(input: ResolvePublicSeoMetadataDocumentPathsInput): boolean {
  return (
    Object.prototype.hasOwnProperty.call(input, "catalog") ||
    Object.prototype.hasOwnProperty.call(input, "isLocalizedVariantEligible") ||
    Object.prototype.hasOwnProperty.call(input, "urlLocaleSegment") ||
    Object.prototype.hasOwnProperty.call(input, "pathname") ||
    Object.prototype.hasOwnProperty.call(input, "capturedSignals")
  );
}

export async function resolvePublicSeoMetadataDocumentPaths(
  input: ResolvePublicSeoMetadataDocumentPathsInput,
): Promise<ResolvedPublicSeoMetadataDocumentPaths> {
  if (hasExplicitMetadataIdentity(input)) {
    return withSeoMetadataOperation(() => resolvePublicSeoMetadataDocumentPathsUncounted(input));
  }
  return resolveRequestDocumentPaths(normalizeCanonicalPath(input.localeFreeCanonicalPath));
}

// Metadata and the server-rendered share controls can reuse the same SEO decision
// within a render. The underlying equivalence gate still coalesces matching requests.
const resolveRequestDocumentPaths = cache(async (localeFreePath: string) =>
  withSeoMetadataOperation(async () => {
    const signals = await readPublicSeoMetadataEquivalenceSignals();
    return shareInFlightSeoMetadataResolution(
      seoMetadataEquivalenceKey(localeFreePath, signals),
      () =>
        resolvePublicSeoMetadataDocumentPathsUncounted({
          localeFreeCanonicalPath: localeFreePath,
          capturedSignals: signals,
          useUncachedCatalog: true,
        }),
    );
  }),
);

async function resolvePublicSeoMetadataDocumentPathsUncounted(
  input: ResolvePublicSeoMetadataDocumentPathsInput,
): Promise<ResolvedPublicSeoMetadataDocumentPaths> {
  const localeFreePath = normalizeCanonicalPath(input.localeFreeCanonicalPath);
  let metadataEligibilityPermitHeld = false;

  try {
    const hasCatalogOverride = Object.prototype.hasOwnProperty.call(input, "catalog");
    const catalog = hasCatalogOverride
      ? (input.catalog ?? [])
      : input.useUncachedCatalog === true
        ? await loadPublicSeoRoutingCatalogSnapshot()
        : await listPublicSeoRoutingCatalogForRequest();

    // Explicit empty catalog → no invented alternates; locale-free canonical.
    if (hasCatalogOverride && catalog.length === 0) {
      return {
        localeFreePath,
        selfCanonicalPath: localeFreePath,
        languageAlternates: null,
        suppressLocalizedIndexing: false,
      };
    }

    const captured = input.capturedSignals;
    const document = await resolvePublicSeoLocaleDocumentForRequest({
      catalog,
      ...(captured
        ? {
            pathname: captured.pathname,
            urlLocaleSegment: captured.urlLocaleSegment,
            huLangCookie: captured.huLangCookie,
            acceptLanguageHeader: captured.acceptLanguage,
          }
        : {}),
      ...(!captured && Object.prototype.hasOwnProperty.call(input, "urlLocaleSegment")
        ? { urlLocaleSegment: input.urlLocaleSegment }
        : {}),
      ...(!captured && Object.prototype.hasOwnProperty.call(input, "pathname")
        ? { pathname: input.pathname }
        : {}),
    });

    let seoLocales = listSeoIndexableLocales(catalog);
    let suppressLocalizedIndexing = false;

    const explicitEligibility = Object.prototype.hasOwnProperty.call(
      input,
      "isLocalizedVariantEligible",
    );
    // One permit per metadata resolution. Sitemap calls the predicate directly
    // and must not take this permit. Do not acquire again inside the predicate.
    let eligibility = explicitEligibility ? input.isLocalizedVariantEligible : undefined;
    if (!explicitEligibility && !hasCatalogOverride) {
      await acquireSeoMetadataEligibilityPermit();
      metadataEligibilityPermitHeld = true;
      eligibility = await buildPublicSeoLocalizedVariantPredicate({
        localeFreePaths: [localeFreePath],
        locales: seoLocales,
      });
    }

    if (eligibility) {
      seoLocales = seoLocales.filter((locale) => eligibility(localeFreePath, locale));
      const documentLocaleKey = document.normalizedLocale
        ? normalizeLanguageRegistryLocaleKey(document.normalizedLocale)
        : "";
      const documentEligible =
        documentLocaleKey.length > 0 &&
        seoLocales.some(
          (locale) => normalizeLanguageRegistryLocaleKey(locale) === documentLocaleKey,
        );
      if (document.isLocalePrefixedDocument === true && !documentEligible) {
        suppressLocalizedIndexing = true;
      }
    }

    const selfCanonicalPath = suppressLocalizedIndexing
      ? localeFreePath
      : resolvePublicSeoSelfCanonicalPath({
          localeFreePath,
          isLocalePrefixedDocument: document.isLocalePrefixedDocument === true,
          documentLocale: document.normalizedLocale,
          defaultLocale: DEFAULT_PLATFORM_LANGUAGE,
        });

    const hreflang = resolvePublicSeoHreflangPaths({
      localeFreePath,
      seoIndexableLocales: seoLocales,
      defaultLocale: DEFAULT_PLATFORM_LANGUAGE,
    });

    if (!hreflang.emitLanguageAlternates) {
      return {
        localeFreePath,
        selfCanonicalPath,
        languageAlternates: null,
        suppressLocalizedIndexing,
      };
    }

    const origin = resolvePublicSiteOrigin();
    const languageAlternates = toNextMetadataLanguageAlternates(hreflang, (path) =>
      toAbsolutePublicUrl(path, origin),
    );

    return {
      localeFreePath,
      selfCanonicalPath,
      languageAlternates,
      suppressLocalizedIndexing,
    };
  } catch {
    return {
      localeFreePath,
      selfCanonicalPath: localeFreePath,
      languageAlternates: null,
      suppressLocalizedIndexing: false,
    };
  } finally {
    if (metadataEligibilityPermitHeld) {
      metadataEligibilityPermitHeld = false;
      releaseSeoMetadataEligibilityPermit();
    }
  }
}

/**
 * Async metadata builder: locale-free entity path in, request-aware canonical +
 * hreflang out. Page migrations (07C.3) should prefer this over the sync builder.
 */
export async function buildPublicPageMetadataForRequest(
  input: BuildPublicPageMetadataInput & {
    readonly localeFreeCanonicalPath?: string;
    readonly catalog?: readonly PublicSeoLocaleRoutingCatalogEntry[];
    readonly urlLocaleSegment?: string | null;
    readonly pathname?: string | null;
    readonly isLocalizedVariantEligible?: (
      localeFreePath: string,
      locale: string,
    ) => boolean;
  },
): Promise<Metadata> {
  const localeFreeCanonicalPath = normalizeCanonicalPath(
    input.localeFreeCanonicalPath ?? input.canonicalPath,
  );

  const resolved = await resolvePublicSeoMetadataDocumentPaths({
    localeFreeCanonicalPath,
    ...(Object.prototype.hasOwnProperty.call(input, "catalog")
      ? { catalog: input.catalog }
      : {}),
    ...(Object.prototype.hasOwnProperty.call(input, "urlLocaleSegment")
      ? { urlLocaleSegment: input.urlLocaleSegment }
      : {}),
    ...(Object.prototype.hasOwnProperty.call(input, "pathname")
      ? { pathname: input.pathname }
      : {}),
    ...(Object.prototype.hasOwnProperty.call(input, "isLocalizedVariantEligible")
      ? { isLocalizedVariantEligible: input.isLocalizedVariantEligible }
      : {}),
  });

  return buildPublicPageMetadata({
    ...input,
    canonicalPath: resolved.selfCanonicalPath,
    languageAlternates: resolved.languageAlternates,
    ...(resolved.suppressLocalizedIndexing ? { indexable: false } : {}),
  });
}
