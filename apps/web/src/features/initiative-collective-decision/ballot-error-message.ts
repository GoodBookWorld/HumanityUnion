import { isApiUnavailableError } from "../../lib/api-client";
import { resolveParticipantErrorMessage } from "../../lib/participant-error-message";

const BALLOT_ERROR_KEYS = {
  AUTHENTICATION_REQUIRED: "initiativeExperience.petitionSignature.errors.signInAgain",
  ACCOUNT_ACCESS_SUSPENDED: "initiativeExperience.collaboration.vote.errors.notEligible",
  ACCOUNT_DELETION_PENDING: "initiativeExperience.collaboration.vote.errors.notEligible",
  ACCOUNT_DELETION_FINALIZED: "initiativeExperience.collaboration.vote.errors.notEligible",
  EMAIL_VERIFICATION_REQUIRED: "auth.confirmYourEmail",
  VOTE_SIGN_IN_REQUIRED: "initiativeExperience.collaboration.vote.signInToVote",
  not_registered: "initiativeExperience.collaboration.vote.signInToVote",
  inactive_participant: "initiativeExperience.collaboration.vote.errors.notEligible",
  VOTE_INACTIVE_PARTICIPANT: "initiativeExperience.collaboration.vote.errors.notEligible",
  VOTE_NOT_ELIGIBLE: "initiativeExperience.collaboration.vote.errors.notEligible",
  missing_participation_area: "initiativeExperience.collaboration.vote.errors.areaRequired",
  country_mismatch: "initiativeExperience.collaboration.vote.errors.areaMismatch",
  region_mismatch: "initiativeExperience.collaboration.vote.errors.areaMismatch",
  community_mismatch: "initiativeExperience.collaboration.vote.errors.areaMismatch",
  pending_area_change_not_effective: "initiativeExperience.collaboration.vote.errors.areaChangePending",
  VOTE_NOT_OPEN: "initiativeExperience.collaboration.vote.unavailableReasons.not_opened",
  decision_not_open: "initiativeExperience.collaboration.vote.unavailableReasons.not_opened",
  VOTE_WINDOW_NOT_OPEN: "initiativeExperience.collaboration.vote.unavailableReasons.window_not_open",
  VOTE_WINDOW_CLOSED: "initiativeExperience.collaboration.vote.unavailableReasons.window_closed",
  outside_decision_window: "initiativeExperience.collaboration.vote.unavailable",
  VOTE_DECISION_NOT_FOUND: "initiativeExperience.collaboration.vote.unavailableReasons.not_opened",
  INITIATIVE_NOT_FOUND: "initiativeExperience.collaboration.vote.unavailableReasons.not_opened",
  VOTE_ELECTION_BLOCKED: "initiativeExperience.publicChoice.candidateIntake.electionBlocked",
  VOTE_CHOICE_REQUIRED: "initiativeExperience.collaboration.vote.errors.choiceRequired",
  VOTE_CANDIDATE_REQUIRED: "initiativeExperience.collaboration.vote.errors.candidateRequired",
  VOTE_CANDIDATE_UNAVAILABLE: "initiativeExperience.collaboration.vote.errors.candidateUnavailable",
  VOTE_INVALID_BALLOT: "initiativeExperience.collaboration.vote.errors.refresh",
  INITIATIVE_ANCESTRY_MISSING: "initiativeExperience.collaboration.vote.errors.refresh",
  INITIATIVE_ID_MALFORMED: "initiativeExperience.collaboration.vote.errors.refresh",
  VOTE_VISITOR_SESSION_INVALID: "initiativeExperience.collaboration.vote.errors.refresh",
  INITIATIVE_DECISION_VOTE_CONCURRENCY_CONFLICT: "initiativeExperience.collaboration.vote.errors.refresh",
  PUBLIC_CHOICE_BALLOT_MODE_STALE: "initiativeExperience.publicChoice.votingMode.stale",
  VOTE_NOT_RECORDED: "initiativeExperience.collaboration.vote.notVotedYet",
  already_voted: "initiativeExperience.collaboration.vote.alreadyRecorded",
} as const;

export function resolveBallotErrorMessage(
  error: unknown,
  t: (key: string) => string,
  fallbackKey: string,
): string {
  const key = resolveParticipantErrorMessage(
    error,
    isApiUnavailableError(error) ? "initiativeExperience.collaboration.vote.errors.retry" : fallbackKey,
    {
      byCode: BALLOT_ERROR_KEYS,
      byStatus: {
        401: BALLOT_ERROR_KEYS.AUTHENTICATION_REQUIRED,
        403: BALLOT_ERROR_KEYS.VOTE_INACTIVE_PARTICIPANT,
      },
    },
  );
  return t(key);
}
