import { Router, type Response } from "express";

import { createFailureResponse, createSuccessResponse, sendUnexpectedRequestError } from "../../shared/http-response.js";
import { AuthPersistenceUnavailableError } from "../auth/auth.errors.js";
import {
  optionalAuthenticationMiddleware,
  requireJwtAuthenticationMiddleware,
} from "../auth/auth.middleware.js";
import { findAuthUserById } from "../auth/auth-user.repository.js";
import { getInitiativeById } from "../initiatives/initiative.store.js";
import { canExposePublicInitiativeProjection } from "../initiatives/public-initiative.projection.js";
import {
  LifecycleSafetyNeedsReviewError,
  LifecycleSafetyRejectedError,
} from "../lifecycle-safety/lifecycle-safety.errors.js";
import {
  InitiativeAncestryMissingError,
  InitiativeIdMalformedError,
  InitiativeNotFoundError,
} from "../../shared/initiative-ancestry/index.js";
import {
  createInitiativeCommentWithNotifications,
  deleteInitiativeComment,
  listApprovedInitiativeComments,
  mapCommentsToPublicDiscussionComments,
} from "./initiative-comment.service.js";
import { InitiativeCommentRequestError } from "./initiative-comment.errors.js";
import { setInitiativeCommentReaction } from "../initiative-comment-reactions/initiative-comment-reaction.service.js";
import { attachCollaborationStateToComments } from "../initiative-discussion-collaboration/initiative-discussion-collaboration.service.js";

export const initiativeCommentRouter = Router();

function resolveParam(value: string | string[] | undefined): string {
  return Array.isArray(value) ? (value[0] ?? "") : (value ?? "");
}

function handleCommentError(res: Response, error: unknown, operation: string): void {
  if (error instanceof InitiativeNotFoundError) {
    res.status(404).json(createFailureResponse("Initiative not found.", { code: error.code }));
    return;
  }
  if (error instanceof InitiativeAncestryMissingError || error instanceof InitiativeIdMalformedError) {
    res.status(400).json(createFailureResponse("The requested Initiative is not valid.", { code: error.code }));
    return;
  }
  if (error instanceof InitiativeCommentRequestError) {
    res.status(error.status).json(createFailureResponse(error.message, { code: error.code }));
    return;
  }
  if (error instanceof LifecycleSafetyRejectedError || error instanceof LifecycleSafetyNeedsReviewError) {
    res.status(400).json(createFailureResponse("Revise your comment before submitting it.", {
      code: "COMMENT_CONTENT_NOT_ALLOWED",
    }));
    return;
  }
  sendUnexpectedRequestError(res, error, operation, error instanceof AuthPersistenceUnavailableError ? 503 : 500);
}

async function loadCommentActor(res: Response, userId: string, action: "post comments" | "react to comments") {
  const authUser = await findAuthUserById(userId);
  if (!authUser || authUser.status !== "active") {
    res.status(403).json(createFailureResponse(`Your account is restricted and cannot ${action}.`, {
      code: "ACCOUNT_ACCESS_SUSPENDED",
    }));
    return null;
  }
  if (authUser.emailVerificationStatus !== "verified") {
    res.status(403).json(createFailureResponse(`Confirm your email address before ${action === "post comments" ? "posting" : "reacting to"} comments.`, {
      code: "EMAIL_VERIFICATION_REQUIRED",
    }));
    return null;
  }
  return authUser;
}

function resolveInitiativeOr404(initiativeId: string, res: Response) {
  const initiative = getInitiativeById(initiativeId);

  if (!initiative || !canExposePublicInitiativeProjection(initiative)) {
    res.status(404).json(createFailureResponse("Initiative not found."));
    return null;
  }

  return initiative;
}

initiativeCommentRouter.get(
  "/:initiativeId/comments",
  optionalAuthenticationMiddleware,
  async (req, res) => {
    const initiative = resolveInitiativeOr404(resolveParam(req.params.initiativeId), res);

    if (!initiative) {
      return;
    }

    const limit = Number.parseInt(String(req.query.limit ?? "40"), 10);
    const offset = Number.parseInt(String(req.query.offset ?? "0"), 10);
    const listing = await listApprovedInitiativeComments({
      initiativeId: initiative.initiativeId,
      limit: Number.isFinite(limit) ? limit : 40,
      offset: Number.isFinite(offset) ? offset : 0,
    });
    const comments = await mapCommentsToPublicDiscussionComments(
      listing.comments,
      req.auth?.id ?? null,
    );
    const commentsWithCollaboration = await attachCollaborationStateToComments({
      initiativeId: initiative.initiativeId,
      rawComments: listing.comments,
      projectedComments: comments,
      viewerParticipantId: req.auth?.memberId ?? null,
    });

    res.json(
      createSuccessResponse(
        {
          comments: commentsWithCollaboration,
          total: listing.total,
          limit: listing.limit,
          offset: listing.offset,
          hasMore: listing.hasMore,
        },
        "Initiative comments loaded.",
      ),
    );
  },
);

