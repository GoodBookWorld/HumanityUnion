"use client";

import { useId, useState } from "react";
import { useTranslations } from "next-intl";

import { integrityMediaInter } from "../integrity-media-inter";
import { IntegrityMediaHoneycomb } from "./IntegrityMediaHoneycomb";
import { IntegrityMediaPresentationModal } from "./IntegrityMediaPresentationModal";

import "./integrity-media-home.css";

/**
 * HU-IM-PROMO-01B — compact Integrity Media promotional strip on the public homepage.
 * Placed immediately after ACTUC. Opens connected-publishing presentation modal.
 */
export function PublicHomeIntegrityMediaSection() {
  const titleId = useId();
  const [modalOpen, setModalOpen] = useState(false);
  const t = useTranslations("integrityMedia");

  return (
    <section
      className={`public-home-v2__section public-home-v2__section--resource public-home-v2__section--integrity-media ${integrityMediaInter.variable}`}
      aria-labelledby={titleId}
      data-hu-surface="integrity-media-promo"
    >
      <IntegrityMediaHoneycomb />
      <div className="im-promo-home">
        <div className="im-promo-home__row">
          <div className="im-promo-home__identity">
            <div className="im-promo-home__brand">
              <img
                className="im-promo-home__logo"
                src="/illustrations/integrity-media/3d-logo.webp"
                alt=""
                width={64}
                height={64}
                decoding="async"
              />
              <div className="im-promo-home__lockup">
                <p id={titleId} className="im-promo-home__title">
                  <span className="im-promo-home__title-integrity">Integrity</span>
                  <span className="im-promo-home__title-media">Media</span>
                </p>
                <p className="im-promo-home__tagline">{t("tagline")}</p>
              </div>
            </div>
          </div>

          <button
            type="button"
            className="im-promo-home__cta"
            aria-haspopup="dialog"
            aria-expanded={modalOpen}
            onClick={() => setModalOpen(true)}
          >
            <span className="im-promo-home__cta-dot" aria-hidden="true" />
            <span>{t("ctaBadge")}</span>
          </button>
        </div>
      </div>

      <IntegrityMediaPresentationModal open={modalOpen} onClose={() => setModalOpen(false)} />
    </section>
  );
}
