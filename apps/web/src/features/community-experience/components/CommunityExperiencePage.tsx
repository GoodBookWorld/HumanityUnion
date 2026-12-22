import {
  loadCommunityExperiencePageData,
  type CommunityExperiencePageData,
} from "../../public-projection-engine";
import { CommunityGeographicNavigator } from "./CommunityGeographicNavigator";
import { CommunityIdentitySection } from "./CommunityIdentitySection";
import { CommunityImpactOverviewSection } from "./CommunityImpactOverviewSection";
import { CommunityParticipationPipelineSection } from "./CommunityParticipationPipelineSection";
import { CommunityStatisticsSection } from "./CommunityStatisticsSection";
import { FindYourCommunitySection } from "./FindYourCommunitySection";
import { LatestCommunityInitiativesSection } from "./LatestCommunityInitiativesSection";
import { RegistrationGatewayWorkspaceSection } from "./RegistrationGatewayWorkspaceSection";

interface CommunityExperiencePageProps {
  slug: string;
  projections: CommunityExperiencePageData["projections"];
  catalog: CommunityExperiencePageData["catalog"];
}

export async function CommunityExperiencePage({
  slug,
  projections,
  catalog,
}: CommunityExperiencePageProps) {
  const { identity, statistics, pipeline, latestInitiatives, impactOverview } = projections;

  return (
    <div className="community-experience-page">
      <CommunityGeographicNavigator identity={identity} />

      <main className="community-experience-page__main">
        <div className="community-experience-page__content">
          <CommunityIdentitySection identity={identity} />
          <CommunityStatisticsSection projection={statistics} communityName={identity.name} />
          {pipeline ? (
            <CommunityParticipationPipelineSection projection={pipeline} communityName={identity.name} />
          ) : null}
          <LatestCommunityInitiativesSection
            projection={latestInitiatives}
            communityName={identity.name}
          />
          {impactOverview ? <CommunityImpactOverviewSection projection={impactOverview} /> : null}
          <FindYourCommunitySection catalog={catalog} currentCommunitySlug={slug} />
          <RegistrationGatewayWorkspaceSection communityName={identity.name} />
        </div>
      </main>
    </div>
  );
}

export { loadCommunityExperiencePageData };
