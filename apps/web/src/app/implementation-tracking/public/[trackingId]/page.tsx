import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";

import { ProfileField } from "../../../../components/member/ProfileField";
import { ProfileSection } from "../../../../components/member/ProfileSection";
import { CivicIntegrationPanel } from "../../../../features/capability02-integration/components/CivicIntegrationPanel";
import { getPublicInitiativeImplementationTracking } from "../../../../features/initiative-implementation-tracking/api";
import { listPublicOfficialResponsesForInitiative } from "../../../../features/official-response/api";
import { listPublicCivicAccountabilitiesForInitiative } from "../../../../features/civic-accountability/api";
import { OfficialResponsesPublicSection } from "../../../../features/official-response/components/OfficialResponsesPublicSection";
import { CivicAccountabilityPublicSection } from "../../../../features/civic-accountability/components/CivicAccountabilityPublicSection";
import { listPublicInitiativePublicImpactsForTracking } from "../../../../features/initiative-public-impact/api";
import { CivicPublicTranslatedSection, joinLinesForDisplay } from "../../../../features/language";
import { formatPublicRecordDate } from "../../../../features/language/format-lifecycle-date-time";
import { publicRecordCodeLabel } from "../../../../features/language/public-record-code-label";

interface PublicImplementationTrackingPageProps {
  params: Promise<{
    trackingId: string;
  }>;
}

export default async function PublicImplementationTrackingPage({
  params,
}: PublicImplementationTrackingPageProps) {
  const { trackingId } = await params;
  const t = await getTranslations("initiativeExperience");
  const locale = await getLocale();
  const present = (value: string | null | undefined) =>
    formatPublicRecordDate(locale, value) ?? "—";
  const tracking = await getPublicInitiativeImplementationTracking(trackingId);

  if (!tracking) {
    return (
      <main className="hu-page-container hu-page-container--sectioned">
        <h1>{t("publicChrome.unavailableTracking")}</h1>
        <p>{t("publicChrome.unavailableTrackingBody")}</p>
        <p>
          <Link href="/">{t("common.backToHome")}</Link>
        </p>
      </main>
    );
  }

  let publicImpacts: Awaited<ReturnType<typeof listPublicInitiativePublicImpactsForTracking>> = [];
  let officialResponses: Awaited<
    ReturnType<typeof listPublicOfficialResponsesForInitiative>
  > | null = null;
  let civicAccountability: Awaited<
    ReturnType<typeof listPublicCivicAccountabilitiesForInitiative>
  > = [];

  try {
    publicImpacts = await listPublicInitiativePublicImpactsForTracking(trackingId);
  } catch {
    publicImpacts = [];
  }

  try {
    officialResponses = await listPublicOfficialResponsesForInitiative(tracking.initiativeId);
  } catch {
    officialResponses = null;
  }

  try {
    civicAccountability = await listPublicCivicAccountabilitiesForInitiative(tracking.initiativeId);
  } catch {
    civicAccountability = [];
  }

  return (
    <main className="hu-page-container hu-page-container--sectioned">
      <header>
        <h1>{t("stages.tracking")}</h1>
        <p>{t("publicChrome.trackingSubtitle")}</p>
      </header>

      <ProfileSection title={t("stages.tracking")}>
        <CivicPublicTranslatedSection
          sourceKind="implementation_tracking"
          sourceRecordId={tracking.trackingId}
          fallbackFields={{
            currentStage: tracking.currentStage,
            summary: tracking.summary,
            notes: tracking.notes ?? "",
            approvedAction: tracking.approvedAction ?? "",
            dependencies: joinLinesForDisplay(tracking.dependencies),
            obstacles: joinLinesForDisplay(tracking.obstacles),
            evidenceReferences: joinLinesForDisplay(tracking.evidenceReferences),
          }}
          fieldOrder={[
            "currentStage",
            "summary",
            "notes",
            "approvedAction",
            "dependencies",
            "obstacles",
            "evidenceReferences",
          ]}
        />
        <ProfileField
          label={t("author.proposal.statusLabel")}
          value={publicRecordCodeLabel(t, tracking.status)}
        />
        <ProfileField label={t("common.author")} value={tracking.authorDisplayName} />
        {tracking.activatedAt ? (
          <ProfileField label={t("publicChrome.activated")} value={present(tracking.activatedAt)} />
        ) : null}
        {tracking.completedAt ? (
          <ProfileField label={t("states.completed")} value={present(tracking.completedAt)} />
        ) : null}
        {tracking.archivedAt ? (
          <ProfileField label={t("phases.archived")} value={present(tracking.archivedAt)} />
        ) : null}
      </ProfileSection>

      {tracking.executionHistory.length > 0 ? (
        <ProfileSection title={t("publicCivicFields.implementation_tracking.executionHistory")}>
          <ul>
            {tracking.executionHistory.map((entry) => (
              <li key={entry.updateId}>
                <h2 dir="auto">{entry.title}</h2>
                <p dir="auto">{entry.summary}</p>
                <ProfileField label={t("publicCivicFields.public_impact.evidence")} value={entry.evidence} />
                {entry.references.length > 0 ? (
                  <ProfileField
                    label={t("author.commitment.sections.references")}
                    value={entry.references.join(", ")}
                  />
                ) : null}
                <p>
                  {entry.authorDisplayName} · {present(entry.createdAt)}
                </p>
              </li>
            ))}
          </ul>
        </ProfileSection>
      ) : null}

      {publicImpacts.length > 0 ? (
        <ProfileSection title={t("stages.public_impact")}>
          <ul>
            {publicImpacts.map((impact) => (
              <li key={impact.impactId}>
                <Link href={`/public-impact/${encodeURIComponent(impact.impactId)}`}>
                  {impact.title}
                </Link>
                <p>
                  {publicRecordCodeLabel(t, impact.status)} · {impact.affectedCommunity} ·{" "}
                  {impact.authorDisplayName} ·{" "}
                  {t("publicChrome.evidenceItems", { count: impact.evidenceCount })}
                </p>
                <p dir="auto">{impact.observedImpact}</p>
              </li>
            ))}
          </ul>
        </ProfileSection>
      ) : null}

      {officialResponses && officialResponses.responses.length > 0 ? (
        <ProfileSection title={t("stages.official_response")}>
          <OfficialResponsesPublicSection responses={officialResponses.responses} />
        </ProfileSection>
      ) : null}

      {civicAccountability.length > 0 ? (
        <ProfileSection title={t("publicChrome.civicAccountability")}>
          <CivicAccountabilityPublicSection records={civicAccountability} />
        </ProfileSection>
      ) : null}

      <nav aria-label={t("publicChrome.platformIntegration")}>
        <Link href={`/initiatives/public/${encodeURIComponent(tracking.initiativeId)}`}>
          {t("publicChrome.viewInitiative")}
        </Link>
        <Link
          href={`/initiative-implementation-commitments/public/${encodeURIComponent(tracking.commitmentId)}`}
        >
          {t("publicChrome.viewCommitment")}
        </Link>
      </nav>

      <CivicIntegrationPanel entityType="implementation-tracking" entityId={trackingId} />

      <p>
        <Link href="/">{t("common.backToHome")}</Link>
      </p>
    </main>
  );
}
