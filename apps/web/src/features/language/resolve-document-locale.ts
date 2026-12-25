/**
 * Production Completion Pack 02C Task 02 — server document locale resolution.
 * Pack 2.1 / 2.1A — SEO URL locale wins over cookie / Accept-Language / prefs.
 *
 * Uses the shared `@hu/types` catalog resolver (same precedence as API).
 * Does not use legacy base-tag collapse helpers for html lang/dir.
 *
 * Authenticated Participant interfaceLanguage is applied on API requests via
 * `runtimeLocaleMiddleware`. Web SSR cannot read API host-only auth cookies,
 * so HTML uses cookie + Accept-Language against the enabled public catalog
 * unless a validated SEO URL locale is present.
 *
 * Pack 02C Hotfix 01 — server-only (imports next/headers). Import only from
 * server entrypoints such as `app/layout.tsx`. Never re-export from client/shared
 * barrels (e.g. `features/language/index.ts`).
 */

import {
  ENGLISH_RUNTIME_LOCALE_FALLBACK,
  HU_LANG_COOKIE_NAME,
  resolvePublicSeoLocaleDocument,
  type LanguageRegistryPublicListResponse,
  type PublicSeoLocaleDocumentResolution,
  type PublicSeoLocaleRoutingCatalogEntry,
  type ResolvedRuntimeLocale,
  type RuntimeLocaleCatalogEntry,
} from "@hu/types";
import { cookies, headers } from "next/headers";
import { cache } from "react";

import { API_BASE_URL } from "../../lib/api-base-url";
import {
  beginWebAllocation,
  endWebAllocation,
  noteWebAllocationResponse,
  readWebAllocationJson,
} from "../../lib/system-health/web-request-allocation-diagnostic";
import {
  HU_PATHNAME_HEADER,
  HU_URL_LOCALE_SEGMENT_HEADER,
} from "./public-seo-locale-headers";
import { resolveUrlLocaleSegmentFromRequestSignals } from "./public-seo-locale-request";

const ENGLISH_ONLY_CATALOG: readonly PublicSeoLocaleRoutingCatalogEntry[] = [
  {
    languageId: "lang-en",
    locale: "en",
    textDirection: "ltr",
    aliases: [],
    enabled: true,
    seoIndexingEnabled: true,
  },
];

function toSeoRoutingCatalog(
  catalog: readonly RuntimeLocaleCatalogEntry[],
): PublicSeoLocaleRoutingCatalogEntry[] {
  return catalog.map((row) => {
    const maybe = row as Partial<PublicSeoLocaleRoutingCatalogEntry>;
    return {
      languageId: row.languageId,
      locale: row.locale,
      textDirection: row.textDirection,
      aliases: row.aliases,
      enabled: maybe.enabled !== false,
      seoIndexingEnabled: maybe.seoIndexingEnabled === true,
    };
  });
}

async function fetchEnabledLocaleCatalogUncached(): Promise<
  readonly PublicSeoLocaleRoutingCatalogEntry[]
> {
  const allocation = beginWebAllocation("registry");
  try {
    const response = await fetch(`${API_BASE_URL}/api/v1/languages`, {
      method: "GET",
      cache: "no-store",
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(2_500),
    });
    if (allocation) noteWebAllocationResponse(allocation, response);
    if (!response.ok) {
      return ENGLISH_ONLY_CATALOG;
    }
    const envelope = (allocation
      ? await readWebAllocationJson(response, allocation)
      : await response.json()) as {
      success?: boolean;
      data?: LanguageRegistryPublicListResponse;
    };
    const languages = envelope.data?.languages;
    if (!Array.isArray(languages) || languages.length === 0) {
      return ENGLISH_ONLY_CATALOG;
    }
    return languages.map((row) => ({
      languageId: row.languageId,
      locale: row.locale,
      textDirection: row.textDirection,
      aliases: [...row.aliases],
      enabled: true,
      seoIndexingEnabled: row.seoIndexingEnabled === true,
    }));
  } catch {
    return ENGLISH_ONLY_CATALOG;
  } finally {
    if (allocation) endWebAllocation(allocation);
  }
}

/**
 * Reset 03D — request-scoped dedupe so layout + /media share one Registry fetch.
 * Not a process-lifetime cache (Admin enable/disable still propagates next request).
 */