initiativeCommentRouter.post(
  "/:initiativeId/comments",
  requireJwtAuthenticationMiddleware,
  async (req, res) => {
    // Initiative existence + public-exposure eligibility are validated by
    // the service (via validateDirectInitiativeAncestry), not pre-checked
    // here, so a single comment creation performs exactly one Initiative
    // lookup instead of two. See initiative-comment.service.ts module doc.
    const initiativeId = resolveParam(req.params.initiativeId);
    const userId = req.auth?.id;

    if (!userId) {
      res.status(401).json(createFailureResponse("Authentication required."));
      return;
    }

    const body = typeof req.body?.body === "string" ? req.body.body : "";
    const parentCommentId =
      typeof req.body?.parentCommentId === "string" && req.body.parentCommentId.trim()
        ? req.body.parentCommentId.trim()
        : undefined;

    try {
      const authUser = await loadCommentActor(res, userId, "post comments");
      if (!authUser) return;
      const comment = await createInitiativeCommentWithNotifications({
        initiativeId,
        authorUserId: userId,
        body,
        parentCommentId,
        actorMemberId: authUser.memberId ?? null,
      });
      const [projectedComment] = await mapCommentsToPublicDiscussionComments([comment], userId);

      if (!projectedComment) {
        sendUnexpectedRequestError(res, new Error("Created comment could not be projected."), "initiative_comment.post");
        return;
      }

      const [commentWithCollaboration] = await attachCollaborationStateToComments({
        initiativeId: comment.initiativeId,
        rawComments: [comment],
        projectedComments: [projectedComment],
        viewerParticipantId: authUser.memberId ?? null,
      });

      res
        .status(201)
        .json(createSuccessResponse(commentWithCollaboration ?? projectedComment, "Comment posted."));
    } catch (error) {
      handleCommentError(res, error, "initiative_comment.post");
    }
  },
);

initiativeCommentRouter.delete(
  "/:initiativeId/comments/:commentId",
  requireJwtAuthenticationMiddleware,
  async (req, res) => {
    const initiative = resolveInitiativeOr404(resolveParam(req.params.initiativeId), res);
    const userId = req.auth?.id;
    const commentId = resolveParam(req.params.commentId);

    if (!initiative || !userId) {
      if (!userId) {
        res.status(401).json(createFailureResponse("Authentication required."));
      }

      return;
    }

    const deleted = await deleteInitiativeComment({ commentId, authorUserId: userId });

    if (!deleted) {
      res.status(404).json(createFailureResponse("Comment not found."));
      return;
    }

    res.json(createSuccessResponse({ commentId }, "Comment removed."));
  },
);

initiativeCommentRouter.post(
  "/:initiativeId/comments/:commentId/reactions",
  requireJwtAuthenticationMiddleware,
  async (req, res) => {
    const initiative = resolveInitiativeOr404(resolveParam(req.params.initiativeId), res);
    const userId = req.auth?.id;
    const commentId = resolveParam(req.params.commentId);
    const reactionInput = req.body?.reaction;

    if (!initiative || !userId) {
      if (!userId) {
        res.status(401).json(createFailureResponse("Authentication required."));
      }

      return;
    }

    try {
      if (!(await loadCommentActor(res, userId, "react to comments"))) return;
      if (reactionInput !== "like" && reactionInput !== "dislike" && reactionInput !== "none") {
        res.status(400).json(createFailureResponse("Reaction must be like, dislike, or none.", {
          code: "COMMENT_REACTION_INVALID",
        }));
        return;
      }

      const currentUserReaction = await setInitiativeCommentReaction({
        initiativeId: initiative.initiativeId,
        commentId,
        actorUserId: userId,
        reaction: reactionInput,
      });

      res.json(
        createSuccessResponse({ commentId, currentUserReaction }, "Comment reaction saved."),
      );
    } catch (error) {
      handleCommentError(res, error, "initiative_comment.react");
    }
  },
);

export default initiativeCommentRouter;
