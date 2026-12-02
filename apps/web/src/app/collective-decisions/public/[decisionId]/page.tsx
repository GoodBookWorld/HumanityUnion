import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";

import { ProfileField } from "../../../../components/member/ProfileField";
import { ProfileSection } from "../../../../components/member/ProfileSection";
import { CivicIntegrationPanel } from "../../../../features/capability02-integration/components/CivicIntegrationPanel";
import { getCollaborativeAnalysisByInitiativeId } from "../../../../features/collaborative-analysis/api";
import { getPublicCollectiveDecision } from "../../../../features/collective-decision/api";
import { getPublicInitiativeCollectiveDecision } from "../../../../features/initiative-collective-decision/api";
import { getPublicCivicActionPackageForDecision } from "../../../../features/civic-action-package/api";
import { listPublicOfficialResponsesForCap } from "../../../../features/official-response/api";
import { OfficialResponsesPublicSection } from "../../../../features/official-response/components/OfficialResponsesPublicSection";
import { MembershipPlatformStatisticsSection } from "../../../../features/membership/components/MembershipPlatformStatisticsSection";
import { listPublicInitiativeImplementationCommitmentsForDecision } from "../../../../features/initiative-implementation-commitment/api";
import { getPetitionByCollectiveDecisionId } from "../../../../features/petition/api";
import { CivicPublicTranslatedSection } from "../../../../features/language";
import { formatPublicRecordDate } from "../../../../features/language/format-lifecycle-date-time";
import { publicRecordCodeLabel } from "../../../../features/language/public-record-code-label";
import { CollectiveDecisionStructuredSections } from "../../../../features/initiative-collective-decision-lifecycle/components/CollectiveDecisionStructuredSections";
import {
  CollectiveDecisionSystemMessages,
  collectiveDecisionOutcomeValues,
} from "../../../../features/initiative-collective-decision-lifecycle/components/CollectiveDecisionSystemMessages";
import {
  collectiveDecisionOutcomeMessageKey,
  collectiveDecisionTransparencyMessageKey,
  type CollectiveDecisionSystemOutcomeCode,
} from "../../../../features/initiative-collective-decision-lifecycle/collective-decision-system-messages";

import "../public-collective-decision-page.css";

interface PublicCollectiveDecisionPageProps {
  params: Promise<{
    decisionId: string;
  }>;
}

