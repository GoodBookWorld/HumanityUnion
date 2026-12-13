"use client";

import { useEffect, useId, useMemo, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useTranslations } from "next-intl";

import { Button } from "../../../design-system";
import { trapTabKey } from "../../../design-system/focus-trap";
import { integrityMediaInter } from "../integrity-media-inter";

import "./integrity-media-home.css";

export const INTEGRITY_MEDIA_EXTERNAL_URL = "https://integrity.website/";
export const INTEGRITY_MEDIA_PRIVACY_URL = "https://integrity.website/privacy";

interface IntegrityMediaPresentationModalProps {
  open: boolean;
  onClose: () => void;
}

type PrincipleKey = "workspace" | "independence" | "responsibility" | "youtube";

function IconWorkflow() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
      <rect width="8" height="8" x="3" y="3" rx="2" />
      <path d="M7 11v4a2 2 0 0 0 2 2h4" />
      <rect width="8" height="8" x="13" y="13" rx="2" />
    </svg>
  );
}

function IconShieldCheck() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
      <path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z" />
      <path d="m9 12 2 2 4-4" />
    </svg>
  );
}

function IconScale() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
      <path d="m16 16 3-8 3 8c-.87.65-1.92 1-3 1s-2.13-.35-3-1Z" />
      <path d="m2 16 3-8 3 8c-.87.65-1.92 1-3 1s-2.13-.35-3-1Z" />
      <path d="M7 21h10" />
      <path d="M12 3v18" />
      <path d="M3 7h2c2 0 5-1 7-2 2 1 5 2 7 2h2" />
    </svg>
  );
}

function IconLink2() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
      <path d="M9 17H7A5 5 0 0 1 7 7h2" />
      <path d="M15 7h2a5 5 0 1 1 0 10h-2" />
      <line x1="8" x2="16" y1="12" y2="12" />
    </svg>
  );
}

const PRINCIPLE_ICONS: Record<PrincipleKey, () => ReactNode> = {
  workspace: IconWorkflow,
  independence: IconShieldCheck,
  responsibility: IconScale,
  youtube: IconLink2,
};

/**
 * HU-IM-PROMO-01B — Integrity Media connected-publishing presentation dialog.
 * Copy ported from Integrity Media ConnectedPublishingSection (authoritative EN source).
 */
export function IntegrityMediaPresentationModal({
  open,
  onClose,
}: IntegrityMediaPresentationModalProps) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const previouslyFocused = useRef<HTMLElement | null>(null);
  const t = useTranslations("integrityMedia");

  const principles = useMemo(
    () =>
      (["workspace", "independence", "responsibility", "youtube"] as const).map((key) => ({
        key,
        title: t(`principles.${key}.title`),
        body: t(`principles.${key}.body`),
        Icon: PRINCIPLE_ICONS[key],
      })),
    [t],
  );

  useEffect(() => {
    if (!open) {
      return;
    }

    previouslyFocused.current =
      typeof document !== "undefined" && document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    const dialog = dialogRef.current;
    dialog?.focus();

    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
        return;
      }
      if (dialog) {
        trapTabKey(event, dialog);
      }
    }

    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.body.style.overflow = previousOverflow;
      previouslyFocused.current?.focus?.();
    };
  }, [open, onClose]);

  if (!open || typeof document === "undefined") {
    return null;
  }

  // Portaled to body so fixed overlay escapes `.public-home-v2__section--resource`
  // isolation / sibling transformed stacking (same approach as PWA install modal).
  return createPortal(
    <div
      className={`im-promo-modal ${integrityMediaInter.variable}`}
      role="presentation"
      data-hu-surface="integrity-media-modal"
    >
      <button
        type="button"
        className="im-promo-modal__backdrop"
        aria-label={t("closePresentationAria")}
        onClick={onClose}
      />
      <div
        ref={dialogRef}
        className="im-promo-modal__dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
      >
        <div className="im-promo-modal__chrome">
          <p className="im-promo-modal__badge">{t("modalBadge")}</p>
          <Button type="button" variant="secondary" onClick={onClose} aria-label={t("closeAria")}>
            {t("close")}
          </Button>
        </div>

        <div className="im-promo-modal__body">
          <div className="im-promo-modal__header">
            <h2 id={titleId} className="im-promo-modal__title">
              {t("modalTitle")}
            </h2>
            <p className="im-promo-modal__subtitle">
              {t("modalSubtitleLead")}
              <br className="im-promo-modal__subtitle-break" /> {t("modalSubtitleTrail")}
            </p>
          </div>

          <ul className="im-promo-modal__principles">
            {principles.map((principle) => (
              <li key={principle.key} className="im-promo-modal__principle">
                <span className="im-promo-modal__principle-icon">
                  <principle.Icon />
                </span>
                <h3 className="im-promo-modal__principle-title">{principle.title}</h3>
                <p className="im-promo-modal__principle-body">{principle.body}</p>
              </li>
            ))}
          </ul>

          <p className="im-promo-modal__closing">{t("closing")}</p>
          <p className="im-promo-modal__privacy">
            {t("privacyLead")}{" "}
            <a href={INTEGRITY_MEDIA_PRIVACY_URL} target="_blank" rel="noopener noreferrer">
              {t("privacyLink")}
            </a>
            .
          </p>
        </div>

        <div className="im-promo-modal__footer">
          <a
            className="im-promo-modal__explore"
            href={INTEGRITY_MEDIA_EXTERNAL_URL}
            target="_blank"
            rel="noopener noreferrer"
            data-hu-semantic="protected"
          >
            {t("exploreCta")}
          </a>
        </div>
      </div>
    </div>,
    document.body,
  );
}
