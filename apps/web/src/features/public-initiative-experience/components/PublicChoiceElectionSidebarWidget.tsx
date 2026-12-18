"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslations } from "next-intl";

import type {
  InitiativeLifecycleProfile,
  PublicChoiceBallotMode,
  PublicChoiceCandidatePublicProjection,
  PublicInitiativeCollectiveDecisionProjection,
  PublicInitiativeProjection,
} from "@hu/types";
import { INITIATIVE_PLP_ENTITY_TYPE } from "@hu/types";
import {
  isPublicChoiceCandidateElectionBallot,
  resolveInitiativeLifecycleProfile,
  resolvePublicChoiceElectionVotingStatus,
} from "@hu/types";

import { resolveMediaUrl } from "../../media-upload/media-url";
import {
  loadPublicChoiceElectionResultSurface,
  type CandidateElectionAggregates,
} from "../../public-choice-candidate/public-choice-election-result-surface";
import { usePublicChoiceElectionRefresh } from "../../public-choice-candidate/public-choice-election-refresh";
import {
  MediaSemanticNode,
} from "../../language/media-plp/media-semantic-contract";

interface PublicChoiceElectionSidebarWidgetProps {
  initiativeId: string;
  lifecycleProfile?: InitiativeLifecycleProfile | string | null;
}

function sortRankedCandidates(
  candidates: PublicChoiceCandidatePublicProjection[],
  aggregates: CandidateElectionAggregates | undefined,
): Array<PublicChoiceCandidatePublicProjection & { votes: number }> {
  const tallies = new Map(aggregates?.candidates.map((item) => [item.candidateId, item.count]));

  return [...candidates]
    .map((candidate) => ({
      ...candidate,
      votes: tallies.get(candidate.candidateId) ?? 0,
    }))
    .sort((a, b) => {
      if (b.votes !== a.votes) {
        return b.votes - a.votes;
      }
      return a.candidateId.localeCompare(b.candidateId);
    });
}

/**
 * Pack 02A / Fix 07C — sidebar Candidates widget.
 * Consumes the same canonical live aggregate as CD / Election while OPEN.
 */
