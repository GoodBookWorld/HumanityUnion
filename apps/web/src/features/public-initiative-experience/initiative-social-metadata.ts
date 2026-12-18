import type { PublicInitiativeProjection, PublicSocialImage } from "@hu/types";

export const INITIATIVE_SOCIAL_FALLBACK_PATH = "/brand/civic-social-card.png";

export function publicInitiativeCanonicalPath(initiativeId: string): string {
  return `/initiatives/public/${encodeURIComponent(initiativeId)}`;
}

export function publicElectionCanonicalPath(initiativeId: string): string {
  return `${publicInitiativeCanonicalPath(initiativeId)}/election`;
}

/** Anonymous projection is the visibility boundary; old API versions may omit the profile. */
export function isPublicElectionSocialMetadataEligible(
  initiative: Pick<PublicInitiativeProjection, "lifecycleProfile" | "isAdministrativelyBlocked">,
): boolean {
  return initiative.lifecycleProfile === "PUBLIC_CHOICE" && !initiative.isAdministrativelyBlocked;
}

export function toOpenGraphLocale(locale: string): string | undefined {
  try {
    const { language, region } = new Intl.Locale(locale).maximize();
    return region ? `${language}_${region}` : undefined;
  } catch {
    return undefined;
  }
}

/** The API fields are optional across rollouts. Reject malformed descriptors without URL probes. */
export function validatePublicSocialImage(value: unknown): PublicSocialImage | undefined {
  if (!value || typeof value !== "object") return undefined;
  const { url, width, height, mimeType, alt } = value as Partial<PublicSocialImage>;
  if (
    typeof url !== "string" ||
    !/^https:\/\/[^/?#]/i.test(url) ||
    /[\s\\]/.test(url) ||
    typeof width !== "number" ||
    !Number.isSafeInteger(width) ||
    width <= 0 ||
    typeof height !== "number" ||
    !Number.isSafeInteger(height) ||
    height <= 0 ||
    (mimeType !== "image/jpeg" && mimeType !== "image/png") ||
    (alt !== undefined && typeof alt !== "string")
  ) {
    return undefined;
  }
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" || !parsed.hostname || parsed.username || parsed.password) {
      return undefined;
    }
  } catch {
    return undefined;
  }

  return { url, width, height, mimeType, ...(alt?.trim() ? { alt: alt.trim() } : {}) };
}

export function selectInitiativeSocialImage(input: {
  overrideImage?: PublicSocialImage;
  coverImage?: PublicSocialImage;
  localizedTitle: string;
  localizedBrand: string;
}): PublicSocialImage {
  const image =
    validatePublicSocialImage(input.overrideImage) ?? validatePublicSocialImage(input.coverImage);

  if (image) return { ...image, alt: image.alt || input.localizedTitle };

  // This trusted, version-controlled file is resolved against the public site origin by the builder.
  return {
    url: INITIATIVE_SOCIAL_FALLBACK_PATH,
    width: 1200,
    height: 630,
    mimeType: "image/png",
    alt: input.localizedBrand,
  };
}
