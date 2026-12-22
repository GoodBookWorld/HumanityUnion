interface DirectMessagingWriteErrorCopy {
  unavailable: string;
  confirmEmail: string;
  signInRequired: string;
  textRequired?: string;
  invalidCharacters?: string;
  tooLong?: string;
}

export function directMessagingWriteErrorMessages(copy: DirectMessagingWriteErrorCopy) {
  return {
    byCode: {
      // Use the same neutral copy for participants and admins. A policy
      // rejection never indicates which recipient setting blocked messaging.
      DIRECT_MESSAGING_BLOCKED: copy.unavailable,
      DIRECT_MESSAGING_EMAIL_UNVERIFIED: copy.confirmEmail,
      ...(copy.textRequired && { DIRECT_MESSAGE_TEXT_REQUIRED: copy.textRequired }),
      ...(copy.invalidCharacters && { DIRECT_MESSAGE_INVALID_CHARACTERS: copy.invalidCharacters }),
      ...(copy.tooLong && { DIRECT_MESSAGE_TOO_LONG: copy.tooLong }),
    },
    byStatus: { 401: copy.signInRequired },
  };
}
