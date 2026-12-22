import { Router, type Request, type Response } from "express";

import {
  createFailureResponse,
  createSuccessResponse,
  sendUnexpectedRequestError,
} from "../../shared/http-response.js";
import { AuthenticationRequiredError, AuthPersistenceUnavailableError } from "../auth/auth.errors.js";
import {
  optionalAuthenticationMiddleware,
  requireJwtAuthenticationMiddleware,
} from "../auth/auth.middleware.js";
import { findAuthUserById } from "../auth/auth-user.repository.js";
import { resolveRequestIdentity } from "../initiatives/identity/resolve-request-identity.js";
import {
  createProposalCandidateFromComment,
  expressCollaborationInterest,
  inviteCommentAuthorToAllies,
  listActiveAlliesForInitiative,
  listCollaborationParticipantsForInitiative,
  respondToAlliesInvitation,
  respondToCollaborationInterest,
} from "./initiative-discussion-collaboration.service.js";
import {
  getInitiativeActiveAlliesTeam,
  InitiativeActiveAlliesNotFoundError,
} from "./initiative-active-allies.service.js";
import {
  InitiativeDiscussionCollaborationError,
  initiativeDiscussionCollaborationFailures,
  type InitiativeDiscussionCollaborationFailureCode,
} from "./initiative-discussion-collaboration.errors.js";
import { postInitiativeCollaborationSystemEvent } from "../initiative-collaboration-channel/index.js";

export const initiativeDiscussionCollaborationRouter = Router();

function resolveParam(value: string | string[] | undefined): string {
  return Array.isArray(value) ? (value[0] ?? "") : (value ?? "");
}

function sendCollaborationFailure(res: Response, code: InitiativeDiscussionCollaborationFailureCode): void {
  const [status, message] = initiativeDiscussionCollaborationFailures[code];
  res.status(status).json(createFailureResponse(message, { code }));
}

function handleRequestError(res: Response, error: unknown, operation: string): void {
  if (error instanceof InitiativeDiscussionCollaborationError) {
    return sendCollaborationFailure(res, error.code);
  }
  if (error instanceof InitiativeActiveAlliesNotFoundError) {
    return sendCollaborationFailure(res, "INITIATIVE_NOT_FOUND");
  }
  if (error instanceof AuthenticationRequiredError) {
    res.status(401).json(createFailureResponse("Authentication required.", { code: "AUTHENTICATION_REQUIRED" }));
    return;
  }

  sendUnexpectedRequestError(res, error, operation, error instanceof AuthPersistenceUnavailableError ? 503 : 500);
}

/**
 * Gate mirrors the existing comment/reaction posting gate in
 * initiative-comment.routes.ts: only active, email-verified accounts may
 * take collaboration actions. Returns false (after responding) when blocked.
 */
async function requireEligibleParticipant(req: Request, res: Response): Promise<boolean> {
  const userId = req.auth?.id;

  if (!userId) {
    res.status(401).json(createFailureResponse("Authentication required."));
    return false;
  }

  const authUser = await findAuthUserById(userId);

  if (!authUser || authUser.status !== "active") {
    sendCollaborationFailure(res, "COLLABORATION_ACCOUNT_RESTRICTED");
    return false;
  }

  if (authUser.emailVerificationStatus !== "verified") {
    sendCollaborationFailure(res, "EMAIL_VERIFICATION_REQUIRED");
    return false;
  }

  return true;
}

initiativeDiscussionCollaborationRouter.post(
  "/:initiativeId/collaboration-interest",
  requireJwtAuthenticationMiddleware,
  async (req, res) => {
    try {
      if (!(await requireEligibleParticipant(req, res))) {
        return;
      }

      const identity = await resolveRequestIdentity(req);
      const ally = await expressCollaborationInterest(identity, resolveParam(req.params.initiativeId));

      res.json(createSuccessResponse(ally, "Collaboration interest recorded."));
    } catch (error) {
      handleRequestError(res, error, "initiative_discussion_collaboration.express_interest");
    }
  },
);

initiativeDiscussionCollaborationRouter.post(
  "/:initiativeId/comments/:commentId/proposal-candidate",
  requireJwtAuthenticationMiddleware,
  async (req, res) => {
    try {
      if (!(await requireEligibleParticipant(req, res))) {
        return;
      }

      const identity = await resolveRequestIdentity(req);
      const candidate = await createProposalCandidateFromComment(
        identity,
        resolveParam(req.params.initiativeId),
        resolveParam(req.params.commentId),
      );

      res.status(201).json(createSuccessResponse(candidate, "Comment marked as a Proposal candidate."));
    } catch (error) {
      handleRequestError(res, error, "initiative_discussion_collaboration.create_proposal_candidate");
    }
  },
);

initiativeDiscussionCollaborationRouter.post(
  "/:initiativeId/comments/:commentId/allies-invitation",
  requireJwtAuthenticationMiddleware,
  async (req, res) => {
    try {
      if (!(await requireEligibleParticipant(req, res))) {
        return;
      }

      const identity = await resolveRequestIdentity(req);
      const ally = await inviteCommentAuthorToAllies(
        identity,
        resolveParam(req.params.initiativeId),
        resolveParam(req.params.commentId),
      );

      res.status(201).json(createSuccessResponse(ally, "Allies invitation sent."));
    } catch (error) {
      handleRequestError(res, error, "initiative_discussion_collaboration.invite_to_allies");
    }
  },
);

