import { Router, type Request, type Response } from "express";
import {
  MongoNetworkError,
  MongoNotConnectedError,
  MongoServerSelectionError,
  MongoTopologyClosedError,
} from "mongodb";

import { MongoTransactionUnavailableError } from "../../infrastructure/mongodb/mongo-transaction.js";
import {
  createFailureResponse,
  createSuccessResponse,
  sendUnexpectedRequestError,
} from "../../shared/http-response.js";
import { AuthenticationRequiredError, AuthPersistenceUnavailableError } from "../auth/auth.errors.js";
import { requireJwtAuthenticationMiddleware } from "../auth/auth.middleware.js";
import { findAuthUserById } from "../auth/auth-user.repository.js";
import { resolveRequestIdentity } from "../initiatives/identity/resolve-request-identity.js";
import {
  DirectMessagingAccessDeniedError,
  DirectMessagingBlockedError,
  DirectMessagingConversationNotFoundError,
  DirectMessagingParticipantNotFoundError,
  DirectMessagingPersistenceError,
  DirectMessagingPersistenceUnavailableError,
  DirectMessagingSelfMessageError,
  DirectMessagingValidationError,
} from "./direct-messaging.errors.js";
import {
  getDirectConversationDetail,
  listMyDirectConversations,
  listOlderDirectMessages,
  markDirectConversationRead,
  openOrCreateDirectConversation,
  sendDirectMessage,
} from "./direct-messaging.service.js";
import { MAX_DIRECT_MESSAGE_LENGTH } from "./direct-messaging.validators.js";

export const directMessagingRouter = Router();

function resolveParam(value: string | string[] | undefined): string {
  return Array.isArray(value) ? (value[0] ?? "") : (value ?? "");
}

function sendFailure(res: Response, status: 400 | 401 | 403 | 404, code: string, message: string): void {
  res.status(status).json(createFailureResponse(message, { code }));
}

function isPersistenceUnavailable(error: unknown): boolean {
  const cause = error instanceof DirectMessagingPersistenceError ? error.cause : error;
  return (
    cause instanceof AuthPersistenceUnavailableError ||
    cause instanceof DirectMessagingPersistenceUnavailableError ||
    cause instanceof MongoTransactionUnavailableError ||
    cause instanceof MongoNetworkError ||
    cause instanceof MongoNotConnectedError ||
    cause instanceof MongoServerSelectionError ||
    cause instanceof MongoTopologyClosedError
  );
}

function handleServiceError(res: Response, error: unknown, operation: string): void {
  if (error instanceof AuthenticationRequiredError) {
    return sendFailure(res, 401, "AUTHENTICATION_REQUIRED", "Authentication required.");
  }
  if (error instanceof DirectMessagingValidationError) {
    switch (error.code) {
      case "DIRECT_MESSAGE_TEXT_REQUIRED":
        return sendFailure(res, 400, error.code, "Message text is required.");
      case "DIRECT_MESSAGE_INVALID_CHARACTERS":
        return sendFailure(res, 400, error.code, "Message contains invalid characters.");
      case "DIRECT_MESSAGE_TOO_LONG":
        return sendFailure(
          res, 400, error.code, `Message must be at most ${MAX_DIRECT_MESSAGE_LENGTH} characters.`,
        );
      default:
        return sendFailure(res, 400, "DIRECT_MESSAGE_INVALID", "Check the message and try again.");
    }
  }
  if (error instanceof DirectMessagingSelfMessageError) {
    return sendFailure(res, 400, "DIRECT_MESSAGING_SELF_MESSAGE", "You cannot start a conversation with yourself.");
  }
  if (error instanceof DirectMessagingParticipantNotFoundError) {
    return sendFailure(res, 404, "DIRECT_MESSAGING_PARTICIPANT_NOT_FOUND", "That Participant could not be found.");
  }
  if (error instanceof DirectMessagingConversationNotFoundError) {
    return sendFailure(res, 404, "DIRECT_MESSAGING_CONVERSATION_NOT_FOUND", "Conversation not found.");
  }
  if (error instanceof DirectMessagingAccessDeniedError) {
    return sendFailure(res, 403, "DIRECT_MESSAGING_ACCESS_DENIED", "You do not have access to this conversation.");
  }
  if (error instanceof DirectMessagingBlockedError) {
    return sendFailure(res, 403, "DIRECT_MESSAGING_BLOCKED", "Messaging is not available for this Participant.");
  }

  sendUnexpectedRequestError(res, error, operation, isPersistenceUnavailable(error) ? 503 : 500);
}

/**
 * Part 5 — gate mirrors the existing collaboration-write gate (only
 * active, email-verified accounts may start or send Direct Collaboration
 * messages). Member status (paid Membership) is deliberately NOT checked
 * here (Part 24: "Membership requirement" is out of scope) — this is an
 * account-standing check only, identical in spirit to
 * `initiative-discussion-collaboration.routes.ts`'s
 * `requireEligibleParticipant`.
 */
