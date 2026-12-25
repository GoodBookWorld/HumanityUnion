/**
 * Loads page-specific localized SEO evidence from existing public resolvers.
 * Does not enqueue translation, mutate Registry flags, or invent a Knowledge body owner.
 *
 * Each page family fetches only the evidence its eligibility rule reads.
 * Each predicate schedules at most 8 unfinished evidence jobs. Separately,
 * the process-wide gate shares identical in-flight fetches and caps active
 * requests at 8. This loader does not cache settled results across predicates.
 */

import {
  CANONICAL_LEGAL_SOURCE_VERSIONS,
  type ContentTranslationSourceKind,
  type LegalDocumentType,
} from "@hu/types";

import { API_BASE_URL } from "../api-base-url";
import { CIVIC_MEDIA_RECORD_ID } from "../../features/civic-media-center/civic-media-canonical-editorial";
import { resolveLocalizedBrandForLocale } from "../../features/brand-localization/resolve-localized-brand";
import { resolveLocalizedLegalBody } from "../../features/legal/resolve-localized-legal-body";
import {
  classifyPublicSeoLocalizedPageFamily,
  isPublicSeoLocalizedVariantEligible,
  type PublicSeoLocalizedPageEvidence,
} from "./public-seo-localized-eligibility";
import { runSeoEvidenceFetch } from "./seo-evidence-fetch-gate";
import { withSeoEligibilityOperation } from "../system-health/web-memory-sampler";
import {
  beginWebAllocation,
  endWebAllocation,
  noteWebAllocationResponse,
  readWebAllocationJson,
} from "../system-health/web-request-allocation-diagnostic";
import { normalizeCanonicalPath } from "./public-site-url";

const RESOLVE_TIMEOUT_MS = 2_500;
const PREDICATE_EVIDENCE_JOB_LIMIT = 8;

type EvidenceJob = () => Promise<void>;

/** Workers pull a leaf job only after their previous job settles. They hold no fetch permit. */
async function runEvidenceJobs(jobs: IterableIterator<EvidenceJob>): Promise<void> {
  let firstFailure: { cause: unknown } | undefined;
  const worker = async () => {
    for (let next = jobs.next(); !next.done; next = jobs.next()) {
      try {
        await next.value();
      } catch (cause) {
        firstFailure ??= { cause };
      }
    }
  };
  await Promise.all(Array.from({ length: PREDICATE_EVIDENCE_JOB_LIMIT }, worker));
  if (firstFailure) {
    throw firstFailure.cause;
  }
}

const EVIDENCE_FIELDS = [
  "webUiPublished",
  "brandPublishedForLocale",
  "legalPrivacyPublished",
  "legalTermsPublished",
  "civicMediaCurrent",
  "entityCurrent",
] as const;

type EvidenceField = (typeof EVIDENCE_FIELDS)[number];

type ChromeEvidence = Omit<PublicSeoLocalizedPageEvidence, "entityCurrent">;

type EvidenceDemand = {
  readonly webUi: boolean;
  readonly brand: boolean;
  readonly privacy: boolean;
  readonly terms: boolean;
  readonly civicMedia: boolean;
  readonly entityPaths: readonly string[];
};

function emptyChrome(): ChromeEvidence {
  return {
    webUiPublished: false,
    brandPublishedForLocale: false,
    legalPrivacyPublished: false,
    legalTermsPublished: false,
    civicMediaCurrent: false,
  };
}

function positiveEvidence(): PublicSeoLocalizedPageEvidence {
  return {
    webUiPublished: true,
    brandPublishedForLocale: true,
    legalPrivacyPublished: true,
    legalTermsPublished: true,
    civicMediaCurrent: true,
    entityCurrent: true,
  };
}

/**
 * Fields whose absence flips an otherwise eligible page to ineligible.
 * Knowledge articles and unsupported paths stay empty: full evidence is still false.
 * Current rules are single-field or conjunctions, so this matches the predicate.
 */
function requiredEvidenceFields(localeFreePath: string): ReadonlySet<EvidenceField> {
  const enabled = positiveEvidence();
  const required = new Set<EvidenceField>();
  if (
    !isPublicSeoLocalizedVariantEligible({
      localeFreePath,
      evidence: enabled,
    })
  ) {
    return required;
  }
  for (const field of EVIDENCE_FIELDS) {
    const disabled: PublicSeoLocalizedPageEvidence = { ...enabled, [field]: false };
    if (
      !isPublicSeoLocalizedVariantEligible({
        localeFreePath,
        evidence: disabled,
      })
    ) {
      required.add(field);
    }
  }
  return required;
}

