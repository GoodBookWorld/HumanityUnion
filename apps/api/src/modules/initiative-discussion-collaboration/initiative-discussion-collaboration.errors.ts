/** Fixed public outcomes from the Discussion collaboration workflows. */
export const initiativeDiscussionCollaborationFailures = {
  INITIATIVE_NOT_FOUND: [404, "Initiative not found."],
  COMMENT_NOT_FOUND: [404, "Comment not found."],
  COLLABORATION_COMMENT_AUTHOR_NOT_FOUND: [404, "Comment author could not be identified."],
  COLLABORATION_SELF_REQUEST: [403, "Initiative Authors cannot request collaboration on their own initiative."],
  COLLABORATION_RELATIONSHIP_EXISTS: [409, "You already have an active collaboration relationship for this initiative."],
  COLLABORATION_INVITE_FORBIDDEN: [403, "You do not have access to invite Allies for this initiative."],
  COLLABORATION_SELF_INVITE: [400, "You cannot invite yourself to Allies."],
  COLLABORATION_ALREADY_ALLY: [409, "This participant is already an Ally of this initiative."],
  COLLABORATION_INVITATION_NOT_PENDING: [400, "No pending Allies invitation found for this initiative."],
  COLLABORATION_REVIEW_FORBIDDEN: [403, "You do not have access to review collaboration requests for this initiative."],
  COLLABORATION_SELF_REVIEW: [403, "You cannot accept or decline your own collaboration request."],
  COLLABORATION_REQUEST_NOT_FOUND: [404, "Collaboration request not found for this participant."],
  COLLABORATION_REQUEST_NOT_PENDING: [409, "This collaboration request is not awaiting review."],
  COLLABORATION_RESPONSE_INVALID: [400, "response must be accept or decline."],
  COLLABORATION_ACCOUNT_RESTRICTED: [403, "Your account is restricted and cannot take this action."],
  EMAIL_VERIFICATION_REQUIRED: [403, "Confirm your email address before taking this action."],
} as const;

export type InitiativeDiscussionCollaborationFailureCode = keyof typeof initiativeDiscussionCollaborationFailures;

export class InitiativeDiscussionCollaborationError extends Error {
  constructor(readonly code: InitiativeDiscussionCollaborationFailureCode) {
    super(initiativeDiscussionCollaborationFailures[code][1]);
    this.name = "InitiativeDiscussionCollaborationError";
  }
}

/**
 * UX Evolution Pack 02.1 — Recover Durable Persistence.
 *
 * Narrow error types for the Mongo-backed Ally / Proposal Candidate
 * persistence boundary, mirroring the shape already established for
 * Petition/Petition Signature (`petition.errors.ts`) and Initiative
 * Decision Vote (`initiative-decision-vote.errors.ts`).
 */

export class InitiativeAllyPersistenceError extends Error {
  readonly code = "INITIATIVE_ALLY_PERSISTENCE_ERROR";

  constructor(message = "Initiative Ally persistence failed.", cause?: unknown) {
    super(message, { cause });
    this.name = "InitiativeAllyPersistenceError";
  }
}

export class InitiativeDiscussionProposalCandidatePersistenceError extends Error {
  readonly code = "INITIATIVE_DISCUSSION_PROPOSAL_CANDIDATE_PERSISTENCE_ERROR";

  constructor(
    message = "Initiative Discussion Proposal Candidate persistence failed.",
    cause?: unknown,
  ) {
    super(message, { cause });
    this.name = "InitiativeDiscussionProposalCandidatePersistenceError";
  }
}