const fetchEnabledLocaleCatalog = cache(fetchEnabledLocaleCatalogUncached);

/**
 * Step 07C.2 — request-cached public SEO routing catalog (enabled languages +
 * seoIndexingEnabled). Same fetch as document-locale / layout — no extra network
 * path when called in the same React request after locale resolution.
 */
export async function listPublicSeoRoutingCatalogForRequest(): Promise<
  readonly PublicSeoLocaleRoutingCatalogEntry[]
> {
  return fetchEnabledLocaleCatalog();
}

/**
 * One Registry catalog fetch with no React request cache.
 * Cross-request SEO dedupe uses this so a shared resolution does not borrow
 * another request's `cache()` store.
 */
export async function loadPublicSeoRoutingCatalogSnapshot(): Promise<
  readonly PublicSeoLocaleRoutingCatalogEntry[]
> {
  return fetchEnabledLocaleCatalogUncached();
}

export type PublicSeoMetadataEquivalenceSignals = {
  readonly pathname: string | null;
  readonly urlLocaleSegment: string | null;
  readonly huLangCookie: string | null;
  readonly acceptLanguage: string | null;
};

function blankToNull(value: string | null | undefined): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Read the request fields that the SEO document resolver consumes.
 * Called in the caller's request context, before any shared promise starts.
 * Authentication, draft mode, and the Host header are not part of this result.
 */
export async function readPublicSeoMetadataEquivalenceSignals(): Promise<PublicSeoMetadataEquivalenceSignals> {
  let pathname: string | null = null;
  let urlLocaleSegment: string | null = null;
  let acceptLanguage: string | null = null;
  let huLangCookie: string | null = null;

  try {
    const headerStore = await headers();
    pathname = headerStore.get(HU_PATHNAME_HEADER);
    urlLocaleSegment = headerStore.get(HU_URL_LOCALE_SEGMENT_HEADER);
    acceptLanguage = headerStore.get("accept-language");
  } catch {
    // Outside a request context (tests / build).
  }

  try {
    const cookieStore = await cookies();
    huLangCookie = cookieStore.get(HU_LANG_COOKIE_NAME)?.value ?? null;
  } catch {
    // Outside a request context (tests / build).
  }

  return {
    pathname: blankToNull(pathname),
    urlLocaleSegment: blankToNull(urlLocaleSegment),
    huLangCookie: blankToNull(huLangCookie),
    acceptLanguage: blankToNull(acceptLanguage),
  };
}

/**
 * Pack 2.1A — recover URL locale for root SSR without child `[locale]` params.
 * Pathname (via shared SEO parser) wins over the explicit segment header.
 */
async function readUrlLocaleSegment(overrides?: {
  readonly urlLocaleSegment?: string | null;
  readonly pathname?: string | null;
}): Promise<string | null> {
  // Layout / unit callers that pass only `urlLocaleSegment` keep that contract.
  if (
    overrides &&
    Object.prototype.hasOwnProperty.call(overrides, "urlLocaleSegment") &&
    !Object.prototype.hasOwnProperty.call(overrides, "pathname")
  ) {
    const direct = overrides.urlLocaleSegment;
    return typeof direct === "string" && direct.trim().length > 0 ? direct.trim() : null;
  }

  let pathname: string | null | undefined = overrides?.pathname;
  let segmentHeader: string | null | undefined = overrides?.urlLocaleSegment;

  const needPathname = pathname === undefined;
  const needSegment = segmentHeader === undefined;

  if (needPathname || needSegment) {
    try {
      const headerStore = await headers();
      if (needPathname) {
        pathname = headerStore.get(HU_PATHNAME_HEADER);
      }
      if (needSegment) {
        segmentHeader = headerStore.get(HU_URL_LOCALE_SEGMENT_HEADER);
      }
    } catch {
      // Outside a request context (tests / build).
    }
  }

  return resolveUrlLocaleSegmentFromRequestSignals({
    pathname: pathname ?? null,
    urlLocaleSegmentHeader: segmentHeader ?? null,
  });
}

/**
 * Pack 2.1 / 2.1A — full public SEO locale document resolution for the current request.
 */
