import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";

import { ProfileField } from "../../../components/member/ProfileField";
import { ProfileSection } from "../../../components/member/ProfileSection";
import { CivicIntegrationPanel } from "../../../features/capability02-integration/components/CivicIntegrationPanel";
import { getPublicInitiativePublicImpact } from "../../../features/initiative-public-impact/api";
import { getPublicCivicArchiveForImpact } from "../../../features/public-civic-archive/api";
import { CivicPublicTranslatedSection } from "../../../features/language";
import { formatPublicRecordDate } from "../../../features/language/format-lifecycle-date-time";
import { publicRecordCodeLabel } from "../../../features/language/public-record-code-label";

interface PublicImpactPageProps {
  params: Promise<{
    impactId: string;
  }>;
}

export default async function PublicImpactPage({ params }: PublicImpactPageProps) {
  const { impactId } = await params;
  const t = await getTranslations("initiativeExperience");
  const locale = await getLocale();
  const present = (value: string | null | undefined) =>
    formatPublicRecordDate(locale, value) ?? "—";
  const impact = await getPublicInitiativePublicImpact(impactId);
  const archiveRecord =
    impact?.status === "verified" ? await getPublicCivicArchiveForImpact(impactId) : null;

  if (!impact) {
    return (
      <main className="hu-page-container hu-page-container--sectioned">
        <h1>{t("publicChrome.unavailableImpact")}</h1>
        <p>{t("publicChrome.unavailableImpactBody")}</p>
        <p>
          <Link href="/">{t("common.backToHome")}</Link>
        </p>
      </main>
    );
  }

  return (
    <main className="hu-page-container hu-page-container--sectioned">
      <header>
        <h1 dir="auto">{impact.title}</h1>
        <p>{t("publicChrome.impactSubtitle")}</p>
      </header>

      <ProfileSection title={t("stages.public_impact")}>
        <CivicPublicTranslatedSection
          sourceKind="public_impact"
          sourceRecordId={impact.impactId}
          fallbackFields={{
            title: impact.title,
            summary: impact.summary,
            observedImpact: impact.observedImpact,
            affectedCommunity: impact.affectedCommunity,
            evidenceSummary: impact.evidenceSummary,
          }}
          fieldOrder={[
            "title",
            "summary",
            "observedImpact",
            "affectedCommunity",
            "evidenceSummary",
          ]}
        />
        <ProfileField
          label={t("author.proposal.statusLabel")}
          value={publicRecordCodeLabel(t, impact.status)}
        />
        <ProfileField label={t("common.author")} value={impact.authorDisplayName} />
        {impact.publishedAt ? (
          <ProfileField label={t("phases.published")} value={present(impact.publishedAt)} />
        ) : null}
        {impact.verifiedAt ? (
          <ProfileField
            label={t("author.officialResponse.verificationStatuses.verified")}
            value={present(impact.verifiedAt)}
          />
        ) : null}
        {impact.archivedAt ? (
          <ProfileField label={t("phases.archived")} value={present(impact.archivedAt)} />
        ) : null}
      </ProfileSection>

      {impact.evidence.length > 0 ? (
        <ProfileSection title={t("publicCivicFields.public_impact.evidence")}>
          <ul>
            {impact.evidence.map((item) => (
              <li key={item.evidenceId}>
                <h2 dir="auto">{item.title}</h2>
                <p dir="auto">{item.description}</p>
                <ProfileField
                  label={t("publicChrome.referenceType")}
                  value={publicRecordCodeLabel(t, item.referenceType)}
                />
                {item.referenceUrl ? (
                  <ProfileField label={t("publicChrome.referenceUrl")} value={item.referenceUrl} />
                ) : null}
                <p>
                  {item.authorDisplayName} · {present(item.createdAt)}
                </p>
              </li>
            ))}
          </ul>
        </ProfileSection>
      ) : null}

      {archiveRecord ? (
        <ProfileSection title={t("publicChrome.archiveInclusion")}>
          <Link href={`/civic-archive/${encodeURIComponent(impact.initiativeId)}`}>
            {t("publicChrome.openArchive")}
          </Link>
        </ProfileSection>
      ) : null}

      <CivicIntegrationPanel entityType="public-impact" entityId={impactId} />

      <nav aria-label={t("publicChrome.platformIntegration")}>
        <Link href={`/initiatives/public/${encodeURIComponent(impact.initiativeId)}`}>
          {t("publicChrome.viewInitiative")}
        </Link>
        <Link href={`/implementation-tracking/public/${encodeURIComponent(impact.trackingId)}`}>
          {t("publicChrome.viewTracking")}
        </Link>
      </nav>

      <p>
        <Link href="/">{t("common.backToHome")}</Link>
      </p>
    </main>
  );
}
