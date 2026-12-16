import type { MetadataRoute } from "next";
import {
  DEFAULT_PLATFORM_LANGUAGE,
  isSeoIndexableLanguage,
  normalizeLanguageRegistryLocaleKey,
  type PublicSeoLocaleRoutingCatalogEntry,
} from "@hu/types";

import { shouldDisallowSearchIndexing } from "../../platform-indexing";
import { countSitemapEntityResolves } from "../../system-health/sitemap-entity-resolve-count";
import {
  closeSitemapBuildObservation,
  emitSitemapBuildDiagnostic,
  openSitemapBuildObservation,
  readCurrentSitemapMemory,
} from "../../system-health/sitemap-build-diagnostic";
import { recordSitemapMemoryBoundary } from "../../system-health/web-memory-sampler";
import { resolvePublicSiteOrigin, toAbsolutePublicUrl } from "../public-site-url";
import { dedupeSitemapPathEntries } from "./dedupe-sitemap-entries";
import { buildPublicSeoLocalizedVariantPredicate } from "../public-seo-localized-eligibility-loader";
import {
  expandPublicSitemapEntriesForSeoLocales,
  listNonDefaultSeoLocales,
} from "./expand-public-sitemap-for-seo-locales";
import { shareInFlightPublicSitemapBuild } from "./sitemap-build-singleflight";
import { listBlogPostSitemapEntries } from "./providers/blog-posts";
import { listCivicArchiveSitemapEntries } from "./providers/civic-archive";
import type { CountryInventoryDiagnostic } from "../country-indexability";
import {
  listCountrySitemapEntries,
  loadEligibleCountrySitemapEntries,
} from "./providers/countries";
import { listInitiativeSitemapEntries } from "./providers/initiatives";
import { listKnowledgeArticleSitemapEntries } from "./providers/knowledge-articles";
import { listParticipantProfileSitemapEntries } from "./providers/participant-profiles";
import { listRegionSitemapEntries } from "./providers/regions";
import { listStaticPublicSitemapEntries } from "./providers/static-public-pages";
import type { SitemapPathEntry, SitemapProvider } from "./types";

export class SitemapProviderError extends Error {
  readonly providerId: string;

  constructor(providerId: string, cause: unknown) {
    const message = cause instanceof Error ? cause.message : String(cause);
    super(`Sitemap provider "${providerId}" failed: ${message}`);
    this.name = "SitemapProviderError";
    this.providerId = providerId;
  }
}

/**
 * Failure-isolation policy (Pack 02):
 * - Static + Country providers are local and always collected first.
 * - Each remote/dynamic provider is isolated: a failure omits that domain only.
 * - The completion diagnostic records the provider id. Exception text is not logged.
 * - Empty results from a successful provider are allowed (honest empty domain).
 */
async function collectProviderEntries(
  providerId: string,
  provider: SitemapProvider,
  failedProviderIds: string[],
): Promise<SitemapPathEntry[]> {
  try {
    const entries = await provider();
    return [...entries];
  } catch {
    failedProviderIds.push(providerId);
    return [];
  }
}

