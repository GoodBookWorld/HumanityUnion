import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";

import { ProfileField } from "../../../../components/member/ProfileField";
import { ProfileSection } from "../../../../components/member/ProfileSection";
import { CivicIntegrationPanel } from "../../../../features/capability02-integration/components/CivicIntegrationPanel";
import { getPublicDecisionSession } from "../../../../features/decision-session/api";
import { DecisionSessionStructuredSections } from "../../../../features/initiative-decision-session-lifecycle/components/DecisionSessionStructuredSections";
import { CivicPublicTranslatedSection } from "../../../../features/language";
import { formatPublicRecordDate } from "../../../../features/language/format-lifecycle-date-time";
import { publicRecordCodeLabel } from "../../../../features/language/public-record-code-label";

import "./public-decision-session-page.css";

interface PublicDecisionSessionPageProps {
  params: Promise<{
    sessionId: string;
  }>;
}

export default async function PublicDecisionSessionPage({
  params,
}: PublicDecisionSessionPageProps) {
  const { sessionId } = await params;
  const t = await getTranslations("initiativeExperience");
  const locale = await getLocale();
  let session = null;

  try {
    session = await getPublicDecisionSession(sessionId);
  } catch {
    session = null;
  }

  if (!session) {
    return (
      <main className="public-decision-session-page">
        <h1>{t("publicChrome.unavailableDecisionSession")}</h1>
        <p>{t("publicChrome.unavailableDecisionSessionBody")}</p>
        <p className="public-decision-session-page__back">
          <Link href="/">{t("common.backToHome")}</Link>
        </p>
      </main>
    );
  }

  const present = (value: string | null | undefined) =>
    formatPublicRecordDate(locale, value) ?? "—";

  return (
    <main className="public-decision-session-page">
      <header className="public-decision-session-page__header">
        <h1 className="public-decision-session-page__title" dir="auto">
          {session.title}
        </h1>
        <p className="public-decision-session-page__subtitle">{t("stages.decision_session")}</p>
      </header>

      <ProfileSection title={t("publicChrome.sessionSection")}>
        <CivicPublicTranslatedSection
          sourceKind="decision_session"
          sourceRecordId={session.sessionId}
          fallbackFields={{
            title: session.title,
            purpose: session.purpose,
            decisionQuestion: session.decisionQuestion,
          }}
          fieldOrder={["title", "purpose", "decisionQuestion"]}
        />
        <DecisionSessionStructuredSections
          structured={session.structuredContent}
          labels={{
            context: t("author.decisionSession.sections.context"),
            objectives: t("author.decisionSession.sections.objectives"),
            options: t("author.decisionSession.sections.options"),
            arguments: t("author.decisionSession.sections.arguments"),
            risks: t("author.decisionSession.sections.risks"),
            dependencies: t("author.decisionSession.sections.dependencies"),
            requiredResources: t("author.decisionSession.sections.requiredResources"),
            timeline: t("author.decisionSession.sections.timeline"),
            participants: t("author.decisionSession.sections.participants"),
            roles: t("author.decisionSession.sections.roles"),
            unresolvedQuestions: t("author.decisionSession.sections.unresolvedQuestions"),
          }}
        />
        <ProfileField
          label={t("author.proposal.statusLabel")}
          value={publicRecordCodeLabel(t, session.status)}
        />
        <ProfileField label={t("publicChrome.steward")} value={session.stewardDisplayName} />
        <ProfileField
          label={t("publicChrome.currentInitiativeVersion")}
          value={t("common.versionN", { version: session.initiativeVersion })}
        />
        <ProfileField label={t("publicChrome.opens")} value={present(session.opensAt)} />
        <ProfileField label={t("publicChrome.closes")} value={present(session.closesAt)} />
        <ProfileField label={t("phases.published")} value={present(session.publishedAt)} />
        {session.closedAt ? (
          <ProfileField
            label={t("author.collectiveDecision.statuses.closed")}
            value={present(session.closedAt)}
          />
        ) : null}
      </ProfileSection>

      <ProfileSection title={t("publicChrome.revisionHistory")}>
        {session.decisionPackage.revisions.length > 0 ? (
          <ul>
            {session.decisionPackage.revisions.map((revision) => (
              <li key={revision.revisionId}>
                <Link
                  href={`/initiatives/public/${encodeURIComponent(session.initiativeId)}/revisions/${revision.version}`}
                >
                  {t("common.versionN", { version: revision.version })}
                  {revision.isCurrent ? ` ${t("publicChrome.currentMarker")}` : ""}
                </Link>
                <p dir="auto">{revision.revisionSummary}</p>
              </li>
            ))}
          </ul>
        ) : (
          <p>{t("publicChrome.noRevisions")}</p>
        )}
      </ProfileSection>

      <ProfileSection title={t("stages.analysis")}>
        {session.decisionPackage.analyses.length > 0 ? (
          <ul>
            {session.decisionPackage.analyses.map((analysis) => (
              <li key={analysis.analysisId}>
                <Link
                  href={`/initiative-analyses/public/${encodeURIComponent(analysis.analysisId)}`}
                >
                  {analysis.title}
                </Link>
                <p>
                  {analysis.authorDisplayName} ·{" "}
                  {t("common.versionN", { version: analysis.initiativeVersion })}
                </p>
              </li>
            ))}
          </ul>
        ) : (
          <p>{t("publicChrome.noAnalyses")}</p>
        )}
      </ProfileSection>

      <ProfileSection title={t("stages.proposal")}>
        {session.decisionPackage.proposals.length > 0 ? (
          <ul>
            {session.decisionPackage.proposals.map((proposal) => (
              <li key={proposal.proposalId}>
                <Link
                  href={`/improvement-proposals/public/${encodeURIComponent(proposal.proposalId)}`}
                >
                  {proposal.targetSection}: {proposal.proposedChange}
                </Link>
                <p>
                  {publicRecordCodeLabel(t, proposal.status)} · {proposal.authorDisplayName}
                </p>
              </li>
            ))}
          </ul>
        ) : (
          <p>{t("publicChrome.noProposals")}</p>
        )}
      </ProfileSection>

      <CivicIntegrationPanel entityType="decision-session" entityId={sessionId} />

      <p className="public-decision-session-page__back">
        <Link href={`/initiatives/public/${encodeURIComponent(session.initiativeId)}`}>
          {t("publicChoice.election.backToInitiativePlain")}
        </Link>
      </p>
    </main>
  );
}
