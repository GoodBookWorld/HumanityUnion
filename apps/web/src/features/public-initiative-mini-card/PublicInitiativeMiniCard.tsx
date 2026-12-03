"use client";

import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";

import type { WorldInitiativeCardProjection } from "@hu/types";

import {
  buildPublicInitiativeSharePayload,
  CivicShareButton,
} from "../civic-share";
import { InitiativeImage } from "../initiatives/components/InitiativeImage";
import { formatInitiativeExperienceDate } from "../public-initiative-experience/initiative-experience-i18n";
import { useInitiativeCardTitlePresentation } from "../public-initiative-experience/use-initiative-public-presentation";

import "./public-initiative-mini-card.css";

export const PUBLIC_INITIATIVE_MINI_CARD_FALLBACK_IMAGE =
  "/images/initiatives/initiative-default.webp";

export function resolvePublicInitiativeHref(initiative: WorldInitiativeCardProjection): string {
  return (
    initiative.publicInitiativeHref ||
    `/initiatives/public/${encodeURIComponent(initiative.initiativeId)}`
  );
}

function MetaIcon({ src }: { src: string }) {
  return (
    <img alt="" aria-hidden="true" className="public-initiative-mini-card__icon" src={src} />
  );
}

/**
 * Share stays outside the initiative link. The card itself is the link.
 */
export function PublicInitiativeMiniCard({
  initiative,
}: {
  initiative: WorldInitiativeCardProjection;
}) {
  const t = useTranslations("publicInitiativeMiniCard");
  const locale = useLocale();
  const displayTitle = useInitiativeCardTitlePresentation({
    initiativeId: initiative.initiativeId,
    canonicalTitle: initiative.title,
    canonicalSummary: initiative.summary,
  });
  const href = resolvePublicInitiativeHref(initiative);
  const publishedLabel = initiative.firstPublishedAt
    ? formatInitiativeExperienceDate(locale, initiative.firstPublishedAt, { month: "short" })
    : "";
  const supportTotal = initiative.supportSummary?.likes;
  const showSupport = typeof supportTotal === "number" && Number.isFinite(supportTotal);

  return (
    <article className="public-initiative-mini-card">
      <div
        className="public-initiative-mini-card__share"
        onClick={(event) => event.stopPropagation()}
      >
        <CivicShareButton
          compact
          stopPropagation
          payload={buildPublicInitiativeSharePayload({
            initiativeId: initiative.initiativeId,
            title: displayTitle,
            image: initiative.imageUrl,
          })}
          ariaLabel={t("shareAria", { title: displayTitle })}
        />
      </div>
      <Link href={href} className="public-initiative-mini-card__link">
        <div className="public-initiative-mini-card__media" aria-hidden="true">
          <MiniCardImage title={displayTitle} imageUrl={initiative.imageUrl} />
        </div>
        <div className="public-initiative-mini-card__overlay">
          <h3 className="public-initiative-mini-card__title">{displayTitle}</h3>
          <span aria-hidden="true" className="public-initiative-mini-card__divider" />
          <div className="public-initiative-mini-card__row">
            {showSupport ? (
              <span className="public-initiative-mini-card__group">
                <MetaIcon src="/icons/workspace/people.svg" />
                <span>{t("supporters", { count: supportTotal })}</span>
              </span>
            ) : null}
            {publishedLabel ? (
              <span className="public-initiative-mini-card__group">
                <MetaIcon src="/icons/workspace/date.svg" />
                <time
                  aria-label={t("publishedOn", { date: publishedLabel })}
                  dateTime={initiative.firstPublishedAt}
                >
                  {publishedLabel}
                </time>
              </span>
            ) : null}
            <span aria-hidden="true" className="public-initiative-mini-card__arrow">
              <MetaIcon src="/icons/workspace/arrow.svg" />
            </span>
          </div>
        </div>
      </Link>
    </article>
  );
}

function MiniCardImage({ title, imageUrl }: { title: string; imageUrl?: string }) {
  if (imageUrl) {
    return (
      <InitiativeImage
        className="public-initiative-mini-card__image"
        decorative
        imageUrl={imageUrl}
        title={title}
      />
    );
  }

  return (
    <img
      src={PUBLIC_INITIATIVE_MINI_CARD_FALLBACK_IMAGE}
      alt=""
      aria-hidden="true"
      className="public-initiative-mini-card__image"
      width={320}
      height={180}
      loading="lazy"
      onError={(event) => {
        event.currentTarget.onerror = null;
        event.currentTarget.src = PUBLIC_INITIATIVE_MINI_CARD_FALLBACK_IMAGE;
      }}
    />
  );
}

export function PublicInitiativeMiniCardPlaceholder({ slotNumber }: { slotNumber: number }) {
  const t = useTranslations("publicInitiativeMiniCard");

  return (
    <article
      className="public-initiative-mini-card public-initiative-mini-card--placeholder"
      aria-label={t("placeholder.ariaLabel", { slotNumber })}
    >
      <div className="public-initiative-mini-card__overlay">
        <h3 className="public-initiative-mini-card__title">{t("placeholder.title")}</h3>
        <span aria-hidden="true" className="public-initiative-mini-card__divider" />
        <p className="public-initiative-mini-card__placeholder-copy">{t("placeholder.meta")}</p>
      </div>
    </article>
  );
}
