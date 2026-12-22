"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";

import type { CivicSearchResult } from "@hu/types";

import { Badge, Button, Card } from "../../../design-system";
import { HuxDiscoverySection } from "../../horizontal-experience";
import { resolvePublicLifecycleStatusLabel } from "../../language/public-record-code-label";
import { fetchLatestPublicImpactRecords } from "../api";

function formatGeography(
  result: CivicSearchResult,
  unspecifiedLabel: string,
): string {
  const parts = [result.community, result.region, result.country].filter(Boolean);
  return parts.length > 0 ? parts.join(", ") : unspecifiedLabel;
}

function PublicImpactCarouselCard({ result }: { result: CivicSearchResult }) {
  const t = useTranslations("publicHome");
  const tExperience = useTranslations("initiativeExperience");
  const statusLabel = resolvePublicLifecycleStatusLabel(tExperience, result.status);

  return (
    <Card className="public-home-v2__record-card">
      <h3>{result.title}</h3>
      <p>{result.summary}</p>
      <p className="public-home-v2__record-meta">
        {formatGeography(result, t("latestPublicImpact.geographyUnspecified"))}
      </p>
      {statusLabel ? <Badge status={result.status} label={statusLabel} /> : null}
      <Button href={result.publicUrl} variant="secondary">
        {t("latestPublicImpact.explore")}
      </Button>
    </Card>
  );
}

export function PublicHomeLatestPublicImpactSection() {
  const t = useTranslations("publicHome");
  const tStatuses = useTranslations("initiativeExperience.presentationStatuses");
  const [items, setItems] = useState<CivicSearchResult[] | null>();

  useEffect(() => {
    void fetchLatestPublicImpactRecords(10)
      .then(setItems)
      .catch(() => setItems(null));
  }, []);

  const emptyMessage = items === undefined
    ? t("latestPublicImpact.loading")
    : items === null ? tStatuses("unavailable") : t("latestPublicImpact.placeholderBody");

  return (
    <HuxDiscoverySection
      sectionId="public-home-impact"
      eyebrow={t("latestPublicImpact.eyebrow")}
      title={t("latestPublicImpact.title")}
      description={t("latestPublicImpact.intro")}
      label={t("latestPublicImpact.ariaLabel")}
      items={items ?? []}
      emptyState={
        <p className="public-home-v2__loading" role="status">
          {emptyMessage}
        </p>
      }
      getItemKey={(result) => result.entityId}
      renderItem={(result) => <PublicImpactCarouselCard result={result} />}
    />
  );
}