function demandForPaths(paths: readonly string[]): EvidenceDemand {
  let webUi = false;
  let brand = false;
  let privacy = false;
  let terms = false;
  let civicMedia = false;
  const entityPaths: string[] = [];

  for (const path of paths) {
    const required = requiredEvidenceFields(path);
    webUi = webUi || required.has("webUiPublished");
    brand = brand || required.has("brandPublishedForLocale");
    privacy = privacy || required.has("legalPrivacyPublished");
    terms = terms || required.has("legalTermsPublished");
    civicMedia = civicMedia || required.has("civicMediaCurrent");
    if (required.has("entityCurrent")) {
      entityPaths.push(path);
    }
  }

  return { webUi, brand, privacy, terms, civicMedia, entityPaths };
}

function evidenceKey(parts: readonly string[]): string {
  return JSON.stringify(parts);
}

function webUiMessagesArePublished(messages: unknown): boolean {
  return messages != null && typeof messages === "object" && Object.keys(messages).length > 0;
}

function webUiEvidenceCountIsPublished(count: unknown): boolean | null {
  if (typeof count !== "number" || !Number.isSafeInteger(count) || count < 0) {
    return null;
  }
  return count > 0;
}

/**
 * One request. A compact evidence body uses topLevelKeyCount.
 * A legacy full pack, from an API that ignores view, uses Object.keys.
 * A body that carries both shapes is not evidence and is not a second fetch.
 */
function webUiPublishedFromEnvelope(envelope: {
  readonly success?: boolean;
  readonly data?: unknown;
}): boolean {
  if (!envelope.success || envelope.data == null || typeof envelope.data !== "object" || Array.isArray(envelope.data)) {
    return false;
  }
  const data = envelope.data as Record<string, unknown>;
  const hasMessages = Object.prototype.hasOwnProperty.call(data, "messages");
  const hasCount = Object.prototype.hasOwnProperty.call(data, "topLevelKeyCount");
  if (hasMessages && hasCount) {
    return false;
  }
  if (hasMessages) {
    return webUiMessagesArePublished(data.messages);
  }
  if (hasCount) {
    return webUiEvidenceCountIsPublished(data.topLevelKeyCount) === true;
  }
  return false;
}

async function publishedWebUi(locale: string): Promise<boolean> {
  const tag = locale.trim();
  if (!tag || tag === "en") {
    return false;
  }
  return runSeoEvidenceFetch(evidenceKey(["web-ui", tag, API_BASE_URL, "evidence"]), async () => {
    const allocation = beginWebAllocation("evidence", tag);
    try {
      const response = await fetch(
        `${API_BASE_URL}/api/v1/web-ui-message-packs?locale=${encodeURIComponent(tag)}&view=evidence`,
        {
          method: "GET",
          cache: "no-store",
          headers: { Accept: "application/json" },
        },
      );
      if (allocation) noteWebAllocationResponse(allocation, response);
      if (!response.ok) {
        return false;
      }
      const envelope: {
        success?: boolean;
        data?: unknown;
      } = allocation
        ? await readWebAllocationJson(response, allocation)
        : await response.json();
      return webUiPublishedFromEnvelope(envelope);
    } catch {
      return false;
    } finally {
      if (allocation) endWebAllocation(allocation);
    }
  });
}

async function brandPublished(locale: string): Promise<boolean> {
  const tag = locale.trim();
  if (!tag) {
    return false;
  }
  return runSeoEvidenceFetch(evidenceKey(["brand", tag, API_BASE_URL]), async () => {
    try {
      const brand = await resolveLocalizedBrandForLocale(tag);
      return brand?.source === "published_locale";
    } catch {
      return false;
    }
  });
}

async function legalPublished(
  documentType: LegalDocumentType,
  locale: string,
): Promise<boolean> {
  const tag = locale.trim();
  if (!tag) {
    return false;
  }
  return runSeoEvidenceFetch(
    evidenceKey([
      "legal",
      documentType,
      tag,
      CANONICAL_LEGAL_SOURCE_VERSIONS[documentType],
      API_BASE_URL,
    ]),
    async () => {
      try {
        const document = await resolveLocalizedLegalBody(documentType, tag);
        return (
          document?.source === "published_locale" &&
          document.isStaleRelativeToCanonical !== true &&
          Boolean(document.localizedBodyHtml?.trim())
        );
      } catch {
        return false;
      }
    },
  );
}

