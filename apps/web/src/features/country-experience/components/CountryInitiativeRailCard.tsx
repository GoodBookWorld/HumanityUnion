"use client";

import { useLocale, useTranslations } from "next-intl";

import { INITIATIVE_PLP_ENTITY_TYPE, type WorldInitiativeCardProjection } from "@hu/types";

import { formatInitiativeExperienceDate } from "../../public-initiative-experience/initiative-experience-i18n";
import {
  PublicInitiativeMiniCard,
  type PublicInitiativeMiniCardMetaItem,
} from "../../public-initiative-mini-card/PublicInitiativeMiniCard";
import { resolveInitiativeCardBadgeLabel } from "../../public-initiative-mini-card/resolve-initiative-card-semantic-labels";
import {
  MediaSemanticNode,
  type MediaSemanticResult,
} from "../../language/media-plp/media-semantic-contract";

interface CountryInitiativeRailCardProps {
  initiative: WorldInitiativeCardProjection;
  /**
   * RESET 05 — optional PLP title/summary for this initiative.
   * When absent, title is owned PLP_ENTITY with CANONICAL_FALLBACK (no CT overlay).
   */
  plpPresentation?: {
    readonly mode: "PUBLISHED_LOCALIZED" | "CANONICAL_FALLBACK";
    readonly presentation: { readonly title?: unknown; readonly summary?: unknown };
    readonly reasonCode?: string;
  };
}

function readString(value: unknown, fallback: string): string {
  return typeof value === "string" && value.trim() ? value.trim() : fallback;
}

export function CountryInitiativeRailCard({
  initiative,
  plpPresentation,
}: CountryInitiativeRailCardProps) {
  const t = useTranslations("publicGeo.shared");
  const tMini = useTranslations("publicInitiativeMiniCard");
  const tExperience = useTranslations("initiativeExperience");
  const locale = useLocale();

  const titleLocalized =
    plpPresentation?.mode === "PUBLISHED_LOCALIZED"
      ? readString(plpPresentation.presentation.title, initiative.title)
      : initiative.title;
  const titleResult: MediaSemanticResult =
    plpPresentation?.mode === "PUBLISHED_LOCALIZED"
      ? "PUBLISHED_LOCALIZED"
      : "CANONICAL_FALLBACK";
  const titleFallbackReason =
    titleResult === "CANONICAL_FALLBACK"
      ? plpPresentation?.reasonCode ?? "NO_PUBLISHED_SNAPSHOT"
      : undefined;

  const statusLabel = resolveInitiativeCardBadgeLabel({
    publicStatus: initiative.publicStatus,
    currentStageLabel: initiative.currentStageLabel,
    messagesOrT: tExperience,
  });
  const dateIso = initiative.firstPublishedAt || initiative.publishedAt;
  const dateLabel = dateIso
    ? formatInitiativeExperienceDate(locale, dateIso, { month: "short" })
    : "";
  const supportTotal = initiative.supportSummary?.likes;
  const showSupport = typeof supportTotal === "number" && Number.isFinite(supportTotal);

  const metaItems: PublicInitiativeMiniCardMetaItem[] = [];
  if (showSupport) {
    metaItems.push({
      key: "supporters",
      iconSrc: "/icons/workspace/people.svg",
      label: <span>{tMini("supporters", { count: supportTotal })}</span>,
    });
  } else if (statusLabel) {
    metaItems.push({
      key: "status",
      label: <span>{statusLabel}</span>,
    });
  }
  if (dateLabel && dateIso) {
    metaItems.push({
      key: "date",
      iconSrc: "/icons/workspace/date.svg",
      label: (
        <time
          aria-label={
            initiative.firstPublishedAt
              ? tMini("publishedOn", { date: dateLabel })
              : t("updated", { date: dateLabel })
          }
          dateTime={dateIso}
        >
          {dateLabel}
        </time>
      ),
    });
  }

  return (
    <PublicInitiativeMiniCard
      initiative={initiative}
      titleText={titleLocalized}
      titleNode={
        <MediaSemanticNode
          as="h3"
          className="public-initiative-mini-card__title"
          owner="PLP_ENTITY"
          result={titleResult}
          entityType={INITIATIVE_PLP_ENTITY_TYPE.INITIATIVE}
          entityId={initiative.initiativeId}
          semanticPath="title"
          fallbackReason={titleFallbackReason}
        >
          {titleLocalized}
        </MediaSemanticNode>
      }
      linkAriaLabel={t("openInitiativeAria", { title: titleLocalized })}
      data-hu-localization-domain="initiative"
      data-hu-plp-entity-type={INITIATIVE_PLP_ENTITY_TYPE.INITIATIVE}
      data-hu-plp-entity-id={initiative.initiativeId}
      data-hu-plp-adapter="initiative_lifecycle"
      metaItems={metaItems}
    />
  );
}
