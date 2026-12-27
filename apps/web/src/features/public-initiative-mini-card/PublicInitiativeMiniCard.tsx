"use client";

import Link from "next/link";
import type { ReactNode } from "react";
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

export interface PublicInitiativeMiniCardMetaItem {
  readonly key: string;
  readonly iconSrc?: string;
  readonly label: ReactNode;
}

export interface PublicInitiativeMiniCardProps {
  initiative: WorldInitiativeCardProjection;
  /** Optional pre-resolved title string (e.g., PLP presentation on Country rails). */
  titleText?: string;
  /** Optional pre-rendered title node (must carry `.public-initiative-mini-card__title`). */
  titleNode?: ReactNode;
  /** Optional accessible name for the card navigation link. */
  linkAriaLabel?: string;
  /** Optional bottom-row metadata items replacing the default Home supporters/date groups. */
  metaItems?: readonly PublicInitiativeMiniCardMetaItem[];
  /** Optional data-* attributes forwarded to the card navigation link. */
  [dataAttribute: `data-${string}`]: string | undefined;
}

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
export function PublicInitiativeMiniCard(props: PublicInitiativeMiniCardProps) {
  if (props.titleText !== undefined) {
    return <PublicInitiativeMiniCardView {...props} displayTitle={props.titleText} />;
  }
  return <PublicInitiativeMiniCardWithResolvedTitle {...props} />;
}

function PublicInitiativeMiniCardWithResolvedTitle(props: PublicInitiativeMiniCardProps) {
  const { initiative } = props;
  const displayTitle = useInitiativeCardTitlePresentation({
    initiativeId: initiative.initiativeId,
    canonicalTitle: initiative.title,
    canonicalSummary: initiative.summary,
  });
  return <PublicInitiativeMiniCardView {...props} displayTitle={displayTitle} />;
}

function PublicInitiativeMiniCardView({
  initiative,
  displayTitle,
  titleText: _titleText,
  titleNode,
  linkAriaLabel,
  metaItems,
  ...linkDataAttributes
}: PublicInitiativeMiniCardProps & { displayTitle: string }) {
  const t = useTranslations("publicInitiativeMiniCard");
  const locale = useLocale();
  const href = resolvePublicInitiativeHref(initiative);
  const publishedLabel = initiative.firstPublishedAt
    ? formatInitiativeExperienceDate(locale, initiative.firstPublishedAt, { month: "short" })
    : "";
  const supportTotal = initiative.supportSummary?.likes;
  const showSupport = typeof supportTotal === "number" && Number.isFinite(supportTotal);
  const shareImage =
    initiative.imageUrl ||
    (initiative.coverMedia?.type === "image" ? initiative.coverMedia.url : undefined);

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
            image: shareImage,
          })}
          ariaLabel={t("shareAria", { title: displayTitle })}
        />
      </div>
      <Link
        href={href}
        className="public-initiative-mini-card__link"
        aria-label={linkAriaLabel}
        {...linkDataAttributes}
      >
        <div className="public-initiative-mini-card__media" aria-hidden="true">
          <MiniCardImage
            title={displayTitle}
            imageUrl={initiative.imageUrl}
            coverMedia={initiative.coverMedia}
          />
        </div>
        <div className="public-initiative-mini-card__overlay">
          {titleNode ?? <h3 className="public-initiative-mini-card__title">{displayTitle}</h3>}
          <span aria-hidden="true" className="public-initiative-mini-card__divider" />
          <div className="public-initiative-mini-card__row">
            {metaItems ? (
              metaItems.map((item) => (
                <span key={item.key} className="public-initiative-mini-card__group">
                  {item.iconSrc ? <MetaIcon src={item.iconSrc} /> : null}
                  {item.label}
                </span>
              ))
            ) : (
              <>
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
              </>
            )}
            <span aria-hidden="true" className="public-initiative-mini-card__arrow">
              <MetaIcon src="/icons/workspace/arrow.svg" />
            </span>
          </div>
        </div>
      </Link>
    </article>
  );
}

function MiniCardImage({
  title,
  imageUrl,
  coverMedia,
}: {
  title: string;
  imageUrl?: string;
  coverMedia?: WorldInitiativeCardProjection["coverMedia"];
}) {
  if (imageUrl || coverMedia) {
    return (
      <InitiativeImage
        className="public-initiative-mini-card__image"
        decorative
        imageUrl={imageUrl}
        coverMedia={coverMedia}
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
