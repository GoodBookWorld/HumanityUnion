import type { CivicSearchResult, WorldInitiativeCardProjection } from "@hu/types";

export function mapSearchResultToMiniCard(
  result: CivicSearchResult,
  labels: { activityAreaFallback: string; geographyUnspecified: string },
): WorldInitiativeCardProjection {
  const geographyParts = [result.community, result.region, result.country].filter(Boolean);

  return {
    initiativeId: result.entityId,
    title: result.title,
    summary: result.summary,
    imageUrl: result.imageUrl,
    activityArea: result.activityArea ?? labels.activityAreaFallback,
    geographyLabel:
      geographyParts.length > 0 ? geographyParts.join(", ") : labels.geographyUnspecified,
    publicStatus: result.status,
    currentStageLabel: result.status,
    publishedAt: result.updatedAt,
    publicInitiativeHref: result.publicUrl,
    ...(result.firstPublishedAt ? { firstPublishedAt: result.firstPublishedAt } : {}),
    ...(result.supportSummary ? { supportSummary: result.supportSummary } : {}),
  };
}
