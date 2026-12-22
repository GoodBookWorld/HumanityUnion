/** Expected comment and reaction failures; persistence failures must not use this type. */
export class InitiativeCommentRequestError extends Error {
  constructor(
    readonly code: "COMMENT_REQUIRED" | "COMMENT_TOO_LONG" | "COMMENT_INVALID_CHARACTERS"
      | "COMMENT_RATE_LIMITED" | "COMMENT_REACTION_UNAVAILABLE",
    readonly status: 400 | 429,
    message: string,
  ) {
    super(message);
    this.name = "InitiativeCommentRequestError";
  }
}
