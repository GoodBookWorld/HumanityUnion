import { ApiRequestError } from "../../../lib/api-client";
import { resolveParticipantErrorMessage } from "../../../lib/participant-error-message";

type DiscussionTranslator = ((key: string) => string) & { has(key: string): boolean };

const DISCUSSION = "initiativeExperience.collaboration.discussion";
const SIGN_IN_AGAIN = "initiativeExperience.petitionSignature.errors.signInAgain";

const COLLABORATION_ERROR_KEYS = {
  AUTHENTICATION_REQUIRED: SIGN_IN_AGAIN,
  EMAIL_VERIFICATION_REQUIRED: "auth.confirmYourEmail",
  ACCOUNT_ACCESS_SUSPENDED: `${DISCUSSION}.collaborationAccountRestricted`,
  ACCOUNT_DELETION_PENDING: `${DISCUSSION}.collaborationAccountRestricted`,
  ACCOUNT_DELETION_FINALIZED: `${DISCUSSION}.collaborationAccountRestricted`,
  COLLABORATION_ACCOUNT_RESTRICTED: `${DISCUSSION}.collaborationAccountRestricted`,
  COLLABORATION_INVITE_FORBIDDEN: `${DISCUSSION}.collaborationAccessDenied`,
  COLLABORATION_REVIEW_FORBIDDEN: `${DISCUSSION}.collaborationAccessDenied`,
  COLLABORATION_SELF_REQUEST: `${DISCUSSION}.collaborationAccessDenied`,
  COLLABORATION_SELF_INVITE: `${DISCUSSION}.collaborationAccessDenied`,
  COLLABORATION_SELF_REVIEW: `${DISCUSSION}.collaborationAccessDenied`,
  INITIATIVE_NOT_FOUND: `${DISCUSSION}.collaborationChanged`,
  COMMENT_NOT_FOUND: `${DISCUSSION}.collaborationChanged`,
  COLLABORATION_COMMENT_AUTHOR_NOT_FOUND: `${DISCUSSION}.collaborationChanged`,
  COLLABORATION_INVITATION_NOT_PENDING: `${DISCUSSION}.collaborationChanged`,
  COLLABORATION_RELATIONSHIP_EXISTS: `${DISCUSSION}.collaborationChanged`,
  COLLABORATION_ALREADY_ALLY: `${DISCUSSION}.collaborationChanged`,
  COLLABORATION_REQUEST_NOT_FOUND: `${DISCUSSION}.collaborationChanged`,
  COLLABORATION_REQUEST_NOT_PENDING: `${DISCUSSION}.collaborationChanged`,
} as const;

function translateError(t: DiscussionTranslator, key: string, fallback: string): string {
  // Catalogs without the more specific copy still have the localized action fallback.
  return t(t.has(key) ? key : fallback);
}

export function resolveCollaborationActionError(
  error: unknown,
  t: DiscussionTranslator,
  fallback: "actionFailed" | "requestUpdateFailed" | "invitationAcceptFailed",
): string {
  const fallbackKey = `${DISCUSSION}.${fallback}`;
  const key = resolveParticipantErrorMessage(error, fallbackKey, {
    byCode: COLLABORATION_ERROR_KEYS,
    byStatus: { 401: SIGN_IN_AGAIN },
  });
  return translateError(t, key, fallbackKey);
}

export function resolveDiscussionCommentSaveError(
  error: unknown,
  t: DiscussionTranslator,
): { variant: "warning" | "error"; message: string } {
  const fallbackKey = `${DISCUSSION}.commentSaveFailed`;
  const apiError = error instanceof ApiRequestError ? error : null;
  const key = resolveParticipantErrorMessage(error, fallbackKey, {
    byCode: {
      AUTHENTICATION_REQUIRED: SIGN_IN_AGAIN,
      ACCOUNT_ACCESS_SUSPENDED: `${DISCUSSION}.restrictedAccount`,
      EMAIL_VERIFICATION_REQUIRED: `${DISCUSSION}.confirmEmail`,
      COMMENT_REQUIRED: `${DISCUSSION}.enterComment`,
      COMMENT_TOO_LONG: `${DISCUSSION}.commentTooLong`,
      COMMENT_INVALID_CHARACTERS: `${DISCUSSION}.commentInvalidCharacters`,
      COMMENT_RATE_LIMITED: `${DISCUSSION}.commentRateLimited`,
      COMMENT_CONTENT_NOT_ALLOWED: `${DISCUSSION}.commentRevise`,
    },
    byStatus: {
      401: SIGN_IN_AGAIN,
      403: `${DISCUSSION}.commentingUnavailable`,
      429: `${DISCUSSION}.commentRateLimited`,
    },
  });
  return {
    variant: apiError?.status === 429 ? "warning" : "error",
    message: translateError(t, key, fallbackKey),
  };
}