async function presentationCurrent(input: {
  readonly sourceKind: ContentTranslationSourceKind;
  readonly sourceRecordId: string;
  readonly locale: string;
}): Promise<boolean> {
  const locale = input.locale.trim();
  if (!locale || !input.sourceRecordId) {
    return false;
  }
  return runSeoEvidenceFetch(
    evidenceKey([
      "presentation",
      input.sourceKind,
      input.sourceRecordId,
      locale,
      API_BASE_URL,
    ]),
    async () => {
      const allocation = beginWebAllocation("ct", locale);
      try {
        const url =
          `${API_BASE_URL}/api/v1/translations/resolve/${input.sourceKind}/` +
          `${encodeURIComponent(input.sourceRecordId)}?language=${encodeURIComponent(locale)}`;
        const response = await fetch(url, {
          method: "GET",
          cache: "no-store",
          headers: { Accept: "application/json" },
          credentials: "omit",
          signal: AbortSignal.timeout(RESOLVE_TIMEOUT_MS),
        });
        if (allocation) noteWebAllocationResponse(allocation, response);
        if (!response.ok) {
          return false;
        }
        const envelope: {
          data?: { presentationMode?: string; isStale?: boolean };
        } = allocation
          ? await readWebAllocationJson(response, allocation)
          : await response.json();
        const data = envelope.data;
        return data?.presentationMode === "preferred_translation" && data.isStale !== true;
      } catch {
        return false;
      } finally {
        if (allocation) endWebAllocation(allocation);
      }
    },
  );
}

function blogSlugFromPath(localeFreePath: string): string | null {
  const raw = localeFreePath.slice("/blog/".length).split("/")[0] ?? "";
  if (!raw || raw === "authors" || raw === "categories") {
    return null;
  }
  try {
    const slug = decodeURIComponent(raw).trim();
    return slug || null;
  } catch {
    return null;
  }
}

/** One public-post read per distinct slug. The translation resolve then uses postId. */
async function resolveBlogPostIdForSeo(slug: string): Promise<string | null> {
  return runSeoEvidenceFetch(
    evidenceKey(["blog-post-id", slug, API_BASE_URL]),
    async () => {
      const allocation = beginWebAllocation("blog");
      try {
        const response = await fetch(
          `${API_BASE_URL}/api/v1/public/blog/${encodeURIComponent(slug)}`,
          {
            method: "GET",
            cache: "no-store",
            headers: { Accept: "application/json" },
            signal: AbortSignal.timeout(RESOLVE_TIMEOUT_MS),
          },
        );
        if (allocation) noteWebAllocationResponse(allocation, response);
        if (!response.ok) {
          return null;
        }
        const envelope: { data?: { postId?: unknown } } = allocation
          ? await readWebAllocationJson(response, allocation)
          : await response.json();
        const postId = envelope.data?.postId;
        return typeof postId === "string" && postId.trim() ? postId.trim() : null;
      } catch {
        return null;
      } finally {
        if (allocation) endWebAllocation(allocation);
      }
    },
  );
}

type EntityIdentity = { sourceKind: ContentTranslationSourceKind; sourceRecordId: string };

function entityIdentity(
  localeFreePath: string,
  blogPostId?: string | null,
): EntityIdentity | null {
  const family = classifyPublicSeoLocalizedPageFamily(localeFreePath);
  if (family === "initiative_detail") {
    const id = localeFreePath.slice("/initiatives/public/".length);
    return id ? { sourceKind: "initiative", sourceRecordId: id } : null;
  }
  if (family === "blog_post") {
    const postId = blogPostId?.trim();
    return postId ? { sourceKind: "blog_post", sourceRecordId: postId } : null;
  }
  return null;
}

/**
 * Sync predicate after one evidence pass. Missing evidence is not eligible.
 * Safe to call for paths outside the SEO perimeter (always false).
 */
export async function buildPublicSeoLocalizedVariantPredicate(input: {
  readonly localeFreePaths: readonly string[];
  readonly locales: readonly string[];
}): Promise<(localeFreePath: string, locale: string) => boolean> {
  return withSeoEligibilityOperation(() => buildPublicSeoLocalizedVariantPredicateUncounted(input));
}

