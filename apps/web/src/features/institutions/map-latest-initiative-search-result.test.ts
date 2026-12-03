import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { CivicSearchResult } from "@hu/types";

import { mapSearchResultToMiniCard } from "./map-latest-initiative-search-result";

const labels = {
  activityAreaFallback: "Activity",
  geographyUnspecified: "Unspecified",
};

function result(overrides: Partial<CivicSearchResult> = {}): CivicSearchResult {
  return {
    entityType: "initiative",
    entityId: "initiative-1",
    title: "Mapped initiative",
    summary: "Summary",
    publicUrl: "/initiatives/public/initiative-1",
    status: "projected",
    updatedAt: "2026-04-04T00:00:00.000Z",
    matchedFields: [],
    explanation: "match",
    ...overrides,
  };
}

describe("Institutions mini-card mapping", () => {
  it("copies the publication date and support totals without changing publishedAt", () => {
    const card = mapSearchResultToMiniCard(
      result({
        firstPublishedAt: "2024-04-04T00:00:00.000Z",
        supportSummary: { likes: 4, dislikes: 1 },
        updatedAt: "2026-04-04T00:00:00.000Z",
      }),
      labels,
    );

    assert.equal(card.publishedAt, "2026-04-04T00:00:00.000Z");
    assert.equal(card.firstPublishedAt, "2024-04-04T00:00:00.000Z");
    assert.deepEqual(card.supportSummary, { likes: 4, dislikes: 1 });
    assert.equal(card.publicInitiativeHref, "/initiatives/public/initiative-1");
  });

  it("omits a missing publication date and an unavailable support count", () => {
    const card = mapSearchResultToMiniCard(result(), labels);

    assert.equal(card.publishedAt, "2026-04-04T00:00:00.000Z");
    assert.equal(card.firstPublishedAt, undefined);
    assert.equal(card.supportSummary, undefined);
  });

  it("keeps a successful zero count", () => {
    const card = mapSearchResultToMiniCard(
      result({ supportSummary: { likes: 0, dislikes: 0 } }),
      labels,
    );

    assert.deepEqual(card.supportSummary, { likes: 0, dislikes: 0 });
  });
});
