"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";

import type { WorldInitiativeCardProjection } from "@hu/types";

import Link from "next/link";

import { HuxDiscoverySection } from "../../horizontal-experience";
import { PublicInitiativeMiniCard } from "../../public-initiative-mini-card";
import { fetchHomeLatestInitiatives, HOME_LATEST_INITIATIVES_SLOT_COUNT } from "../api";

export function PublicHomeLatestInitiativesSection() {
  const t = useTranslations("publicHome");
  const tWorld = useTranslations("worldInitiativesPublic");
  const [items, setItems] = useState<WorldInitiativeCardProjection[] | null>();

  useEffect(() => {
    void fetchHomeLatestInitiatives(HOME_LATEST_INITIATIVES_SLOT_COUNT)
      .then(setItems)
      .catch(() => setItems(null));
  }, []);

  const emptyMessage = items === undefined
    ? t("latestInitiatives.loading")
    : items === null ? tWorld("unavailableBody") : tWorld("empty");

  return (
    <HuxDiscoverySection
      sectionId="public-home-initiatives"
      eyebrow={t("latestInitiatives.eyebrow")}
      title={t("latestInitiatives.title")}
      description={t("latestInitiatives.intro")}
      label={t("latestInitiatives.ariaLabel")}
      items={items ?? []}
      emptyState={
        <p className="public-home-v2__loading" role="status">
          {emptyMessage}
        </p>
      }
      showScrollHint
      headerAction={<Link href="/initiatives">{t("latestInitiatives.viewAll")}</Link>}
      getItemKey={(initiative) => initiative.initiativeId}
      renderItem={(initiative) => <PublicInitiativeMiniCard initiative={initiative} />}
    />
  );
}
