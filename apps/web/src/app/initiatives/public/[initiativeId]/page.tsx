import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import { DEFAULT_PLATFORM_LANGUAGE } from "@hu/types";

import { CanonicalInitiativeExperienceLoader } from "../../../../features/public-initiative-experience/components/CanonicalInitiativeExperienceLoader";
import {
  publicInitiativeCanonicalPath,
  selectInitiativeSocialImage,
  toOpenGraphLocale,
} from "../../../../features/public-initiative-experience/initiative-social-metadata";
import { loadInitiativePageSeoOverride } from "../../../../features/public-initiative-experience/initiative-social-metadata-for-request";
import {
  initiativeMetadataFieldsFromPresentationSeed,
  loadInitiativeDocumentServerData,
} from "../../../../features/public-initiative-experience/load-initiative-document-server-data";
import { selectInitiativeDetailDescription } from "../../../../features/public-initiative-experience/select-initiative-detail-description";
import { resolveBrandForMetadata } from "../../../../features/brand-localization/resolve-brand-for-metadata";
import {
  buildPublicPageMetadataForRequest,
  resolvePublicSeoMetadataDocumentPaths,
} from "../../../../lib/seo/build-public-page-metadata-for-request";
import { applyPageSeoOverrideToMetadataInput } from "../../../../lib/seo/apply-page-seo-override";
import { resolveLocalizedPublicMetadataCopy } from "../../../../lib/seo/resolve-localized-public-metadata-copy";
import { JsonLdScript, buildWebPageJsonLd } from "../../../../lib/seo/structured-data";

export const dynamic = "force-dynamic";

interface PublicInitiativePageProps {
  params: Promise<{
    initiativeId: string;
  }>;
}

/**
 * Social preview metadata for the public Initiative URL.
 * Petition deep-links (`#petition`) share this page's Open Graph tags.
 *
 * Pack 02I — when a current cached civic translation exists for the document
 * locale, title/description may use that copy. Never calls Gemini / generate.
 * Step 07C.3 — canonical/hreflang are request-aware (locale-free or SEO-prefixed).
 * Pack 08I.2 — brand title suffix from Admin Brand Localization.
 */
export async function generateMetadata({
  params,
}: PublicInitiativePageProps): Promise<Metadata> {
  const { initiativeId } = await params;
  const localeFreeCanonicalPath = publicInitiativeCanonicalPath(initiativeId);
  const requestLocale = await getLocale();
  const brand = await resolveBrandForMetadata(requestLocale);

  try {
    const documentData = await loadInitiativeDocumentServerData(initiativeId);
    const initiative = documentData.initiative;
    const description =
      initiative.description.trim() || `${initiative.title} on ${brand.seoSiteName}`;

    const translationFields = initiativeMetadataFieldsFromPresentationSeed({
      canonicalTitle: initiative.title,
      canonicalDescription: initiative.description,
      seed: documentData.presentationSeed,
    });
    const localized = resolveLocalizedPublicMetadataCopy({
      title: initiative.title,
      description,
      locale: documentData.documentLocale,
      translatedTitle: translationFields.translatedTitle,
      translatedDescription: translationFields.translatedDescription,
    });

    const override = await loadInitiativePageSeoOverride(initiativeId);
    // Keep existing Admin copy precedence, but do not feed a raw override image URL to SEO.
    const { seoTitle, seoDescription, socialTitle, socialDescription } = override?.fields ?? {};
    const sourceLocale = initiative.metadata.language || DEFAULT_PLATFORM_LANGUAGE;
    const socialLocale = localized.usedTranslation ? documentData.documentLocale : sourceLocale;
    const coverImage = initiative.socialImage;

    return buildPublicPageMetadataForRequest({
      ...applyPageSeoOverrideToMetadataInput(
        {
          title: localized.title,
          description: localized.description,
          canonicalPath: localeFreeCanonicalPath,
          socialTitle: localized.title,
          socialDescription: localized.description,
          socialImage: selectInitiativeSocialImage({
            overrideImage: override?.socialImage,
            coverImage: coverImage && {
              ...coverImage,
              alt: localized.usedTranslation ? coverImage.alt : initiative.metadata.imageAltText || coverImage.alt,
            },
            localizedTitle: localized.title,
            localizedBrand: brand.siteName,
          }),
          openGraphType: "website",
          openGraphLocale: toOpenGraphLocale(socialLocale),
          descriptionMaxLength: 200,
          titleBrandSuffix: brand.seoTitleSuffix,
          openGraphSiteName: brand.openGraphBrandName || brand.seoSiteName,
        },
        { seoTitle, seoDescription, socialTitle, socialDescription },
      ),
      localeFreeCanonicalPath,
    });
  } catch {
    return buildPublicPageMetadataForRequest({
      title: "Initiative",
      description: `Public Initiative on ${brand.seoSiteName}`,
      canonicalPath: localeFreeCanonicalPath,
      localeFreeCanonicalPath,
      openGraphType: "website",
      indexable: false,
      titleBrandSuffix: brand.seoTitleSuffix,
      openGraphSiteName: brand.openGraphBrandName || brand.seoSiteName,
    });
  }
}

