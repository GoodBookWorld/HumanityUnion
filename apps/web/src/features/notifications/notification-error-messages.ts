import { resolveParticipantErrorMessage } from "../../lib/participant-error-message";

export function resolveNotificationActionError(error: unknown, t: (key: string) => string): string {
  return resolveParticipantErrorMessage(error, t("errors.actionFailed"), {
    byCode: {
      NOTIFICATION_NOT_FOUND: t("errors.notFound"),
      NOTIFICATION_FORBIDDEN: t("errors.forbidden"),
      NOTIFICATION_NOT_ARCHIVED: t("errors.notArchived"),
    },
    byStatus: { 401: t("signInPrompt") },
  });
}

export function resolveNotificationEmailActionError(error: unknown, t: (key: string) => string): string {
  const email = (key: string) => t(`notifications.emailSettings.${key}`);
  return resolveParticipantErrorMessage(error, email("altActionError"), {
    byCode: {
      NOTIFICATION_EMAIL_CODE_INVALID: email("codeInvalid"),
      NOTIFICATION_EMAIL_CODE_EXPIRED: email("codeExpired"),
      NOTIFICATION_EMAIL_CODE_REISSUE: email("codeReissue"),
      NOTIFICATION_EMAIL_ADDRESS_INVALID: email("emailInvalid"),
      NOTIFICATION_EMAIL_SAME_AS_ACCOUNT: email("emailSameAsAccount"),
      EMAIL_VERIFICATION_REQUIRED: email("accountEmailUnverified"),
    },
    byStatus: {
      401: t("initiativeExperience.petitionSignature.errors.signInAgain"),
      429: email("rateLimited"),
    },
  });
}