export function PublicChoiceElectionSidebarWidget({
  initiativeId,
  lifecycleProfile,
}: PublicChoiceElectionSidebarWidgetProps) {
  const t = useTranslations("initiativeExperience");
  const isPublicChoice =
    resolveInitiativeLifecycleProfile(lifecycleProfile) === "PUBLIC_CHOICE";

  const [initiative, setInitiative] = useState<PublicInitiativeProjection | null>(null);
  const [candidates, setCandidates] = useState<PublicChoiceCandidatePublicProjection[]>([]);
  const [decision, setDecision] = useState<PublicInitiativeCollectiveDecisionProjection | null>(
    null,
  );
  const [ballotMode, setBallotMode] = useState<PublicChoiceBallotMode>("SELECT_ONE_CANDIDATE");
  const [candidateAggregates, setCandidateAggregates] = useState<
    CandidateElectionAggregates | undefined
  >(undefined);
  const loadGenerationRef = useRef(0);
  const hasSurfaceRef = useRef(false);

  const reload = useCallback(async () => {
    if (!isPublicChoice) {
      return;
    }

    const generation = ++loadGenerationRef.current;
    try {
      const surface = await loadPublicChoiceElectionResultSurface(initiativeId);
      if (generation !== loadGenerationRef.current) {
        return;
      }
      setInitiative(surface.initiative);
      setCandidates(surface.candidates);
      setDecision(surface.decision);
      setBallotMode(surface.ballotMode);
      setCandidateAggregates(surface.candidateAggregates);
      hasSurfaceRef.current = true;
    } catch {
      if (generation !== loadGenerationRef.current) {
        return;
      }
      // Soft path: keep last good tallies if a transient roster/initiative fetch fails.
      if (!hasSurfaceRef.current) {
        setInitiative(null);
        setCandidates([]);
        setDecision(null);
        setCandidateAggregates(undefined);
      }
    }
  }, [initiativeId, isPublicChoice]);

  useEffect(() => {
    void reload();
  }, [reload]);

  usePublicChoiceElectionRefresh(initiativeId, reload);

  const candidateElection = isPublicChoiceCandidateElectionBallot(ballotMode);

  const electionName =
    initiative?.metadata.communityAssociation?.trim() ||
    initiative?.title ||
    t("sidebar.election.election");
  const electionHref = `/initiatives/public/${encodeURIComponent(initiativeId)}/election`;
  const votingStatus = resolvePublicChoiceElectionVotingStatus({
    decisionStatus: decision?.status,
    openedAt: decision?.openedAt,
    closesAt: decision?.closesAt,
    closedAt: decision?.closedAt,
    resultsExpiredAt: decision?.resultsRetention?.resultsExpiredAt ||
      initiative?.metadata.publicChoiceResultsExpiredAt,
    resultsRetentionStatus: decision?.resultsRetention?.status,
  });
  const votingOpen = votingStatus === "OPEN";
  const ranked = useMemo(
    () => sortRankedCandidates(candidates, candidateAggregates),
    [candidates, candidateAggregates],
  );

  // Fix 07C — still render when initiative GET soft-fails if candidates/results loaded.
  if (!isPublicChoice || (!initiative && candidates.length === 0 && !decision)) {
    return null;
  }

  const aggregates = decision?.ballotAggregates;

  return (
    <section className="pie-election" aria-labelledby="pie-election-title">
      <h2 id="pie-election-title" className="pie-election__title">
        {candidateElection
          ? t("sidebar.election.candidates")
          : t("sidebar.election.election")}
      </h2>
      <MediaSemanticNode
        as="p"
        className="pie-election__name"
        owner="PLP_ENTITY"
        result="CANONICAL_FALLBACK"
        entityType={INITIATIVE_PLP_ENTITY_TYPE.INITIATIVE}
        entityId={initiativeId}
        semanticPath="electionName"
        fallbackReason="NO_PUBLISHED_SNAPSHOT"
      >
        {electionName}
      </MediaSemanticNode>
      <p className="pie-election__link">
        <Link className="hu-button hu-button--primary pie-election__cta" href={electionHref}>
          {t("sidebar.election.viewElection")}
        </Link>
      </p>

      {candidateElection && votingStatus === "EXPIRED" ? (
        <p className="pie-election__status" role="status">
          {t("publicChoice.election.resultsExpiredTitle")}
        </p>
      ) : candidateElection ? (
        <>
          {votingOpen ? (
            <p className="pie-election__status" role="status">
              {t("sidebar.election.currentResults")}
            </p>
          ) : decision?.status === "closed" ? (
            <p className="pie-election__status" role="status">
              {t("sidebar.election.finalResults")}
            </p>
          ) : null}
          {candidateAggregates?.ballotMode === "SELECT_MULTIPLE_CANDIDATES" ? (
            <p className="pie-election__status">
              {t("publicChoice.candidateBallot.totalSelections", {
                count: candidateAggregates.totalCandidateSelections,
              })}
            </p>
          ) : null}
          {ranked.length === 0 ? (
            <p className="pie-election__empty">{t("sidebar.election.noCandidates")}</p>
          ) : (
            <ol className="pie-election__ranking">
              {ranked.map((candidate) => {
                const photo = resolveMediaUrl(candidate.photoUrl);
                return (
                  <li key={candidate.candidateId}>
                    {photo ? (
                      <img src={photo} alt="" width={32} height={32} />
                    ) : null}
                    <span>
                      {candidate.name}
                      {candidate.isBlocked ? t("sidebar.election.blockedSuffix") : ""}
                    </span>
                    <strong>{candidate.votes}</strong>
                  </li>
                );
              })}
            </ol>
          )}
          {candidateAggregates?.ballotMode === "SELECT_MULTIPLE_CANDIDATES" ? (
            <p className="pie-election__status">
              {t("sidebar.election.abstain")}: {candidateAggregates.abstain}
            </p>
          ) : null}
        </>
      ) : (
        <ul
          className="pie-election__ternary"
          aria-label={t("sidebar.election.resultsAria")}
        >
          <li>
            <span>{t("sidebar.election.support")}</span>
            <strong>
              {aggregates?.ballotMode === "SUPPORT_OPPOSE"
                ? aggregates.total.support
                : (decision?.statistics.supportCount ?? 0)}
            </strong>
          </li>
          <li>
            <span>{t("sidebar.election.doNotSupport")}</span>
            <strong>
              {aggregates?.ballotMode === "SUPPORT_OPPOSE"
                ? aggregates.total.doNotSupport
                : (decision?.statistics.doNotSupportCount ?? 0)}
            </strong>
          </li>
          <li>
            <span>{t("sidebar.election.abstain")}</span>
            <strong>
              {aggregates?.ballotMode === "SUPPORT_OPPOSE"
                ? aggregates.total.abstain
                : (decision?.statistics.abstainCount ?? 0)}
            </strong>
          </li>
        </ul>
      )}
    </section>
  );
}