/**
 * Canonical Initiative experience. Client-loads with credentials so
 * viewerIsSteward / Manage / Author Mode match the authenticated session
 * for both Workspace and Header entry paths.
 *
 * SEO-BING-03D — the anonymous public projection seeds the loading state with
 * the canonical title/description for server HTML. Never fetch the Experience
 * endpoint here: it records a view and carries viewer-specific state.
 */
export default async function PublicInitiativePage({ params }: PublicInitiativePageProps) {
  const { initiativeId } = await params;
  const canonicalPath = publicInitiativeCanonicalPath(initiativeId);
  const locale = await getLocale();
  const brand = await resolveBrandForMetadata(locale);
  const tNav = await getTranslations("navigation");

  let structuredData = null;
  let canonicalSharePath = canonicalPath;
  let initialPresentation:
    | { title: string; description: string }
    | undefined;
  let initialPublicSummary:
    | { title: string; description: string }
    | undefined;
  try {
    const documentData = await loadInitiativeDocumentServerData(initiativeId);
    const initiative = documentData.initiative;
    initialPresentation = documentData.presentationSeed;
    initialPublicSummary = {
      title: initiative.title,
      description: selectInitiativeDetailDescription(initiative.description),
    };

    const [override, documentPaths] = await Promise.all([
      loadInitiativePageSeoOverride(initiativeId).catch(() => null),
      resolvePublicSeoMetadataDocumentPaths({ localeFreeCanonicalPath: canonicalPath }),
    ]);
    canonicalSharePath = documentPaths.selfCanonicalPath;
    const description =
      (initialPresentation?.description || initiative.description).trim() ||
      `${initialPresentation?.title || initiative.title} on ${brand.seoSiteName}`;

    structuredData = buildWebPageJsonLd({
      name: initialPresentation?.title || initiative.title,
      description,
      canonicalPath,
      imageUrl: selectInitiativeSocialImage({
        overrideImage: override?.socialImage,
        coverImage: initiative.socialImage,
        localizedTitle: initialPresentation?.title || initiative.title,
        localizedBrand: brand.siteName,
      }).url,
      breadcrumbs: [
        { name: tNav("home"), path: "/" },
        { name: tNav("initiatives"), path: "/initiatives" },
        { name: initialPresentation?.title || initiative.title, path: canonicalPath },
      ],
    });
  } catch {
    structuredData = null;
    initialPublicSummary = undefined;
  }

  return (
    <>
      <JsonLdScript data={structuredData} />
      <CanonicalInitiativeExperienceLoader
        initiativeId={initiativeId}
        canonicalSharePath={canonicalSharePath}
        initialPresentation={initialPresentation}
        initialPublicSummary={initialPublicSummary}
      />
    </>
  );
}