async function requireEligibleParticipant(req: Request, res: Response): Promise<boolean> {
  const userId = req.auth?.id;

  if (!userId) {
    sendFailure(res, 401, "AUTHENTICATION_REQUIRED", "Authentication required.");
    return false;
  }

  const authUser = await findAuthUserById(userId);

  if (!authUser || authUser.status !== "active") {
    sendFailure(res, 403, "DIRECT_MESSAGING_ACCOUNT_RESTRICTED", "Your account is restricted and cannot take this action.");
    return false;
  }

  if (authUser.emailVerificationStatus !== "verified") {
    sendFailure(res, 403, "DIRECT_MESSAGING_EMAIL_UNVERIFIED", "Confirm your email address before taking this action.");
    return false;
  }

  return true;
}

/**
 * Part 19 — "open or create conversation with Participant". Accepts either
 * the target's public `publicName` (public profile / notification entry
 * points) or their `participantId` (Communication UX Pack 03.2 Part 2/5 —
 * Workspace Ally entry point: an Ally is not required to have a public
 * profile). Either way the server — never the client — resolves the
 * identifier into a real Participant + `messagingPolicy` and re-checks
 * Privacy (Part 5: "frontend state is not authority").
 */
directMessagingRouter.post("/conversations", requireJwtAuthenticationMiddleware, async (req, res) => {
  try {
    if (!(await requireEligibleParticipant(req, res))) {
      return;
    }

    const publicName = typeof req.body?.publicName === "string" ? req.body.publicName.trim() : "";
    const participantId = typeof req.body?.participantId === "string" ? req.body.participantId.trim() : "";

    if (!publicName && !participantId) {
      sendFailure(res, 400, "DIRECT_MESSAGING_TARGET_REQUIRED", "publicName or participantId is required.");
      return;
    }

    const identity = await resolveRequestIdentity(req);
    const conversation = await openOrCreateDirectConversation(identity.participantId, {
      publicName: publicName || undefined,
      participantId: participantId || undefined,
    });

    res.status(201).json(createSuccessResponse(conversation, "Conversation ready."));
  } catch (error) {
    handleServiceError(res, error, "direct_messaging.open_conversation");
  }
});

directMessagingRouter.get("/conversations", requireJwtAuthenticationMiddleware, async (req, res) => {
  try {
    const identity = await resolveRequestIdentity(req);
    const result = await listMyDirectConversations(identity.participantId);

    res.json(createSuccessResponse(result, "Conversations loaded."));
  } catch (error) {
    handleServiceError(res, error, "direct_messaging.list_conversations");
  }
});

directMessagingRouter.get(
  "/conversations/:conversationId",
  requireJwtAuthenticationMiddleware,
  async (req, res) => {
    try {
      const identity = await resolveRequestIdentity(req);
      const conversation = await getDirectConversationDetail(
        resolveParam(req.params.conversationId),
        identity.participantId,
      );

      res.json(createSuccessResponse(conversation, "Conversation loaded."));
    } catch (error) {
      handleServiceError(res, error, "direct_messaging.load_conversation");
    }
  },
);

directMessagingRouter.get(
  "/conversations/:conversationId/messages",
  requireJwtAuthenticationMiddleware,
  async (req, res) => {
    try {
      const before = typeof req.query.before === "string" ? req.query.before : "";

      if (!before) {
        sendFailure(res, 400, "DIRECT_MESSAGING_CURSOR_REQUIRED", "before is required.");
        return;
      }

      const identity = await resolveRequestIdentity(req);
      const result = await listOlderDirectMessages(
        resolveParam(req.params.conversationId),
        identity.participantId,
        before,
      );

      res.json(createSuccessResponse(result, "Older messages loaded."));
    } catch (error) {
      handleServiceError(res, error, "direct_messaging.list_older_messages");
    }
  },
);

directMessagingRouter.post(
  "/conversations/:conversationId/messages",
  requireJwtAuthenticationMiddleware,
  async (req, res) => {
    try {
      if (!(await requireEligibleParticipant(req, res))) {
        return;
      }

      const identity = await resolveRequestIdentity(req);
      const clientMessageId =
        typeof req.body?.clientMessageId === "string" ? req.body.clientMessageId : undefined;

      const message = await sendDirectMessage({
        conversationId: resolveParam(req.params.conversationId),
        senderParticipantId: identity.participantId,
        text: req.body?.text,
        clientMessageId,
      });

      res.status(201).json(createSuccessResponse(message, "Message sent."));
    } catch (error) {
      handleServiceError(res, error, "direct_messaging.send_message");
    }
  },
);

directMessagingRouter.post(
  "/conversations/:conversationId/read",
  requireJwtAuthenticationMiddleware,
  async (req, res) => {
    try {
      const identity = await resolveRequestIdentity(req);
      await markDirectConversationRead(resolveParam(req.params.conversationId), identity.participantId);

      res.json(createSuccessResponse({ ok: true }, "Conversation marked read."));
    } catch (error) {
      handleServiceError(res, error, "direct_messaging.mark_read");
    }
  },
);

export default directMessagingRouter;
