import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { DEFAULT_PLATFORM_LANGUAGE } from "@hu/types";

import { resolveBrandForMetadata } from "../../../../../features/brand-localization/resolve-brand-for-metadata";
import { PublicChoiceElectionPage } from "../../../../../features/public-initiative-experience/components/PublicChoiceElectionPage";
import {
  isPublicElectionSocialMetadataEligible,
  publicElectionCanonicalPath,
  selectInitiativeSocialImage,
  toOpenGraphLocale,
} from "../../../../../features/public-initiative-experience/initiative-social-metadata";
import { loadInitiativePageSeoOverride } from "../../../../../features/public-initiative-experience/initiative-social-metadata-for-request";
import {
  loadInitiativeDocumentPublicProjection,
  loadInitiativeDocumentServerData,
} from "../../../../../features/public-initiative-experience/load-initiative-document-server-data";
import { buildPublicPageMetadata } from "../../../../../lib/seo/build-public-page-metadata";

export const dynamic = "force-dynamic";

interface PublicChoiceElectionRouteProps {
  params: Promise<{
    initiativeId: string;
  }>;
}

export async function generateMetadata({ params }: PublicChoiceElectionRouteProps): Promise<Metadata> {
  const { initiativeId } = await params;
  const unavailable: Metadata = { robots: { index: false, follow: false, nocache: true } };

  try {
    const initiative = await loadInitiativeDocumentPublicProjection(initiativeId);
    if (!isPublicElectionSocialMetadataEligible(initiative)) return unavailable;

    const { documentLocale, presentationSeed } = await loadInitiativeDocumentServerData(initiativeId);
    const [brand, t, override] = await Promise.all([
      resolveBrandForMetadata(documentLocale),
      getTranslations("initiativeExperience"),
      loadInitiativePageSeoOverride(initiativeId).catch(() => null),
    ]);
    const title =
      initiative.metadata.communityAssociation?.trim() ||
      presentationSeed.title.trim() ||
      t("sidebar.election.election");
    // This URL represents the public community vote, irrespective of results retention.
    // Only the initiative's published copy is used; no status, counts, or outcome claims.
    const description =
      presentationSeed.description.trim() ||
      t("publicChoice.election.eyebrow", { siteName: brand.siteName });
    const usesLocalizedCopy =
      title === presentationSeed.title.trim() && title !== initiative.title.trim() ||
      description !== initiative.description.trim() && description === presentationSeed.description.trim();
    const socialLocale = usesLocalizedCopy ? documentLocale : initiative.metadata.language || DEFAULT_PLATFORM_LANGUAGE;
    const coverImage = initiative.socialImage;

    // An election is a separate, locale-free document. The initiative's Admin text
    // override applies to the initiative canonical only; its approved image may be reused.
    return buildPublicPageMetadata({
      title,
      description,
      canonicalPath: publicElectionCanonicalPath(initiativeId),
      socialImage: selectInitiativeSocialImage({
        overrideImage: override?.socialImage,
        coverImage: coverImage && {
          ...coverImage,
          alt: usesLocalizedCopy ? coverImage.alt : initiative.metadata.imageAltText || coverImage.alt,
        },
        localizedTitle: presentationSeed.title.trim() || title,
        localizedBrand: brand.siteName,
      }),
      openGraphLocale: toOpenGraphLocale(socialLocale),
      titleBrandSuffix: brand.seoTitleSuffix,
      openGraphSiteName: brand.openGraphBrandName || brand.seoSiteName,
      descriptionMaxLength: 200,
    });
  } catch {
    return unavailable;
  }
}

/**
 * Pack 02A — Election detail/results derived from the Initiative.
 * Route: /initiatives/public/:initiativeId/election
 */
export default async function PublicChoiceElectionRoute({
  params,
}: PublicChoiceElectionRouteProps) {
  const { initiativeId } = await params;
  return <PublicChoiceElectionPage initiativeId={initiativeId} />;
}
