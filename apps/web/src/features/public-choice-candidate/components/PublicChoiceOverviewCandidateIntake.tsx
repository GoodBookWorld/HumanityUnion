"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

import { useContextualActionReveal } from "../../auth/components/ContextualActionFeedback";
import { useTranslations } from "next-intl";

import type {
  InitiativeDecisionVote,
  PublicChoiceBallotMode,
  PublicChoiceCandidatePublicProjection,
  PublicInitiativeCollectiveDecisionProjection,
} from "@hu/types";
import {
  isPublicChoiceCandidateElectionBallot,
  PUBLIC_CHOICE_MAX_CANDIDATES,
  resolvePublicChoiceElectionVotingStatus,
} from "@hu/types";

import { useClientAuthStatus, type ClientAuthStatus } from "../../auth/use-client-auth-status";
import {
  getMyInitiativeDecisionVote,
  isPublicChoiceBallotModeStaleError,
} from "../../initiative-collective-decision/api";
import { resolveBallotErrorMessage } from "../../initiative-collective-decision/ballot-error-message";
import { resolveMediaUrl } from "../../media-upload/media-url";
import { resolvePublicChoiceElectionVotingStatusDisplayLabel } from "../../public-initiative-experience/initiative-experience-i18n";
import {
  selectedPublicChoiceCandidateIds,
  submitCandidateBallotAction,
  type CandidateBallotAction,
} from "../public-choice-candidate-ballot";
import { loadPublicChoiceElectionResultSurface } from "../public-choice-election-result-surface";
import {
  notifyPublicChoiceElectionRefresh,
  usePublicChoiceElectionRefresh,
} from "../public-choice-election-refresh";
import { PublicChoiceBallotStaleNotice } from "./PublicChoiceBallotStaleNotice";
import { PublicChoiceCandidateSubmitPanel } from "./PublicChoiceCandidateSubmitPanel";

import "../../public-initiative-experience/public-initiative-experience.css";

interface PublicChoiceOverviewCandidateIntakeProps {
  initiativeId: string;
  /** When true, open the add-candidate form immediately (hash / CTA). */
  openSubmitInitially?: boolean;
  onOpenSubmitConsumed?: () => void;
}

type PrivateBallotRead = {
  decisionId: string;
  ballotModeRevision: number;
  authStatus: ClientAuthStatus;
} & ({ status: "ready"; vote: InitiativeDecisionVote | null } | { status: "error" });

function resolveIntakeUnavailableSuffix(
  electionStatus: string,
  t: (key: string) => string,
): string {
  switch (electionStatus) {
    case "NOT_STARTED":
      return t("publicChoice.candidateIntake.votingOpensWhenPublished");
    case "CLOSED":
      return t("publicChoice.candidateIntake.unavailableClosed");
    case "EXPIRED":
      return t("publicChoice.candidateIntake.unavailableExpired");
    default:
      return t("publicChoice.candidateIntake.unavailableNotOpen");
  }
}

/**
 * Pack 04 / Fix 05 — PUBLIC_CHOICE candidate-election Overview surface.
 * Candidate roster + private single or multiple ballot (Decision Vote authority).
 * Add candidate: authenticated Participants open the form; Visitors get Register CTA.
 * Stay on Overview after submit.
 */
