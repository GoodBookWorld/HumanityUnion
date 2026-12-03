import type {
  CivicEntityType,
  CivicSearchDisplayResult,
  CivicSearchQuery,
  CivicSearchResponse,
  CivicSearchResult,
  CivicSearchView,
} from "@hu/types";
import { normalizeCountryInput } from "@hu/geography";

import { getInitiativeSupportTotalsBatch } from "../initiative-support/initiative-support.service.js";
import { getInitiativeById } from "../initiatives/initiative.store.js";
import { resolveFirstPublishedAt } from "../initiatives/resolve-first-published-at.js";

import { buildSearchFacets, buildGroupedSearchFacets } from "./global-search.facets.js";
import { buildGroupedSearchPage } from "./global-search.grouping.js";
import {
  getGlobalSearchIndex,
  isSearchIndexEntryOrdinaryPublic,
} from "./global-search.index.js";
import {
  matchGlobalSearchIndex,
  resolvePreferredSearchLocale,
  toSearchResult,
} from "./global-search.matching.js";
import {
  GLOBAL_SEARCH_DEFAULT_LIMIT,
  GLOBAL_SEARCH_MAX_LIMIT,
  PRIVATE_SEARCH_RESPONSE_KEYS,
} from "./global-search.types.js";

function parseEntityTypes(value: string | string[] | undefined): CivicEntityType[] | undefined {
  if (!value) {
    return undefined;
  }

  const rawValues = Array.isArray(value) ? value : value.split(",");
  const allowed = new Set<CivicEntityType>([
    "initiative",
    "analysis",
    "improvement_proposal",
    "initiative_revision",
    "petition",
    "decision_session",
    "collective_decision",
    "civic_action_package",
    "official_response",
    "civic_accountability",
    "implementation_commitment",
    "implementation_tracking",
    "public_impact",
    "civic_archive",
    "knowledge_article",
    "knowledge_media",
    "civic_nomination",
    "blog_post",
  ]);

  const parsed = rawValues
    .map((entry) => entry.trim())
    .filter((entry): entry is CivicEntityType => allowed.has(entry as CivicEntityType));

  return parsed.length > 0 ? parsed : undefined;
}

function parseLimit(value: string | undefined): number {
  const parsed = value ? Number.parseInt(value, 10) : GLOBAL_SEARCH_DEFAULT_LIMIT;

  if (Number.isNaN(parsed) || parsed <= 0) {
    return GLOBAL_SEARCH_DEFAULT_LIMIT;
  }

  return Math.min(parsed, GLOBAL_SEARCH_MAX_LIMIT);
}

function parseOffset(value: string | undefined): number {
  const parsed = value ? Number.parseInt(value, 10) : 0;

  if (Number.isNaN(parsed) || parsed < 0) {
    return 0;
  }

  return parsed;
}

function parseView(value: string | undefined): CivicSearchView | undefined {
  if (value === "flat") {
    return "flat";
  }

  if (value === "grouped") {
    return "grouped";
  }

  return undefined;
}

export function parseCivicSearchQuery(
  input: Record<string, string | string[] | undefined>,
): CivicSearchQuery {
  const lifecycleProfileRaw =
    typeof input.lifecycleProfile === "string" ? input.lifecycleProfile.trim() : "";
  const lifecycleProfile =
    lifecycleProfileRaw === "STANDARD" || lifecycleProfileRaw === "PUBLIC_CHOICE"
      ? lifecycleProfileRaw
      : undefined;

  return {
    q: typeof input.q === "string" ? input.q : undefined,
    entityTypes: parseEntityTypes(input.entityType ?? input.entityTypes ?? input.type),
    country:
      typeof input.country === "string"
        ? (normalizeCountryInput(input.country) ?? input.country.trim())
        : undefined,
    region: typeof input.region === "string" ? input.region : undefined,
    community: typeof input.community === "string" ? input.community : undefined,
    activityArea: typeof input.activityArea === "string" ? input.activityArea : undefined,
    status: typeof input.status === "string" ? input.status : undefined,
    fromDate: typeof input.fromDate === "string" ? input.fromDate : undefined,
    toDate: typeof input.toDate === "string" ? input.toDate : undefined,
    limit: parseLimit(typeof input.limit === "string" ? input.limit : undefined),
    offset: parseOffset(typeof input.offset === "string" ? input.offset : undefined),
    view: parseView(typeof input.view === "string" ? input.view : undefined),
    lifecycleProfile,
    locale: typeof input.locale === "string" ? input.locale.trim() || undefined : undefined,
  };
}

/**
 * Annotates initiative rows on an already filtered, ranked, and paginated page.
 * One support aggregation covers the page. Initiative records come from the
 * in-memory store. Other entity types are returned unchanged.
 */