export async function resolvePublicSeoLocaleDocumentForRequest(overrides?: {
  readonly urlLocaleSegment?: string | null;
  readonly pathname?: string | null;
  readonly huLangCookie?: string | null;
  readonly acceptLanguageHeader?: string | null;
  readonly catalog?: readonly RuntimeLocaleCatalogEntry[];
  readonly authenticated?: boolean;
  readonly participantInterfaceLanguage?: string | null;
}): Promise<PublicSeoLocaleDocumentResolution> {
  const catalog = toSeoRoutingCatalog(
    overrides?.catalog ?? (await fetchEnabledLocaleCatalog()),
  );
  const segmentOverrides: {
    urlLocaleSegment?: string | null;
    pathname?: string | null;
  } = {};
  if (overrides && Object.prototype.hasOwnProperty.call(overrides, "pathname")) {
    segmentOverrides.pathname = overrides.pathname;
  }
  if (overrides && Object.prototype.hasOwnProperty.call(overrides, "urlLocaleSegment")) {
    segmentOverrides.urlLocaleSegment = overrides.urlLocaleSegment;
  }

  const urlLocaleSegment = await readUrlLocaleSegment(
    Object.keys(segmentOverrides).length > 0 ? segmentOverrides : undefined,
  );

  let huLangCookie = overrides?.huLangCookie ?? null;
  let acceptLanguageHeader = overrides?.acceptLanguageHeader ?? null;

  if (overrides?.huLangCookie === undefined || overrides?.acceptLanguageHeader === undefined) {
    try {
      if (overrides?.huLangCookie === undefined) {
        const cookieStore = await cookies();
        huLangCookie = cookieStore.get(HU_LANG_COOKIE_NAME)?.value ?? null;
      }
      if (overrides?.acceptLanguageHeader === undefined) {
        const headerStore = await headers();
        acceptLanguageHeader = headerStore.get("accept-language");
      }
    } catch {
      // Outside a request context (tests / build) — keep overrides / nulls.
    }
  }

  return resolvePublicSeoLocaleDocument({
    urlLocaleSegment,
    catalog,
    runtime: {
      authenticated: overrides?.authenticated === true,
      participantInterfaceLanguage: overrides?.participantInterfaceLanguage ?? null,
      huLangCookie,
      acceptLanguageHeader,
    },
  });
}

/**
 * Resolve document locale for the current Next.js request (server-only).
 * Pure catalog precedence — resolved on the server before paint.
 * Pack 2.1A — SEO URL locale (pathname/header) overrides cookie / Accept-Language.
 */
async function resolveDocumentHtmlLocaleUncached(overrides?: {
  readonly urlLocaleSegment?: string | null;
  readonly pathname?: string | null;
  readonly huLangCookie?: string | null;
  readonly acceptLanguageHeader?: string | null;
  readonly catalog?: readonly RuntimeLocaleCatalogEntry[];
  readonly authenticated?: boolean;
  readonly participantInterfaceLanguage?: string | null;
}): Promise<ResolvedRuntimeLocale> {
  const document = await resolvePublicSeoLocaleDocumentForRequest(overrides);
  return document.effectiveLocale;
}

/**
 * No-argument calls are the current request's document locale.
 * Root layout and next-intl both use that form. Override objects stay
 * uncached because they are caller-specific.
 */
const resolveDocumentHtmlLocaleFromRequest = cache(() => resolveDocumentHtmlLocaleUncached());

export async function resolveDocumentHtmlLocale(
  overrides?: {
    readonly urlLocaleSegment?: string | null;
    readonly pathname?: string | null;
    readonly huLangCookie?: string | null;
    readonly acceptLanguageHeader?: string | null;
    readonly catalog?: readonly RuntimeLocaleCatalogEntry[];
    readonly authenticated?: boolean;
    readonly participantInterfaceLanguage?: string | null;
  },
): Promise<ResolvedRuntimeLocale> {
  if (overrides === undefined) {
    return resolveDocumentHtmlLocaleFromRequest();
  }
  return resolveDocumentHtmlLocaleUncached(overrides);
}

export function englishDocumentLocaleFallback(): ResolvedRuntimeLocale {
  return ENGLISH_RUNTIME_LOCALE_FALLBACK;
}