export function PublicChoiceOverviewCandidateIntake({
  initiativeId,
  openSubmitInitially = false,
  onOpenSubmitConsumed,
}: PublicChoiceOverviewCandidateIntakeProps) {
  const t = useTranslations("initiativeExperience");
  const tError = useTranslations();
  const authStatus = useClientAuthStatus();
  const authenticated = authStatus === "authenticated";
  const [candidates, setCandidates] = useState<PublicChoiceCandidatePublicProjection[]>([]);
  const [decisionId, setDecisionId] = useState<string | null>(null);
  const [projection, setProjection] = useState<PublicInitiativeCollectiveDecisionProjection | null>(
    null,
  );
  const [ballotMode, setBallotMode] = useState<PublicChoiceBallotMode>("SELECT_ONE_CANDIDATE");
  const [privateBallot, setPrivateBallot] = useState<PrivateBallotRead | null>(null);
  const [ballotReadAttempt, setBallotReadAttempt] = useState(0);
  const [loadState, setLoadState] = useState<"loading" | "ready" | "hidden" | "error">("loading");
  const [showSubmit, setShowSubmit] = useState(false);
  const [editingCandidate, setEditingCandidate] =
    useState<PublicChoiceCandidatePublicProjection | null>(null);
  const [metadataExpiredAt, setMetadataExpiredAt] = useState<string | null>(null);
  const [electionBlocked, setElectionBlocked] = useState(false);
  const [pendingAction, setPendingAction] = useState<CandidateBallotAction | null>(null);
  const actionInFlight = useRef(false);
  const [votingClockTick, refreshVotingClock] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [staleBallot, setStaleBallot] = useState<{
    decisionId: string;
    revision: number;
  } | null>(null);
  const [feedbackAction, setFeedbackAction] = useState<CandidateBallotAction | null>(null);
  const loadGenerationRef = useRef(0);
  const hasCompletedLoadRef = useRef(false);

  const reload = useCallback(async () => {
    const generation = ++loadGenerationRef.current;
    if (!hasCompletedLoadRef.current) {
      setLoadState("loading");
    }
    try {
      const surface = await loadPublicChoiceElectionResultSurface(initiativeId);
      if (generation !== loadGenerationRef.current) {
        return;
      }

      if (!isPublicChoiceCandidateElectionBallot(surface.ballotMode)) {
        hasCompletedLoadRef.current = true;
        setLoadState("hidden");
        return;
      }

      // Soft-fail initiative GET: still show roster when candidates load.
      if (surface.initiativeLoadFailed && surface.candidates.length === 0 && !surface.decision) {
        hasCompletedLoadRef.current = true;
        setLoadState("error");
        return;
      }

      setBallotMode(surface.ballotMode);
      setMetadataExpiredAt(surface.initiative?.metadata.publicChoiceResultsExpiredAt ?? null);
      setElectionBlocked(Boolean(surface.initiative?.isAdministrativelyBlocked));
      setCandidates(surface.candidates);
      setDecisionId(surface.decision?.decisionId ?? null);
      setProjection(surface.decision);
      hasCompletedLoadRef.current = true;
      setLoadState("ready");
    } catch {
      if (generation !== loadGenerationRef.current) {
        return;
      }
      hasCompletedLoadRef.current = true;
      setLoadState("error");
    }
  }, [initiativeId]);

  useEffect(() => {
    void reload();
    return () => {
      ++loadGenerationRef.current;
    };
  }, [reload]);

  usePublicChoiceElectionRefresh(initiativeId, reload);

  useEffect(() => {
    if (openSubmitInitially) {
      setShowSubmit(true);
      onOpenSubmitConsumed?.();
    }
  }, [openSubmitInitially, onOpenSubmitConsumed]);

  /**
   * Fix 05 — Align Select/Recall with Pack 04 election status (OPEN).
   * Do not gate controls on the older openedAt-required window helper; that
   * hid Select/Recall while the status label still displayed "Open".
   */
  const votingWindow = {
    decisionStatus: projection?.status,
    openedAt: projection?.openedAt,
    closesAt: projection?.closesAt,
    closedAt: projection?.closedAt,
    resultsExpiredAt: projection?.resultsRetention?.resultsExpiredAt || metadataExpiredAt,
    resultsRetentionStatus: projection?.resultsRetention?.status,
  };
  const electionStatus = resolvePublicChoiceElectionVotingStatus(votingWindow);
  const resultsExpired = electionStatus === "EXPIRED";
  const votingOpen = electionStatus === "OPEN" && !electionBlocked;
  const ballotModeRevision = projection?.ballotModeRevision;
  const rejectedRevision = staleBallot !== null &&
    staleBallot.decisionId === decisionId && staleBallot.revision === ballotModeRevision;
  const closesAt = votingWindow.closesAt;
  useEffect(() => {
    const remaining = Date.parse(closesAt ?? "") - Date.now();
    if (!votingOpen || !Number.isFinite(remaining)) {
      return;
    }
    // At the deadline the shared status resolver treats the exact millisecond as open.
    const timer = window.setTimeout(
      () => refreshVotingClock((clock) => clock + 1),
      Math.min(Math.max(remaining + 1, 0), 2_147_483_647),
    );
    return () => window.clearTimeout(timer);
  }, [closesAt, votingClockTick, votingOpen]);

  useEffect(() => {
    setPrivateBallot(null);
    setFeedbackAction(null);
    setError(null);
    setStatusMessage(null);
    if (!decisionId || !votingOpen || ballotModeRevision === undefined ||
        rejectedRevision || authStatus === "pending") {
      return;
    }
    let active = true;
    const scope = { decisionId, ballotModeRevision, authStatus };
    void getMyInitiativeDecisionVote(decisionId).then(
      (vote) => {
        if (active) setPrivateBallot({ ...scope, status: "ready", vote });
      },
      () => {
        if (active) setPrivateBallot({ ...scope, status: "error" });
      },
    );
    return () => {
      active = false;
    };
  }, [decisionId, votingOpen, ballotModeRevision, rejectedRevision, authStatus, ballotReadAttempt]);

  const electionStatusLabel = resolvePublicChoiceElectionVotingStatusDisplayLabel(
    electionStatus,
    t,
  );
  const unavailableSuffix = projection
    ? resolveIntakeUnavailableSuffix(electionStatus, t)
    : t("publicChoice.candidateIntake.votingOpensWhenPublished");

  const ballot = votingOpen && !rejectedRevision &&
    privateBallot?.decisionId === decisionId &&
    privateBallot?.ballotModeRevision === ballotModeRevision &&
    privateBallot?.authStatus === authStatus ? privateBallot : null;
  const ballotReady = ballot?.status === "ready";
  const currentVote = ballotReady ? ballot.vote : null;
  const multiple = ballotMode === "SELECT_MULTIPLE_CANDIDATES";
  const selectedCandidateIds = selectedPublicChoiceCandidateIds(currentVote, multiple);
  const selectedAbstain = currentVote?.choice === "abstain";
  const rosterLocked = votingOpen && !multiple && selectedCandidateIds.size > 0;
  const busy = pendingAction !== null;

  function openSubmitForm(): void {
    setEditingCandidate(null);
    setShowSubmit(true);
    if (typeof window !== "undefined") {
      window.history.replaceState(null, "", "#add-candidate");
    }
  }

  function openEditForm(candidate: PublicChoiceCandidatePublicProjection): void {
    setEditingCandidate(candidate);
    setShowSubmit(true);
    if (typeof window !== "undefined") {
      window.history.replaceState(null, "", "#add-candidate");
    }
  }

  function closeSubmitForm(): void {
    setShowSubmit(false);
    setEditingCandidate(null);
  }

  async function handleSubmitted(): Promise<void> {
    closeSubmitForm();
    await reload();
    notifyPublicChoiceElectionRefresh(initiativeId);
  }

  async function changeBallot(action: CandidateBallotAction): Promise<void> {
    if (
      !decisionId || ballotModeRevision === undefined || !ballotReady ||
      actionInFlight.current || !votingOpen ||
      resolvePublicChoiceElectionVotingStatus(votingWindow) !== "OPEN"
    ) {
      return;
    }

    const removing = action.kind === "remove" || action.kind === "recall";
    actionInFlight.current = true;
    setPendingAction(action);
    setFeedbackAction(action);
    setError(null);
    setStatusMessage(null);
    setStaleBallot(null);

    try {
      const vote = await submitCandidateBallotAction(decisionId, action, ballotModeRevision);
      // Adopt the private response, never infer selections from the public tallies
      // or re-read the ballot as part of the public refresh.
      setPrivateBallot((current) => current === ballot ? { ...ballot, vote } : current);
      setStatusMessage(action.kind === "abstain"
        ? t("publicChoice.candidateBallot.abstentionRecorded")
        : removing
          ? t("publicChoice.candidateIntake.selectionRecalled")
          : t("publicChoice.candidateIntake.selectionRecorded"));
      notifyPublicChoiceElectionRefresh(initiativeId);
    } catch (submissionError) {
      if (isPublicChoiceBallotModeStaleError(submissionError)) {
        // A newly rendered ballot needs a new, explicit vote or withdrawal.
        // Do not replay an action made under the old voting rules.
        setStaleBallot({ decisionId, revision: ballotModeRevision });
        setPrivateBallot(null);
        void reload();
        return;
      }

      setError(
        resolveBallotErrorMessage(
          submissionError,
          tError,
          removing
            ? "initiativeExperience.publicChoice.candidateIntake.couldNotRecall"
            : "initiativeExperience.publicChoice.candidateIntake.couldNotRecord",
        ),
      );
      // The write may have committed even if the response was lost. Re-read the
      // private ballot before allowing another action, and refresh the window.
      setPrivateBallot(null);
      setBallotReadAttempt((attempt) => attempt + 1);
      void reload();
    } finally {
      actionInFlight.current = false;
      setPendingAction(null);
    }
  }

  const staleNotice = staleBallot ? (
    <VoteActionNotice noticeKey={`${staleBallot.decisionId}:${staleBallot.revision}`}>
      <PublicChoiceBallotStaleNotice className="pie-overview-candidates__error" />
    </VoteActionNotice>
  ) : null;

  if (loadState === "hidden") {
    return staleNotice;
  }

  if (loadState === "loading") {
    return (
      <p className="pie-overview-candidates__status">
        {t("publicChoice.candidateIntake.loading")}
      </p>
    );
  }

  if (loadState === "error") {
    return (
      <>
        {staleNotice}
        <p className="pie-overview-candidates__status" role="alert">
          {t("publicChoice.candidateIntake.loadFailed")}
        </p>
      </>
    );
  }

  const electionHref = `/initiatives/public/${encodeURIComponent(initiativeId)}/election`;
  const feedbackCandidateId = feedbackAction && "candidateId" in feedbackAction
    ? feedbackAction.candidateId : undefined;
  const notice = error || statusMessage ? (
    <VoteActionNotice noticeKey={`${error ?? ""}:${statusMessage ?? ""}`}>
      {statusMessage ? (
        <p role="status" className="pie-overview-candidates__status">{statusMessage}</p>
      ) : null}
      {error ? <p role="alert" className="pie-overview-candidates__error">{error}</p> : null}
    </VoteActionNotice>
  ) : null;

  return (
    <section
      className="pie-overview-candidates"
      aria-labelledby="pie-overview-candidates-title"
    >
      <h2 id="pie-overview-candidates-title">{t("publicChoice.candidateIntake.title")}</h2>
      <p className="pie-overview-candidates__lead">
        {multiple
          ? t("publicChoice.candidateBallot.multipleInstructions")
          : t("publicChoice.candidateIntake.lead")}
        {authStatus === "unauthenticated"
          ? t("publicChoice.candidateIntake.visitorsMayVote")
          : null}
      </p>
      {electionBlocked ? (
        <p className="pie-overview-candidates__status" role="status">
          {t("publicChoice.candidateIntake.electionBlocked")}
        </p>
      ) : null}
      <p className="pie-overview-candidates__status" role="status">
        {t("publicChoice.candidateIntake.electionStatus", { status: electionStatusLabel })}
        {!votingOpen && projection ? ` — ${unavailableSuffix}` : null}
        {!projection ? ` — ${t("publicChoice.candidateIntake.votingNotStartedYet")}` : null}
      </p>

      {staleNotice}
      {votingOpen && !ballot && ballotModeRevision !== undefined && !rejectedRevision ? (
        <p className="pie-overview-candidates__status" role="status">
          {t("collaboration.vote.loading")}
        </p>
      ) : null}
      {votingOpen && (ballot?.status === "error" || ballotModeRevision === undefined || rejectedRevision) ? (
        <div>
          <p className="pie-overview-candidates__error" role="alert">
            {t("publicChoice.candidateBallot.ballotLoadFailed")}
          </p>
          <button type="button" className="hu-button hu-button--secondary"
            onClick={() => {
              if (ballotModeRevision === undefined || rejectedRevision) void reload();
              else setBallotReadAttempt((attempt) => attempt + 1);
            }}>
            {t("publicChoice.candidateBallot.retryBallot")}
          </button>
        </div>
      ) : null}

      <ul className="pie-overview-candidates__list">
        {candidates.map((candidate) => {
          const selected = selectedCandidateIds.has(candidate.candidateId);
          const dimmed = rosterLocked && !selected;
          const canToggle = ballotReady && !dimmed && (selected || !candidate.isBlocked);
          const pending = pendingAction && "candidateId" in pendingAction &&
            pendingAction.candidateId === candidate.candidateId;
          const photo = resolveMediaUrl(candidate.photoUrl);
          const nameBlock = (
            <>
              {photo ? (
                <img
                  className="pie-overview-candidates__photo"
                  src={photo}
                  alt=""
                  width={48}
                  height={48}
                />
              ) : (
                <span className="pie-overview-candidates__photo pie-overview-candidates__photo--empty" />
              )}
              <span className="pie-overview-candidates__name">{candidate.name}</span>
            </>
          );

          return (
            <li
              key={candidate.candidateId}
              className={`pc-overview-vote-row${
                selected ? " pc-overview-vote-row--selected" : ""
              }${dimmed ? " pc-overview-vote-row--dimmed" : ""}${
                candidate.isBlocked ? " pc-overview-vote-row--blocked" : ""
              }`}
            >
              {candidate.campaignPageUrl ? (
                <a
                  className="pie-overview-candidates__identity"
                  href={candidate.campaignPageUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {nameBlock}
                </a>
              ) : (
                <div className="pie-overview-candidates__identity">{nameBlock}</div>
              )}
              <div className="pc-overview-vote-row__actions">
                {candidate.isBlocked ? (
                  <span className="pc-overview-vote-row__blocked" role="status">
                    {t("publicChoice.candidateIntake.blocked")}
                  </span>
                ) : null}
                {candidate.viewerCanManage && !resultsExpired ? (
                  <button
                    type="button"
                    className="hu-button hu-button--secondary pc-overview-vote-row__edit"
                    disabled={busy}
                    onClick={() => openEditForm(candidate)}
                  >
                    {t("publicChoice.candidateIntake.edit")}
                  </button>
                ) : null}
                {votingOpen && selected ? (
                  <span className="pc-overview-vote-row__badge" role="status">
                    {t("publicChoice.candidateIntake.selected")}
                  </span>
                ) : null}
                {votingOpen ? (
                  <button
                    type="button"
                    className={selected
                      ? "hu-button pc-overview-vote-row__recall"
                      : "hu-button hu-button--primary"}
                    disabled={!canToggle}
                    aria-disabled={!canToggle || busy}
                    aria-busy={Boolean(pending)}
                    aria-pressed={selected}
                    aria-label={multiple
                      ? t("publicChoice.candidateBallot.supportCandidate", { name: candidate.name })
                      : undefined}
                    onClick={() => void changeBallot({
                      kind: selected ? (multiple ? "remove" : "recall") : "select",
                      candidateId: candidate.candidateId,
                    })}
                  >
                    {pending
                      ? selected
                        ? t("publicChoice.candidateIntake.recalling")
                        : t("publicChoice.candidateIntake.saving")
                      : multiple
                        ? t("publicChoice.candidateBallot.support")
                        : selected
                          ? t("publicChoice.candidateIntake.recall")
                          : t("publicChoice.candidateIntake.select")}
                  </button>
                ) : null}
              </div>
              {feedbackCandidateId === candidate.candidateId ? notice : null}
            </li>
          );
        })}

        {votingOpen ? (
          <li className={`pc-overview-vote-row${selectedAbstain ? " pc-overview-vote-row--selected" : ""}`}>
            <p className="pie-overview-candidates__status" id="pie-candidate-abstain-help">
              {t(multiple ? "publicChoice.candidateBallot.multipleAbstainHelp"
                : "publicChoice.candidateBallot.singleAbstainHelp")}
            </p>
            <div className="pc-overview-vote-row__actions">
              {selectedAbstain ? (
                <span className="pc-overview-vote-row__badge" role="status">
                  {t("publicChoice.candidateIntake.selected")}
                </span>
              ) : null}
              <button
                type="button"
                className="hu-button hu-button--secondary"
                disabled={!ballotReady}
                aria-disabled={!ballotReady || busy || selectedAbstain}
                aria-busy={pendingAction?.kind === "abstain"}
                aria-pressed={selectedAbstain}
                aria-label={t("publicChoice.candidateBallot.abstain")}
                aria-describedby="pie-candidate-abstain-help"
                onClick={() => {
                  if (!selectedAbstain) void changeBallot({ kind: "abstain" });
                }}
              >
                {pendingAction?.kind === "abstain"
                  ? t("publicChoice.candidateIntake.saving")
                  : t("publicChoice.candidateBallot.abstain")}
              </button>
              {selectedAbstain ? (
                <button
                  type="button"
                  className="hu-button pc-overview-vote-row__recall"
                  aria-disabled={busy}
                  aria-busy={pendingAction?.kind === "recall"}
                  onClick={() => void changeBallot({ kind: "recall" })}
                >
                  {pendingAction?.kind === "recall"
                    ? t("publicChoice.candidateIntake.recalling")
                    : t("publicChoice.candidateIntake.recall")}
                </button>
              ) : null}
            </div>
            {feedbackCandidateId === undefined ? notice : null}
          </li>
        ) : null}

        {!resultsExpired &&
        !electionBlocked &&
        authenticated &&
        candidates.length < PUBLIC_CHOICE_MAX_CANDIDATES ? (
          <li className="pie-overview-candidates__add-row">
            <button
              type="button"
              className="pie-overview-candidates__add hu-button hu-button--secondary"
              onClick={openSubmitForm}
            >
              {t("publicChoice.candidateIntake.addCandidateCta")}
            </button>
          </li>
        ) : null}

        {!resultsExpired &&
        !electionBlocked &&
        authenticated &&
        candidates.length >= PUBLIC_CHOICE_MAX_CANDIDATES ? (
          <li className="pie-overview-candidates__add-row">
            <p className="pie-overview-candidates__status" role="status">
              {t("publicChoice.candidateIntake.atMaxCandidates", {
                max: PUBLIC_CHOICE_MAX_CANDIDATES,
              })}
            </p>
          </li>
        ) : null}

        {!resultsExpired && !electionBlocked && authStatus === "unauthenticated" ? (
          <li className="pie-overview-candidates__add-row">
            <a
              className="pie-overview-candidates__add hu-button hu-button--secondary"
              href={`/register?returnTo=${encodeURIComponent(
                `/initiatives/public/${encodeURIComponent(initiativeId)}#add-candidate`,
              )}`}
            >
              {t("publicChoice.candidateIntake.addCandidateCta")}
            </a>
          </li>
        ) : null}
      </ul>

      {!votingOpen ? (
        <p className="pie-overview-candidates__status">
          <a className="hu-button hu-button--secondary" href={electionHref}>
            {t("publicChoice.candidateIntake.viewElection")}
          </a>
        </p>
      ) : null}

      {(!votingOpen && feedbackCandidateId === undefined) ||
      (feedbackCandidateId && !candidates.some(({ candidateId }) => candidateId === feedbackCandidateId))
        ? notice : null}

      {showSubmit && authenticated && !electionBlocked && !resultsExpired ? (
        <PublicChoiceCandidateSubmitPanel
          initiativeId={initiativeId}
          candidateCount={candidates.length}
          editingCandidate={editingCandidate}
          onSubmitted={() => void handleSubmitted()}
          onDeleted={() => void handleSubmitted()}
          onCancel={closeSubmitForm}
        />
      ) : null}
    </section>
  );
}

function VoteActionNotice({
  noticeKey,
  children,
}: {
  noticeKey: string;
  children: ReactNode;
}) {
  const ref = useContextualActionReveal(noticeKey);
  return (
    <div ref={ref} className="contextual-action-feedback">
      {children}
    </div>
  );
}