export async function enrichInitiativeSearchPage(
  results: readonly CivicSearchResult[],
): Promise<CivicSearchResult[]> {
  const annotations = await loadInitiativeAnnotations(
    results.filter((result) => result.entityType === "initiative").map((result) => result.entityId),
  );
  return results.map((result) => annotateInitiativeResult(result, annotations));
}

async function enrichInitiativeDisplayPage(
  results: readonly CivicSearchDisplayResult[],
): Promise<CivicSearchDisplayResult[]> {
  const initiativeIds: string[] = [];
  for (const item of results) {
    if (item.kind === "standalone") {
      if (item.result.entityType === "initiative") {
        initiativeIds.push(item.result.entityId);
      }
      continue;
    }
    for (const stage of item.stages) {
      for (const record of stage.records) {
        if (record.entityType === "initiative") {
          initiativeIds.push(record.entityId);
        }
      }
    }
  }

  const annotations = await loadInitiativeAnnotations(initiativeIds);
  return results.map((item) => {
    if (item.kind === "standalone") {
      return { ...item, result: annotateInitiativeResult(item.result, annotations) };
    }
    return {
      ...item,
      stages: item.stages.map((stage) => ({
        ...stage,
        records: stage.records.map((record) => annotateInitiativeResult(record, annotations)),
      })),
    };
  });
}

async function loadInitiativeAnnotations(initiativeIds: readonly string[]): Promise<{
  support: Awaited<ReturnType<typeof getInitiativeSupportTotalsBatch>>;
}> {
  if (initiativeIds.length === 0) {
    return { support: { available: true, totals: new Map() } };
  }
  return { support: await getInitiativeSupportTotalsBatch(initiativeIds) };
}

function annotateInitiativeResult(
  result: CivicSearchResult,
  annotations: { support: Awaited<ReturnType<typeof getInitiativeSupportTotalsBatch>> },
): CivicSearchResult {
  if (result.entityType !== "initiative") {
    return result;
  }

  const initiative = getInitiativeById(result.entityId);
  const firstPublishedAt = initiative ? resolveFirstPublishedAt(initiative) : null;
  const totals = annotations.support.available
    ? (annotations.support.totals.get(result.entityId) ?? { likes: 0, dislikes: 0 })
    : null;

  return {
    ...result,
    ...(firstPublishedAt ? { firstPublishedAt } : {}),
    ...(totals ? { supportSummary: { likes: totals.likes, dislikes: totals.dislikes } } : {}),
  };
}

export function sanitizeCivicSearchResponse(response: CivicSearchResponse): CivicSearchResponse {
  const serialized = JSON.stringify(response).toLowerCase();

  for (const key of PRIVATE_SEARCH_RESPONSE_KEYS) {
    if (serialized.includes(`"${key.toLowerCase()}"`)) {
      throw new Error(`Global search response must not expose ${key}.`);
    }
  }

  return response;
}

export async function searchPublicCivicRecords(
  query: CivicSearchQuery,
): Promise<CivicSearchResponse> {
  const view = query.view ?? "flat";
  const normalizedQuery: CivicSearchQuery = { ...query, view };
  const index = (await getGlobalSearchIndex()).filter(isSearchIndexEntryOrdinaryPublic);
  const preferredLocale = await resolvePreferredSearchLocale(normalizedQuery.locale);
  const matched = await matchGlobalSearchIndex(normalizedQuery, index);
  const allResults = matched.map((match) => toSearchResult(match, preferredLocale));
  const facets = buildSearchFacets(allResults);

  if (view === "flat") {
    const total = matched.length;
    const page = await enrichInitiativeSearchPage(
      allResults.slice(normalizedQuery.offset, normalizedQuery.offset + normalizedQuery.limit),
    );

    return sanitizeCivicSearchResponse({
      query: normalizedQuery,
      view: "flat",
      results: page,
      total,
      totalDisplayResults: total,
      limit: normalizedQuery.limit,
      offset: normalizedQuery.offset,
      hasMore: normalizedQuery.offset + normalizedQuery.limit < total,
      facets,
    });
  }

  const groupedPage = buildGroupedSearchPage(
    normalizedQuery,
    matched,
    index,
    preferredLocale,
  );
  const allGroupedResults = buildGroupedSearchPage(
    { ...normalizedQuery, offset: 0, limit: Number.MAX_SAFE_INTEGER },
    matched,
    index,
    preferredLocale,
  ).displayResults;

  return sanitizeCivicSearchResponse({
    query: normalizedQuery,
    view: "grouped",
    results: [],
    displayResults: await enrichInitiativeDisplayPage(groupedPage.displayResults),
    total: groupedPage.totalDisplayResults,
    totalDisplayResults: groupedPage.totalDisplayResults,
    initiativeGroupCount: groupedPage.initiativeGroupCount,
    standaloneResultCount: groupedPage.standaloneResultCount,
    limit: normalizedQuery.limit,
    offset: normalizedQuery.offset,
    hasMore: groupedPage.hasMore,
    facets: buildGroupedSearchFacets(allGroupedResults),
  });
}