function listSeoIndexableLocalesFromCatalog(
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
 * One public Registry read per build, independent of the leader's React
 * request cache. Failures still produce canonical-only output.
 */
async function resolveSeoIndexableLocalesForSitemap(): Promise<readonly string[]> {
  try {
    const { loadPublicSeoRoutingCatalogSnapshot } =
      await import("../../../features/language/resolve-document-locale");
    const catalog = await loadPublicSeoRoutingCatalogSnapshot();
    return listSeoIndexableLocalesFromCatalog(catalog);
  } catch {
    return [];
  }
}

export async function collectPublicSitemapPathEntries(options?: {
  includeDynamicProviders?: boolean;
  /**
   * Step 07E — SEO-indexable Registry locales for expansion.
   * - omitted → fetch public Registry once (fail → no expansion)
   * - explicit undefined / [] → canonical locale-free only
   * - provided list → use as-is (tests / overrides)
   */
  readonly seoIndexableLocales?: readonly string[];
  /**
   * Page-specific eligibility. Production omits this and loads owner evidence.
   * Explicit `seoIndexableLocales` without this predicate keeps path expansion
   * for mechanics tests.
   */
  readonly isLocalizedVariantEligible?: (
    localeFreePath: string,
    locale: string,
  ) => boolean;
}): Promise<SitemapPathEntry[]> {
  const observation = openSitemapBuildObservation();
  recordSitemapMemoryBoundary("start");
  const failedProviderIds: string[] = [];
  let canonicalPathCount = 0;
  let seoLocaleCount = 0;
  let entityResolveCount = 0;
  let outcome: "completed" | "provider_failure" | "build_failure" = "completed";
  const memoryAtStart = readCurrentSitemapMemory();
  let memoryAfterInventory: ReturnType<typeof readCurrentSitemapMemory> | null = null;
  let memoryAfterEligibility: ReturnType<typeof readCurrentSitemapMemory> | null = null;
  let countryInventory: CountryInventoryDiagnostic | null = null;

  try {
    const includeDynamic = options?.includeDynamicProviders !== false;

    const staticEntries: SitemapPathEntry[] = listStaticPublicSitemapEntries();

    let canonical: SitemapPathEntry[];
    if (!includeDynamic) {
      canonical = dedupeSitemapPathEntries([...staticEntries, ...listCountrySitemapEntries()]);
    } else {
      const [countrySitemap, ...dynamicBatches] = await Promise.all([
        loadEligibleCountrySitemapEntries(),
        collectProviderEntries("blog-posts", listBlogPostSitemapEntries, failedProviderIds),
        collectProviderEntries("initiatives", listInitiativeSitemapEntries, failedProviderIds),
        collectProviderEntries(
          "knowledge-articles",
          listKnowledgeArticleSitemapEntries,
          failedProviderIds,
        ),
        collectProviderEntries("civic-archive", listCivicArchiveSitemapEntries, failedProviderIds),
        collectProviderEntries(
          "participant-profiles",
          listParticipantProfileSitemapEntries,
          failedProviderIds,
        ),
        collectProviderEntries("regions", listRegionSitemapEntries, failedProviderIds),
      ]);
      countryInventory = countrySitemap.diagnostic;
      canonical = dedupeSitemapPathEntries([
        ...staticEntries,
        ...countrySitemap.entries,
        ...dynamicBatches.flat(),
      ]);
    }
    memoryAfterInventory = readCurrentSitemapMemory();

    const explicitLocales = Boolean(
      options && Object.prototype.hasOwnProperty.call(options, "seoIndexableLocales"),
    );
    const seoLocales = explicitLocales
      ? (options?.seoIndexableLocales ?? [])
      : await resolveSeoIndexableLocalesForSitemap();

    let isLocalizedVariantEligible = options?.isLocalizedVariantEligible;
    const loaderWillRun =
      !isLocalizedVariantEligible && !explicitLocales && seoLocales.length > 0;
    if (loaderWillRun) {
      isLocalizedVariantEligible = await buildPublicSeoLocalizedVariantPredicate({
        localeFreePaths: canonical.map((entry) => entry.path),
        locales: seoLocales,
      });
    }
    memoryAfterEligibility = readCurrentSitemapMemory();
    canonicalPathCount = canonical.length;
    seoLocaleCount = seoLocales.length;
    entityResolveCount = loaderWillRun
      ? countSitemapEntityResolves(
          canonical.map((entry) => entry.path),
          seoLocales,
        )
      : 0;
    if (failedProviderIds.length > 0) {
      outcome = "provider_failure";
    }

    return expandPublicSitemapEntriesForSeoLocales({
      entries: canonical,
      seoIndexableLocales: seoLocales,
      defaultLocale: DEFAULT_PLATFORM_LANGUAGE,
      ...(isLocalizedVariantEligible ? { isLocalizedVariantEligible } : {}),
    });
  } catch (error) {
    outcome = "build_failure";
    throw error;
  } finally {
    emitSitemapBuildDiagnostic({
      observation,
      outcome,
      failedProviderIds,
      partialProviderIds: [],
      canonicalPathCount,
      seoLocaleCount,
      entityResolveCount,
      memoryAtStart,
      memoryAfterInventory,
      memoryAfterEligibility,
      countryInventory,
    });
    closeSitemapBuildObservation();
    recordSitemapMemoryBoundary("completion");
  }
}

export function toMetadataRouteSitemap(
  entries: readonly SitemapPathEntry[],
  origin: string = resolvePublicSiteOrigin(),
): MetadataRoute.Sitemap {
  if (!origin) {
    return [];
  }

  return entries.map((entry) => {
    const url = toAbsolutePublicUrl(entry.path, origin);
    return {
      url,
      ...(entry.lastModified !== undefined
        ? { lastModified: entry.lastModified }
        : {}),
    };
  });
}

function emitShortCircuitSitemapDiagnostic(
  outcome: "indexing_disallowed" | "origin_missing",
): void {
  const observation = openSitemapBuildObservation();
  recordSitemapMemoryBoundary("start");
  try {
    emitSitemapBuildDiagnostic({
      observation,
      outcome,
      failedProviderIds: [],
      partialProviderIds: [],
      canonicalPathCount: 0,
      seoLocaleCount: 0,
      entityResolveCount: 0,
      memoryAtStart: readCurrentSitemapMemory(),
      memoryAfterInventory: null,
      memoryAfterEligibility: null,
    });
  } finally {
    closeSitemapBuildObservation();
    recordSitemapMemoryBoundary("completion");
  }
}

/**
 * Identity for equivalent public sitemap builds.
 *
 * The indexing guard has already passed. Only the configured origin and
 * effective locale override affect equivalence, never request-specific data.
 */
export function publicSitemapBuildIdentity(
  options?: {
    readonly seoIndexableLocales?: readonly string[];
  },
  origin: string = resolvePublicSiteOrigin(),
): string {
  const hasExplicitLocales = Boolean(
    options && Object.prototype.hasOwnProperty.call(options, "seoIndexableLocales"),
  );
  return JSON.stringify([
    origin,
    hasExplicitLocales ? listNonDefaultSeoLocales(options?.seoIndexableLocales ?? []) : null,
  ]);
}

/**
 * Build the production sitemap inventory.
 *
 * Concurrent equivalent callers share one in-flight build (process-wide).
 * There is no settled-result cache: a later request after settlement starts
 * a fresh build.
 *
 * When indexing is disallowed, returns [] so staging/dev never advertise a
 * crawl inventory. When NEXT_PUBLIC_SITE_URL is unset, returns [] so Next.js
 * cannot absolutize paths against an arbitrary request Host.
 *
 * Step 07E — after canonical collection, expands PUBLIC_SEO_LOCALE_PATH_PATTERNS
 * entries for Registry enabled+seoIndexingEnabled locales (never `/en/...`).
 */
export async function buildPublicSitemap(options?: {
  readonly seoIndexableLocales?: readonly string[];
}): Promise<MetadataRoute.Sitemap> {
  if (shouldDisallowSearchIndexing()) {
    emitShortCircuitSitemapDiagnostic("indexing_disallowed");
    return [];
  }

  const origin = resolvePublicSiteOrigin();
  if (!origin) {
    emitShortCircuitSitemapDiagnostic("origin_missing");
    return [];
  }

  // Snapshot only the supported override. Never pass caller-owned options or
  // request inputs into the work shared across requests.
  const overrides =
    options && Object.prototype.hasOwnProperty.call(options, "seoIndexableLocales")
      ? { seoIndexableLocales: [...(options.seoIndexableLocales ?? [])] }
      : undefined;
  const identity = publicSitemapBuildIdentity(overrides, origin);
  return shareInFlightPublicSitemapBuild(identity, async () => {
    const entries = await collectPublicSitemapPathEntries(overrides);
    return toMetadataRouteSitemap(entries, origin);
  });
}