initiativeDiscussionCollaborationRouter.post(
  "/:initiativeId/allies-invitation/respond",
  requireJwtAuthenticationMiddleware,
  async (req, res) => {
    const response = req.body?.response;

    if (response !== "accept" && response !== "decline") {
      return sendCollaborationFailure(res, "COLLABORATION_RESPONSE_INVALID");
    }

    try {
      const identity = await resolveRequestIdentity(req);
      const initiativeId = resolveParam(req.params.initiativeId);
      const ally = await respondToAlliesInvitation(identity, initiativeId, response);

      if (response === "accept") {
        // Communication UX Pack 03.5 Part 12 — one real System Event
        // producer: the invitee IS the new Ally here, so they are both the
        // `subject` (the event is about them) and the `actor` (they
        // performed the accept), which correctly excludes them from their
        // own "Ally joined" notification fan-out.
        void postInitiativeCollaborationSystemEvent({
          initiativeId,
          kind: "ally_joined",
          subjectParticipantId: identity.participantId,
          actorParticipantId: identity.participantId,
        }).catch(() => {
          // Swallow: the Collaboration Channel system event must never fail the Allies workflow itself.
        });
      }

      res.json(
        createSuccessResponse(
          ally,
          response === "accept" ? "Allies invitation accepted." : "Allies invitation declined.",
        ),
      );
    } catch (error) {
      handleRequestError(res, error, "initiative_discussion_collaboration.respond_to_allies_invitation");
    }
  },
);

/**
 * Profile UX Pack 01 Parts 5/6 — Initiative Author review of a
 * Participant's own "Ready to Collaborate" request. Mirrors the
 * `/allies-invitation/respond` route's shape (body-driven `response`,
 * `requireJwtAuthenticationMiddleware` only — authorization itself is the
 * steward check inside `respondToCollaborationInterest`, not an extra
 * eligibility gate) but targets a specific `:participantId`, since here the
 * actor (the steward) and the request's owner are different people.
 */
initiativeDiscussionCollaborationRouter.post(
  "/:initiativeId/collaboration-interest/:participantId/respond",
  requireJwtAuthenticationMiddleware,
  async (req, res) => {
    const response = req.body?.response;

    if (response !== "accept" && response !== "decline") {
      return sendCollaborationFailure(res, "COLLABORATION_RESPONSE_INVALID");
    }

    try {
      const identity = await resolveRequestIdentity(req);
      const initiativeId = resolveParam(req.params.initiativeId);
      const participantId = resolveParam(req.params.participantId);
      const ally = await respondToCollaborationInterest(identity, initiativeId, participantId, response);

      if (response === "accept") {
        // Communication UX Pack 03.5 Part 12 — here the steward is the
        // `actor` (they performed the accept) and the requester is the
        // `subject` (the event is about them), so the steward is excluded
        // from the notification fan-out but the new Ally is notified.
        void postInitiativeCollaborationSystemEvent({
          initiativeId,
          kind: "ally_joined",
          subjectParticipantId: participantId,
          actorParticipantId: identity.participantId,
        }).catch(() => {
          // Swallow: the Collaboration Channel system event must never fail the Allies workflow itself.
        });
      }

      res.json(
        createSuccessResponse(
          ally,
          response === "accept" ? "Collaboration request accepted." : "Collaboration request declined.",
        ),
      );
    } catch (error) {
      handleRequestError(res, error, "initiative_discussion_collaboration.respond_to_interest");
    }
  },
);

/**
 * Profile UX Pack 01 Parts 2/8 — compact Collaboration working list for the
 * Discussion → Collaboration tab. Public read (mirrors `GET .../allies`),
 * with `optionalAuthenticationMiddleware` only to resolve
 * `isViewerInitiativeSteward` (which entries render Accept/Decline)
 * without requiring sign-in to view the list itself.
 */
initiativeDiscussionCollaborationRouter.get(
  "/:initiativeId/collaboration-participants",
  optionalAuthenticationMiddleware,
  async (req, res) => {
    try {
      const result = await listCollaborationParticipantsForInitiative(
        resolveParam(req.params.initiativeId),
        req.auth?.memberId ?? null,
      );

      res.json(createSuccessResponse(result, "Collaboration participants loaded."));
    } catch (error) {
      handleRequestError(res, error, "initiative_discussion_collaboration.list_participants");
    }
  },
);

initiativeDiscussionCollaborationRouter.get("/:initiativeId/allies", async (req, res) => {
  try {
    const allies = await listActiveAlliesForInitiative(resolveParam(req.params.initiativeId));

    res.json(createSuccessResponse({ allies }, "Active Allies loaded."));
  } catch (error) {
    handleRequestError(res, error, "initiative_discussion_collaboration.list_allies");
  }
});

/**
 * Communication UX Pack 03.3 — the Initiative Active Allies widget's one
 * read. Public (mirrors `.../allies` and `.../collaboration-participants`);
 * `optionalAuthenticationMiddleware` only resolves the viewer-scoped
 * `participantId`/`canMessage`/`hasUnreadMessages` fields (Part 20) — a
 * guest request never fails, it simply omits those fields.
 */
initiativeDiscussionCollaborationRouter.get(
  "/:initiativeId/active-allies-team",
  optionalAuthenticationMiddleware,
  async (req, res) => {
    try {
      const team = await getInitiativeActiveAlliesTeam(
        resolveParam(req.params.initiativeId),
        req.auth?.memberId ?? null,
      );

      res.json(createSuccessResponse(team, "Active Allies team loaded."));
    } catch (error) {
      handleRequestError(res, error, "initiative_discussion_collaboration.get_active_allies_team");
    }
  },
);

export default initiativeDiscussionCollaborationRouter;