export default async function PublicCollectiveDecisionPage({
  params,
}: PublicCollectiveDecisionPageProps) {
  const { decisionId } = await params;
  const t = await getTranslations("initiativeExperience");
  const locale = await getLocale();
  const present = (value: string | null | undefined) =>
    formatPublicRecordDate(locale, value) ?? "—";
  const initiativeDecision = await getPublicInitiativeCollectiveDecision(decisionId);

  if (initiativeDecision) {
    let implementationCommitments: Awaited<
      ReturnType<typeof listPublicInitiativeImplementationCommitmentsForDecision>
    > = [];
    const civicActionPackage =
      initiativeDecision.status === "closed"
        ? await getPublicCivicActionPackageForDecision(decisionId)
        : null;
    const officialResponses = civicActionPackage
      ? await listPublicOfficialResponsesForCap(civicActionPackage.capId)
      : [];

    try {
      implementationCommitments =
        await listPublicInitiativeImplementationCommitmentsForDecision(decisionId);
    } catch {
      implementationCommitments = [];
    }

    const outcomeCode: CollectiveDecisionSystemOutcomeCode =
      initiativeDecision.outcome?.outcome ?? "unavailable";
    const outcomeFinal =
      initiativeDecision.status === "closed" || initiativeDecision.status === "cancelled";
    const outcomeCounts = collectiveDecisionOutcomeValues(outcomeCode, {
      support: initiativeDecision.outcome?.support ?? initiativeDecision.statistics.supportCount,
      doNotSupport:
        initiativeDecision.outcome?.doNotSupport ?? initiativeDecision.statistics.doNotSupportCount,
      abstain: initiativeDecision.outcome?.abstain ?? initiativeDecision.statistics.abstainCount,
    });

    return (
      <main className="public-collective-decision-page">
        <header className="public-collective-decision-page__header">
          <h1 className="public-collective-decision-page__title" dir="auto">
            {initiativeDecision.question}
          </h1>
          <p className="public-collective-decision-page__subtitle">
            {t("publicChrome.collectiveDecisionSubtitle")}
          </p>
        </header>

        <ProfileSection title={t("publicChrome.decisionSection")}>
          <CivicPublicTranslatedSection
            sourceKind="collective_decision"
            sourceRecordId={initiativeDecision.decisionId}
            fallbackFields={{
              question: initiativeDecision.question,
            }}
            fieldOrder={["question"]}
          />
          <CollectiveDecisionSystemMessages
            outcomeLabel={t("author.collectiveDecision.public.outcomeSummaryLabel")}
            outcomeText={
              outcomeCounts
                ? t(collectiveDecisionOutcomeMessageKey(outcomeCode, outcomeFinal), outcomeCounts)
                : t(collectiveDecisionOutcomeMessageKey(outcomeCode, outcomeFinal))
            }
            transparencyLabel={t("author.collectiveDecision.public.transparencyNoteLabel")}
            transparencyText={t(collectiveDecisionTransparencyMessageKey(outcomeCode))}
            showTransparency
          />
          <CollectiveDecisionStructuredSections
            structured={initiativeDecision.structuredContent}
            labels={{
              title: t("author.collectiveDecision.fields.title"),
              decisionSummary: t("author.collectiveDecision.fields.summary"),
              approvedActions: t("author.collectiveDecision.sections.approvedActions"),
              rejectedAlternatives: t("author.collectiveDecision.sections.rejectedAlternatives"),
              roles: t("author.collectiveDecision.sections.roles"),
              priorities: t("author.collectiveDecision.sections.priorities"),
              timeline: t("author.collectiveDecision.sections.timeline"),
              rationale: t("author.collectiveDecision.sections.rationale"),
              risks: t("author.collectiveDecision.sections.risks"),
              criteria: t("author.collectiveDecision.sections.criteria"),
              requiredResources: t("author.collectiveDecision.sections.requiredResources"),
              supportingReferences: t("author.collectiveDecision.sections.supportingReferences"),
              votingOutcomeSummary: t("author.collectiveDecision.public.votingOutcomeSummaryLabel"),
            }}
          />
          <ProfileField
            label={t("author.proposal.statusLabel")}
            value={publicRecordCodeLabel(t, initiativeDecision.status)}
          />
          <ProfileField
            label={t("manage.fields.participationScope")}
            value={publicRecordCodeLabel(t, initiativeDecision.participationScope)}
          />
          <ProfileField label={t("publicChrome.steward")} value={initiativeDecision.stewardDisplayName} />
          {initiativeDecision.openedAt ? (
            <ProfileField
              label={t("author.collectiveDecision.statuses.opened")}
              value={present(initiativeDecision.openedAt)}
            />
          ) : null}
          <ProfileField label={t("publicChrome.closes")} value={present(initiativeDecision.closesAt)} />
          {initiativeDecision.closedAt ? (
            <ProfileField
              label={t("author.collectiveDecision.statuses.closed")}
              value={present(initiativeDecision.closedAt)}
            />
          ) : null}
          {initiativeDecision.cancelledAt ? (
            <ProfileField
              label={t("author.collectiveDecision.statuses.cancelled")}
              value={present(initiativeDecision.cancelledAt)}
            />
          ) : null}
        </ProfileSection>

        {initiativeDecision.outcome ? (
          <>
            <ProfileSection title={t("publicChrome.resultCounts")}>
              <ul className="public-collective-decision-page__stats">
                <li>
                  {t("author.collectiveDecision.public.supportCount", {
                    count: initiativeDecision.statistics.supportCount,
                  })}
                </li>
                <li>
                  {t("author.collectiveDecision.public.doNotSupportCount", {
                    count: initiativeDecision.statistics.doNotSupportCount,
                  })}
                </li>
                <li>
                  {t("author.collectiveDecision.public.abstainCount", {
                    count: initiativeDecision.statistics.abstainCount,
                  })}
                </li>
                <li>
                  {t("author.collectiveDecision.public.totalVotesCount", {
                    count: initiativeDecision.statistics.totalVotesCast,
                  })}
                </li>
              </ul>
            </ProfileSection>

            <ProfileSection title={t("publicChrome.verifiedUnverified")}>
              <ProfileField
                label={t("publicChrome.verifiedVotes")}
                value={String(initiativeDecision.statistics.verifiedVotesCast)}
              />
              <ProfileField
                label={t("publicChrome.unverifiedVotes")}
                value={String(initiativeDecision.statistics.unverifiedVotesCast)}
              />
              <ul className="public-collective-decision-page__stats">
                <li>
                  {t("publicChrome.verifiedCohort", {
                    support: initiativeDecision.outcome.verifiedStatistics.support,
                    doNotSupport: initiativeDecision.outcome.verifiedStatistics.doNotSupport,
                    abstain: initiativeDecision.outcome.verifiedStatistics.abstain,
                  })}
                </li>
                <li>
                  {t("publicChrome.unverifiedCohort", {
                    support: initiativeDecision.outcome.unverifiedStatistics.support,
                    doNotSupport: initiativeDecision.outcome.unverifiedStatistics.doNotSupport,
                    abstain: initiativeDecision.outcome.unverifiedStatistics.abstain,
                  })}
                </li>
              </ul>
            </ProfileSection>

            <ProfileSection title={t("publicChrome.membershipTransparency")}>
              <MembershipPlatformStatisticsSection />
            </ProfileSection>

            <ProfileSection title={t("publicChrome.outcome")}>
              <ProfileField
                label={t("publicChrome.outcome")}
                value={publicRecordCodeLabel(t, initiativeDecision.outcome.outcome)}
              />
              <ProfileField
                label={t("publicChrome.participationConfidence")}
                value={publicRecordCodeLabel(t, initiativeDecision.participationConfidenceLevel)}
              />
            </ProfileSection>
          </>
        ) : (
          <ProfileSection title={t("author.collectiveDecision.public.results")}>
            <p className="public-collective-decision-page__empty">{t("publicChrome.resultsNotYet")}</p>
          </ProfileSection>
        )}

        {implementationCommitments.length > 0 ? (
          <ProfileSection title={t("stages.commitment")}>
            <ul className="public-collective-decision-page__stats">
              {implementationCommitments.map((commitment) => (
                <li key={commitment.commitmentId}>
                  <Link
                    href={`/initiative-implementation-commitments/public/${encodeURIComponent(commitment.commitmentId)}`}
                  >
                    {commitment.title}
                  </Link>
                  <p>
                    {publicRecordCodeLabel(t, commitment.status)}
                    {commitment.organization ? ` · ${commitment.organization}` : ""} ·{" "}
                    {commitment.authorDisplayName}
                  </p>
                  <p>{commitment.summary}</p>
                </li>
              ))}
            </ul>
          </ProfileSection>
        ) : null}

        {civicActionPackage ? (
          <ProfileSection title={t("publicChrome.civicActionPackage")}>
            <p>{t("publicChrome.capGenerated")}</p>
            <Link
              href={`/civic-action-packages/public/${encodeURIComponent(civicActionPackage.capId)}`}
            >
              {t("publicChrome.openCap")}
            </Link>
          </ProfileSection>
        ) : null}

        {officialResponses.length > 0 ? (
          <ProfileSection title={t("stages.official_response")}>
            <OfficialResponsesPublicSection responses={officialResponses} />
          </ProfileSection>
        ) : null}

        <nav className="public-collective-decision-page__related" aria-label={t("publicChrome.platformIntegration")}>
          <Link href={`/initiatives/public/${encodeURIComponent(initiativeDecision.initiativeId)}`}>
            {t("publicChrome.viewInitiative")}
          </Link>
        </nav>

        <p className="public-collective-decision-page__back">
          <Link href="/">{t("common.backToHome")}</Link>
        </p>

        <CivicIntegrationPanel entityType="collective-decision" entityId={decisionId} />
      </main>
    );
  }

  let decision = null;

  try {
    decision = await getPublicCollectiveDecision(decisionId);
  } catch {
    decision = null;
  }

  if (!decision) {
    return (
      <main className="public-collective-decision-page">
        <h1>{t("publicChrome.unavailableCollectiveDecision")}</h1>
        <p>{t("publicChrome.unavailableCollectiveDecisionBody")}</p>
        <p className="public-collective-decision-page__back">
          <Link href="/">{t("common.backToHome")}</Link>
        </p>
      </main>
    );
  }

  let linkedAnalysisId: string | null = null;
  let linkedPetitionId: string | null = null;

  if (decision.decisionSubject.subjectType === "Initiative") {
    try {
      const analysis = await getCollaborativeAnalysisByInitiativeId(
        decision.decisionSubject.subjectId,
      );
      linkedAnalysisId = analysis?.analysisId ?? null;
    } catch {
      linkedAnalysisId = null;
    }
  }

  try {
    const petition = await getPetitionByCollectiveDecisionId(decisionId);
    linkedPetitionId = petition?.petitionId ?? null;
  } catch {
    linkedPetitionId = null;
  }

  return (
    <main className="public-collective-decision-page">
      <header className="public-collective-decision-page__header">
        <h1 className="public-collective-decision-page__title" dir="auto">
          {decision.decisionSubject.title}
        </h1>
        <p className="public-collective-decision-page__subtitle">
          {t("publicChrome.collectiveDecisionSubtitle")}
        </p>
      </header>

      <ProfileSection title={t("author.collectiveDecision.fields.summary")}>
        <ProfileField label={t("lifecycleRecordFields.summary")} value={decision.decisionSummary} />
        <ProfileField
          label={t("author.proposal.statusLabel")}
          value={publicRecordCodeLabel(t, decision.status)}
        />
        <ProfileField
          label={t("publicChrome.decisionTemplate")}
          value={publicRecordCodeLabel(t, decision.decisionTemplate)}
        />
        <ProfileField label={t("states.completed")} value={present(decision.completedAt)} />
      </ProfileSection>

      <ProfileSection title={t("publicChrome.decisionSubject")}>
        <ProfileField
          label={t("publicChrome.subjectType")}
          value={publicRecordCodeLabel(t, decision.decisionSubject.subjectType)}
        />
        <ProfileField label={t("publicChrome.subjectTitle")} value={decision.decisionSubject.title} />
      </ProfileSection>

      <ProfileSection title={t("publicChrome.finalResult")}>
        {decision.decisionResult ? (
          <>
            <ProfileField
              label={t("publicChrome.winningOption")}
              value={decision.decisionResult.winningOptionLabel ?? t("publicChrome.none")}
            />
            <ProfileField
              label={t("publicChrome.participationRate")}
              value={t("publicChrome.percent", { value: decision.decisionResult.participationRate })}
            />
            <ProfileField
              label={t("publicChrome.quorumStatus")}
              value={
                decision.decisionResult.quorumSatisfied
                  ? t("publicChrome.quorumSatisfied")
                  : t("publicChrome.quorumNotSatisfied")
              }
            />
            <ul className="public-collective-decision-page__stats">
              {decision.decisionResult.optionResults.map((result) => (
                <li key={result.label}>
                  {t("publicChrome.optionResult", {
                    label: result.label,
                    count: result.count,
                    percent: result.percentage,
                  })}
                </li>
              ))}
            </ul>
          </>
        ) : (
          <p className="public-collective-decision-page__empty">
            {t("publicChrome.finalResultUnavailable")}
          </p>
        )}
      </ProfileSection>

      <ProfileSection title={t("publicChrome.participationStatistics")}>
        <ProfileField
          label={t("publicChrome.eligibleParticipants")}
          value={String(decision.participationStatistics.eligibleParticipantCount)}
        />
        <ProfileField
          label={t("publicChrome.submittedDecisions")}
          value={String(decision.participationStatistics.submittedDecisionCount)}
        />
        <ProfileField
          label={t("publicChrome.participationRate")}
          value={t("publicChrome.percent", {
            value: decision.participationStatistics.participationRate,
          })}
        />
        <ProfileField
          label={t("publicChrome.completionRate")}
          value={t("publicChrome.percent", {
            value: decision.participationStatistics.completionRate,
          })}
        />
      </ProfileSection>

      <ProfileSection title={t("publicChrome.outcome")}>
        {decision.outcome ? (
          <>
            <ProfileField
              label={t("publicChrome.outcome")}
              value={publicRecordCodeLabel(t, decision.outcome.outcomeType)}
            />
            <ProfileField
              label={t("publicChrome.nextStage")}
              value={publicRecordCodeLabel(t, decision.outcome.nextLifecycleStage)}
            />
            <ProfileField label={t("publicChrome.explanation")} value={decision.outcome.explanation} />
          </>
        ) : (
          <p className="public-collective-decision-page__empty">{t("publicChrome.outcomeNotYet")}</p>
        )}
      </ProfileSection>

      {decision.decisionSubject.subjectType === "Initiative" ||
      linkedAnalysisId ||
      linkedPetitionId ? (
        <nav
          className="public-collective-decision-page__related"
          aria-label={t("publicChrome.platformIntegration")}
        >
          {decision.decisionSubject.subjectType === "Initiative" ? (
            <Link
              href={`/initiatives/public/${encodeURIComponent(decision.decisionSubject.subjectId)}`}
            >
              {t("publicChrome.viewInitiative")}
            </Link>
          ) : null}
          {linkedAnalysisId ? (
            <Link href={`/collaborative-analysis/public/${encodeURIComponent(linkedAnalysisId)}`}>
              {t("publicChrome.viewAnalysis")}
            </Link>
          ) : null}
          {linkedPetitionId && decision.decisionSubject.subjectType === "Initiative" ? (
            <Link
              href={`/initiatives/public/${encodeURIComponent(decision.decisionSubject.subjectId)}#petition`}
            >
              {t("publicChrome.viewPetition")}
            </Link>
          ) : linkedPetitionId ? (
            <Link href={`/petitions/public/${encodeURIComponent(linkedPetitionId)}`}>
              {t("publicChrome.viewPetition")}
            </Link>
          ) : null}
        </nav>
      ) : null}

      <CivicIntegrationPanel entityType="collective-decision" entityId={decisionId} />

      <p className="public-collective-decision-page__back">
        <Link href="/">{t("common.backToHome")}</Link>
      </p>
    </main>
  );
}
