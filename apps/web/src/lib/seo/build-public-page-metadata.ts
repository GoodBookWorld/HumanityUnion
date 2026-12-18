import type { PublicSocialImage } from "@hu/types";
import type { Metadata } from "next";

import { shouldDisallowSearchIndexing } from "../platform-indexing";
import { formatPublicPageTitle, normalizeMetaDescription } from "./normalize-seo-text";
import {
  normalizeCanonicalPath,
  resolvePublicSiteOrigin,
  toAbsolutePublicUrl,
} from "./public-site-url";

export type PublicPageOpenGraphType = "website" | "article" | "profile";

export interface BuildPublicPageMetadataInput {
  /** Primary page title (entity name / SEO title), without requiring a brand suffix. */
  title: string;
  description?: string | null;
  /** Public path beginning with `/`, e.g. `/blog/my-post` (self-canonical when resolved). */
  canonicalPath: string;
  imageUrl?: string | null;
  imageAlt?: string | null;
  /** Prepared social image, or a trusted static asset path. Takes precedence over legacy image fields. */
  socialImage?: PublicSocialImage;
  socialTitle?: string | null;
  socialDescription?: string | null;
  openGraphType?: PublicPageOpenGraphType;
  /** Open Graph locale, in language_TERRITORY form. */
  openGraphLocale?: string;
  /**
   * Brand segment after `|`. Default `Humanity Union`.
   * Blog preserves intentional `Blog | Humanity Union`.
   * Pass `""` when `title` is already a complete document title.
   */
  titleBrandSuffix?: string;
  /**
   * Pack 08I.2 — Open Graph `siteName` (Admin Brand Localization openGraphBrandName /
   * seoSiteName). Omitted when unset so callers without brand stay unchanged.
   */
  openGraphSiteName?: string | null;
  /**
   * Optional further restriction only. Cannot enable indexing when the
   * platform helper already disallows it (staging/dev/other).
   */
  indexable?: boolean;
  descriptionMaxLength?: number;
  /**
   * Step 07C.2 — optional hreflang map (language code → absolute or path URL),
   * including `x-default` when emitted by the request-aware adapter.
   * Omitted → current Pack 01 behavior (canonical only).
   */
  languageAlternates?: Readonly<Record<string, string>> | null;
}

/**
 * Shared public-page Next.js Metadata builder (SEO Pack 01 / Step 07C.2).
 * Entity routes supply content; this helper owns title/canonical/OG/robots shape.
 * Sync only — no Registry fetches or request-header reads.
 */
export function buildPublicPageMetadata(input: BuildPublicPageMetadataInput): Metadata {
  const origin = resolvePublicSiteOrigin();
  const canonicalPath = normalizeCanonicalPath(input.canonicalPath);
  const canonicalUrl = toAbsolutePublicUrl(canonicalPath, origin);

  const brandSuffix =
    input.titleBrandSuffix === undefined ? "Humanity Union" : input.titleBrandSuffix;
  const documentTitle = formatPublicPageTitle(input.title, brandSuffix);

  const description = normalizeMetaDescription(
    input.description,
    input.descriptionMaxLength,
  );

  // Social/OG titles prefer the entity title (or override), not the branded document title.
  const resolvedSocialTitle = input.socialTitle?.trim()
    ? stripToSingleLine(input.socialTitle)
    : stripToSingleLine(input.title) || documentTitle;

  const socialDescription =
    normalizeMetaDescription(input.socialDescription, input.descriptionMaxLength) ??
    description;

  const image = input.socialImage;
  const imageUrl = (image ? image.url : input.imageUrl)?.trim();
  const absoluteImage = imageUrl ? toAbsolutePublicUrl(imageUrl, origin) : undefined;
  const imageAlt = (image ? image.alt : input.imageAlt)?.trim();

  const platformDisallow = shouldDisallowSearchIndexing();
  const disallowIndexing = platformDisallow || input.indexable === false;

  const openGraphType = input.openGraphType ?? "website";
  const canonicalForMetadata = origin ? canonicalUrl : canonicalPath;
  const openGraphSiteName = input.openGraphSiteName?.trim() || undefined;

  const languageAlternates = normalizeLanguageAlternates(
    input.languageAlternates,
    origin,
  );

  return {
    title: documentTitle,
    ...(description ? { description } : {}),
    alternates: {
      canonical: canonicalForMetadata,
      ...(languageAlternates ? { languages: languageAlternates } : {}),
    },
    robots: disallowIndexing
      ? { index: false, follow: false, nocache: true }
      : { index: true, follow: true },
    openGraph: {
      title: resolvedSocialTitle,
      ...(socialDescription ? { description: socialDescription } : {}),
      url: canonicalForMetadata,
      type: openGraphType,
      ...(input.openGraphLocale ? { locale: input.openGraphLocale } : {}),
      ...(openGraphSiteName ? { siteName: openGraphSiteName } : {}),
      ...(absoluteImage
        ? {
            images: [
              {
                url: absoluteImage,
                ...(image ? { width: image.width, height: image.height, type: image.mimeType } : {}),
                ...(imageAlt ? { alt: imageAlt } : {}),
              },
            ],
          }
        : {}),
    },
    twitter: {
      card: absoluteImage ? "summary_large_image" : "summary",
      title: resolvedSocialTitle,
      ...(socialDescription ? { description: socialDescription } : {}),
      ...(absoluteImage
        ? { images: image && imageAlt ? [{ url: absoluteImage, alt: imageAlt }] : [absoluteImage] }
        : {}),
    },
  };
}

function normalizeLanguageAlternates(
  languageAlternates: Readonly<Record<string, string>> | null | undefined,
  origin: string,
): Record<string, string> | undefined {
  if (!languageAlternates) {
    return undefined;
  }
  const entries = Object.entries(languageAlternates).filter(
    ([code, path]) => Boolean(code.trim()) && Boolean(path?.trim()),
  );
  if (entries.length === 0) {
    return undefined;
  }
  const out: Record<string, string> = {};
  for (const [code, pathOrUrl] of entries) {
    out[code.trim()] = toAbsolutePublicUrl(pathOrUrl.trim(), origin);
  }
  return out;
}

function stripToSingleLine(value: string): string {
  return value.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}
