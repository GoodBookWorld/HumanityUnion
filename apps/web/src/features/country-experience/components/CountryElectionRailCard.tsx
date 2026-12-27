"use client";

import { useTranslations } from "next-intl";

import { INITIATIVE_PLP_ENTITY_TYPE, type WorldInitiativeCardProjection } from "@hu/types";

import {
  PublicInitiativeMiniCard,
  type PublicInitiativeMiniCardMetaItem,
} from "../../public-initiative-mini-card/PublicInitiativeMiniCard";
import { resolveInitiativeCardBadgeLabel } from "../../public-initiative-mini-card/resolve-initiative-card-semantic-labels";
import {
  MediaSemanticNode,
  type MediaSemanticResult,
} from "../../language/media-plp/media-semantic-contract";
import { resolvePublicChoiceElectionVotingStatusDisplayLabel } from "../../public-initiative-experience/initiative-experience-i18n";

interface CountryElectionRailCardProps {
  initiative: WorldInitiativeCardProjection;
  plpPresentation?: {
    readonly mode: "PUBLISHED_LOCALIZED" | "CANONICAL_FALLBACK";
    readonly presentation: { readonly title?: unknown; readonly summary?: unknown };
    readonly reasonCode?: string;
  };
}

function readString(value: unknown, fallback: string): string {
  return typeof value === "string" && value.trim() ? value.trim() : fallback;
}

/**
 * Pack 09F2 / 08I.6 / RESET 05 — Public Choice election preview for Country rails.
 * Same Initiative PLP adapter as civic Initiative cards (no separate translation root).
 */
export function CountryElectionRailCard({
  initiative,
  plpPresentation,
}: CountryElectionRailCardProps) {
  const t = useTranslations("publicGeo.shared");
  const tExperience = useTranslations("initiativeExperience");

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

  if (initiative.administrativelyBlocked === true) {
    return null;
  }

  const statusLabel = initiative.electionVotingStatus
    ? resolvePublicChoiceElectionVotingStatusDisplayLabel(
        initiative.electionVotingStatus,
        tExperience,
      )
    : resolveInitiativeCardBadgeLabel({
        publicStatus: initiative.publicStatus,
        currentStageLabel: initiative.currentStageLabel,
        messagesOrT: tExperience,
      });

  const metaItems: PublicInitiativeMiniCardMetaItem[] = [];
  if (typeof initiative.candidateCount === "number") {
    metaItems.push({
      key: "candidates",
      iconSrc: "/icons/workspace/people.svg",
      label: <span>{t("candidatesCount", { count: initiative.candidateCount })}</span>,
    });
  }
  if (statusLabel) {
    metaItems.push({
      key: "status",
      label: <span>{statusLabel}</span>,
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
      linkAriaLabel={t("openElectionAria", { title: titleLocalized })}
      data-hu-localization-domain="initiative"
      data-hu-plp-entity-type={INITIATIVE_PLP_ENTITY_TYPE.INITIATIVE}
      data-hu-plp-entity-id={initiative.initiativeId}
      data-hu-plp-adapter="initiative_lifecycle"
      data-hu-lifecycle-profile="public_choice"
      metaItems={metaItems}
    />
  );
}
