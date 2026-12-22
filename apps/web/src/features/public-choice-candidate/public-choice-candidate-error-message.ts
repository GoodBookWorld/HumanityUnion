import { resolveParticipantErrorMessage } from "../../lib/participant-error-message";

const SUBMIT = "initiativeExperience.publicChoice.candidateSubmit";
const INTAKE = "initiativeExperience.publicChoice.candidateIntake";
const SIGN_IN_AGAIN = "initiativeExperience.petitionSignature.errors.signInAgain";

const CANDIDATE_ERROR_KEYS = {
  AUTHENTICATION_REQUIRED: SIGN_IN_AGAIN,
  EMAIL_VERIFICATION_REQUIRED: "auth.confirmYourEmail",
  ACCOUNT_ACCESS_SUSPENDED: `${SUBMIT}.errors.accountRestricted`,
  ACCOUNT_DELETION_PENDING: `${SUBMIT}.errors.accountRestricted`,
  ACCOUNT_DELETION_FINALIZED: `${SUBMIT}.errors.accountRestricted`,
  PUBLIC_CHOICE_INFORMATION_PAGE_URL_INVALID: `${SUBMIT}.invalidInformationPageUrl`,
  PUBLIC_CHOICE_CANDIDATE_LIMIT_REACHED: `${SUBMIT}.atLimit`,
  PUBLIC_CHOICE_CANDIDATE_SUBMISSION_CLOSED: `${INTAKE}.resultsExpired`,
  PUBLIC_CHOICE_ELECTION_BLOCKED: `${INTAKE}.electionBlocked`,
  PUBLIC_CHOICE_CANDIDATE_FORBIDDEN: `${SUBMIT}.errors.accessDenied`,
  PUBLIC_CHOICE_CANDIDATE_BLOCKED: `${SUBMIT}.errors.candidateBlocked`,
  PUBLIC_CHOICE_CANDIDATE_HAS_VOTES: `${SUBMIT}.errors.hasVotes`,
  PUBLIC_CHOICE_CANDIDATE_NAME_REQUIRED: `${SUBMIT}.errors.nameRequired`,
} as const;

export function resolvePublicChoiceCandidateErrorMessage(
  error: unknown,
  t: (key: string) => string,
  action: "save" | "delete",
): string {
  const fallbackKey = `${SUBMIT}.${action === "save" ? "saveFailed" : "deleteFailed"}`;
  const key = resolveParticipantErrorMessage(error, fallbackKey, {
    byCode: CANDIDATE_ERROR_KEYS,
    byStatus: { 401: SIGN_IN_AGAIN },
  });
  return t(key);
}