async function buildPublicSeoLocalizedVariantPredicateUncounted(input: {
  readonly localeFreePaths: readonly string[];
  readonly locales: readonly string[];
}): Promise<(localeFreePath: string, locale: string) => boolean> {
  const locales = [...new Set(input.locales.map((locale) => locale.trim()).filter(Boolean))];
  const paths = [
    ...new Set(input.localeFreePaths.map((path) => normalizeCanonicalPath(path))),
  ];
  const demand = demandForPaths(paths);
  const blogSlugByPath = new Map<string, string>();
  const blogSlugs = new Set<string>();
  for (const path of demand.entityPaths) {
    if (classifyPublicSeoLocalizedPageFamily(path) === "blog_post") {
      const slug = blogSlugFromPath(path);
      if (slug) {
        blogSlugByPath.set(path, slug);
        blogSlugs.add(slug);
      }
    }
  }
  const blogPostIds = new Map<string, string | null>();
  function* blogIdJobs(): IterableIterator<EvidenceJob> {
    for (const slug of blogSlugs) {
      yield async () => {
        blogPostIds.set(slug, await resolveBlogPostIdForSeo(slug));
      };
    }
  }
  await runEvidenceJobs(blogIdJobs());

  // Aliases can resolve to the same post ID. Plan one lookup per distinct
  // owner identity/locale, even when alias paths are far apart in the inventory.
  const entityKeyByPath = new Map<string, string>();
  const entities = new Map<string, EntityIdentity>();
  for (const path of demand.entityPaths) {
    const slug = blogSlugByPath.get(path);
    const identity = entityIdentity(path, slug === undefined ? undefined : blogPostIds.get(slug));
    if (identity) {
      const key = evidenceKey([identity.sourceKind, identity.sourceRecordId]);
      entityKeyByPath.set(path, key);
      entities.set(key, identity);
    }
  }

  type MutableChromeEvidence = { -readonly [Key in keyof ChromeEvidence]: boolean };
  const chromeByLocale = new Map<string, MutableChromeEvidence>();
  const failedChromeLocales = new Set<string>();
  const entityResultsByLocale = new Map<string, Map<string, boolean>>();
  const chromeLoaders: ReadonlyArray<
    readonly [keyof ChromeEvidence, boolean, (locale: string) => Promise<boolean>]
  > = [
    ["webUiPublished", demand.webUi, publishedWebUi],
    ["brandPublishedForLocale", demand.brand, brandPublished],
    ["legalPrivacyPublished", demand.privacy, (locale) => legalPublished("privacy", locale)],
    ["legalTermsPublished", demand.terms, (locale) => legalPublished("terms", locale)],
    [
      "civicMediaCurrent",
      demand.civicMedia,
      (locale) => presentationCurrent({
        sourceKind: "civic_media",
        sourceRecordId: CIVIC_MEDIA_RECORD_ID,
        locale,
      }),
    ],
  ];

  function* localeEvidenceJobs(): IterableIterator<EvidenceJob> {
    for (const locale of locales) {
      const chrome: MutableChromeEvidence = emptyChrome();
      chromeByLocale.set(locale, chrome);
      for (const [field, needed, load] of chromeLoaders) {
        if (needed) {
          yield async () => {
            try {
              chrome[field] = await load(locale);
            } catch {
              // Preserve the aggregate fail-closed result on an unexpected
              // chrome rejection. Transport failures are handled per resolver.
              failedChromeLocales.add(locale);
            }
          };
        }
      }

      const entityResults = new Map<string, boolean>();
      entityResultsByLocale.set(locale, entityResults);
      for (const [key, identity] of entities) {
        yield async () => {
          try {
            entityResults.set(key, await presentationCurrent({ ...identity, locale }));
          } catch {
            entityResults.set(key, false);
          }
        };
      }
    }
  }
  await runEvidenceJobs(localeEvidenceJobs());

  const decisions = new Map<string, boolean>();
  for (const path of paths) {
    const entityKey = entityKeyByPath.get(path);
    for (const locale of locales) {
      const chrome = failedChromeLocales.has(locale)
        ? emptyChrome()
        : (chromeByLocale.get(locale) ?? emptyChrome());
      const eligible = isPublicSeoLocalizedVariantEligible({
        localeFreePath: path,
        evidence: {
          ...chrome,
          entityCurrent:
            entityKey !== undefined && entityResultsByLocale.get(locale)?.get(entityKey) === true,
        },
      });
      decisions.set(`${locale}\n${path}`, eligible);
    }
  }

  return (localeFreePath: string, locale: string) =>
    decisions.get(`${locale.trim()}\n${normalizeCanonicalPath(localeFreePath)}`) === true;
}
