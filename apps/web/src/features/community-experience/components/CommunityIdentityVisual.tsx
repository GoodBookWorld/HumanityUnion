"use client";

import { useTranslations } from "next-intl";

import type { CommunityRepresentativeVisual } from "@hu/types";

interface CommunityIdentityVisualProps {
  communityName: string;
  activityArea: string;
  visual: CommunityRepresentativeVisual;
}

export function CommunityIdentityVisual({
  communityName,
  activityArea,
  visual,
}: CommunityIdentityVisualProps) {
  const t = useTranslations("publicGeo.shared");

  if (visual.kind === "image" && visual.imageHref) {
    return (
      <figure className="community-identity__visual">
        <img
          className="community-identity__visual-image"
          src={visual.imageHref}
          alt={t("representativeVisualAlt", { name: communityName })}
        />
        <figcaption className="community-identity__visual-caption">{visual.caption}</figcaption>
      </figure>
    );
  }

  return (
    <figure className="community-identity__visual community-identity__visual--placeholder" aria-hidden="true">
      <div
        className="community-identity__visual-frame"
        data-activity-area={activityArea}
      >
        <span className="community-identity__visual-initials">{visual.initials}</span>
      </div>
    </figure>
  );
}
