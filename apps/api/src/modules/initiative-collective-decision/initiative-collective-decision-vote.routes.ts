import { Router, type Request, type Response } from "express";
import cookieParser from "cookie-parser";

import { authenticatedWorkspaceWriteMiddleware } from "../auth/auth-workspace-gate.js";
import { AuthenticationRequiredError, AuthPersistenceUnavailableError } from "../auth/auth.errors.js";
import { optionalAuthenticationMiddleware } from "../auth/auth.middleware.js";
import { MongoTransactionUnavailableError } from "../../infrastructure/mongodb/mongo-transaction.js";
import { createFailureResponse, createSuccessResponse, sendUnexpectedRequestError } from "../../shared/http-response.js";
import { resolveRequestIdentity } from "../initiatives/identity/resolve-request-identity.js";
import {
  InitiativeAncestryMissingError,
  InitiativeIdMalformedError,
  InitiativeNotFoundError,
} from "../../shared/initiative-ancestry/index.js";
import {
  castOrUpdateInitiativeDecisionVote,
  castOrUpdateVisitorInitiativeDecisionVote,
  getMyInitiativeDecisionVote,
  getVisitorInitiativeDecisionVote,
  recallInitiativeDecisionVote,
  recallVisitorInitiativeDecisionVote,
  removeInitiativeDecisionVoteCandidate,
  removeVisitorInitiativeDecisionVoteCandidate,
} from "../initiative-decision-vote/initiative-decision-vote.service.js";
import { validateCastInitiativeDecisionVoteInput } from "../initiative-decision-vote/initiative-decision-vote.validators.js";
import {
  InitiativeDecisionVoteConcurrencyConflictError,
  InitiativeDecisionVoteRejection,
} from "../initiative-decision-vote/initiative-decision-vote.errors.js";
import { PublicChoiceBallotModeStaleError } from "./public-choice-election-write-boundary.js";

const initiativeCollectiveDecisionVoteRouter = Router();

initiativeCollectiveDecisionVoteRouter.use(cookieParser());

const VISITOR_COOKIE = "hu_initiative_visitor";

function handleServiceError(res: Response, error: unknown): void {
  if (error instanceof PublicChoiceBallotModeStaleError || error instanceof InitiativeDecisionVoteRejection) {
    res.status(error.status).json(createFailureResponse(error.message, { code: error.code }));
    return;
  }

  if (error instanceof InitiativeDecisionVoteConcurrencyConflictError) {
    res.status(409).json(createFailureResponse(error.message, { code: error.code }));
    return;
  }

  if (error instanceof AuthenticationRequiredError) {
    res.status(401).json(createFailureResponse("Authentication required.", { code: "AUTHENTICATION_REQUIRED" }));
    return;
  }

  if (error instanceof InitiativeNotFoundError) {
    res.status(404).json(createFailureResponse("Referenced Initiative does not exist.", { code: error.code }));
    return;
  }

  if (error instanceof InitiativeAncestryMissingError || error instanceof InitiativeIdMalformedError) {
    res.status(400).json(createFailureResponse("The requested ballot is not valid.", { code: error.code }));
    return;
  }

  const unavailable = error instanceof AuthPersistenceUnavailableError
    || error instanceof MongoTransactionUnavailableError;
  sendUnexpectedRequestError(res, error, "collective_decision.ballot", unavailable ? 503 : 500);
}

function getDecisionId(req: Request): string {
  const decisionId = req.params.decisionId;
  return Array.isArray(decisionId) ? (decisionId[0] ?? "") : (decisionId ?? "");
}

function getBallotModeRevision(req: Request): number | undefined {
  const raw = req.query.ballotModeRevision;
  if (raw === undefined) return undefined;
  if (typeof raw !== "string" || !/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw))) {
    throw new InitiativeDecisionVoteRejection("VOTE_INVALID_BALLOT", 400, "ballotModeRevision must be a non-negative integer.");
  }
  return Number(raw);
}

/** Fix 07A — never expose visitorKey in HTTP vote payloads (cookie remains httpOnly). */
function toClientVoteProjection<T extends { visitorKey?: string }>(
  vote: T | null,
): Omit<T, "visitorKey"> | null {
  if (!vote) {
    return null;
  }
  const { visitorKey: _omit, ...rest } = vote;
  return rest;
}

function resolveVisitorKey(req: Request): string {
  const existing = req.cookies?.[VISITOR_COOKIE];

  if (typeof existing === "string" && existing.length > 0) {
    return existing;
  }

  const generated = `visitor-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  req.res?.cookie(VISITOR_COOKIE, generated, {
    httpOnly: true,
    sameSite: "lax",
    maxAge: 1000 * 60 * 60 * 24 * 365,
    path: "/",
  });

  return generated;
}

/**
 * Pack 02A — optional auth cast.
 * Authenticated → participant identity only (visitor cookie ignored for ownership).
 * Unauthenticated → visitor cookie identity (PUBLIC_CHOICE only; service enforces).
 */
initiativeCollectiveDecisionVoteRouter.post(
  "/:decisionId/vote",
  optionalAuthenticationMiddleware,
  async (req, res) => {
    res.set("Cache-Control", "private, no-store");
    try {
      const input = {
        ...validateCastInitiativeDecisionVoteInput(req.body),
        ballotModeRevision: getBallotModeRevision(req),
      };

      if (req.auth?.id) {
        const identity = await resolveRequestIdentity(req);
        const vote = await castOrUpdateInitiativeDecisionVote(identity, getDecisionId(req), input);
        res.status(201).json(createSuccessResponse(toClientVoteProjection(vote), "Vote recorded."));
        return;
      }

      const vote = await castOrUpdateVisitorInitiativeDecisionVote(
        resolveVisitorKey(req),
        getDecisionId(req),
        input,
      );
      res.status(201).json(createSuccessResponse(toClientVoteProjection(vote), "Visitor vote recorded."));
    } catch (error) {
      handleServiceError(res, error);
    }
  },
);

initiativeCollectiveDecisionVoteRouter.get(
  "/:decisionId/my-vote",
  optionalAuthenticationMiddleware,
  async (req, res) => {
    res.set("Cache-Control", "private, no-store");
    try {
      if (req.auth?.id) {
        const identity = await resolveRequestIdentity(req);
        const vote = await getMyInitiativeDecisionVote(identity, getDecisionId(req));
        res.json(
          createSuccessResponse(
            toClientVoteProjection(vote),
            vote ? "Vote loaded." : "No vote recorded yet.",
          ),
        );
        return;
      }

      const existing = req.cookies?.[VISITOR_COOKIE];
      if (typeof existing !== "string" || !existing) {
        res.json(createSuccessResponse(null, "No vote recorded yet."));
        return;
      }

      const vote = await getVisitorInitiativeDecisionVote(existing, getDecisionId(req));
      res.json(
        createSuccessResponse(
          toClientVoteProjection(vote),
          vote ? "Vote loaded." : "No vote recorded yet.",
        ),
      );
    } catch (error) {
      handleServiceError(res, error);
    }
  },
);

/** Pack 04 — Recall: clear the caller's effective vote. */
initiativeCollectiveDecisionVoteRouter.delete(
  "/:decisionId/vote",
  optionalAuthenticationMiddleware,
  async (req, res) => {
    res.set("Cache-Control", "private, no-store");
    try {
      const ballotModeRevision = getBallotModeRevision(req);
      if (req.auth?.id) {
        const identity = await resolveRequestIdentity(req);
        await recallInitiativeDecisionVote(identity, getDecisionId(req), undefined, ballotModeRevision);
        res.json(createSuccessResponse(null, "Vote recalled."));
        return;
      }

      await recallVisitorInitiativeDecisionVote(
        resolveVisitorKey(req), getDecisionId(req), undefined, ballotModeRevision,
      );
      res.json(createSuccessResponse(null, "Visitor vote recalled."));
    } catch (error) {
      handleServiceError(res, error);
    }
  },
);

/** Withdraw one selection, returning only this voter's remaining effective ballot. */
initiativeCollectiveDecisionVoteRouter.delete(
  "/:decisionId/vote/candidates/:candidateId",
  optionalAuthenticationMiddleware,
  async (req, res) => {
    res.set("Cache-Control", "private, no-store");
    try {
      const ballotModeRevision = getBallotModeRevision(req);
      const { candidateId: routeCandidateId } = req.params;
      const candidateId = Array.isArray(routeCandidateId)
        ? (routeCandidateId[0] ?? "")
        : (routeCandidateId ?? "");
      const vote = req.auth?.id
        ? await removeInitiativeDecisionVoteCandidate(
            await resolveRequestIdentity(req), getDecisionId(req), candidateId, undefined, ballotModeRevision,
          )
        : await removeVisitorInitiativeDecisionVoteCandidate(
            resolveVisitorKey(req), getDecisionId(req), candidateId, undefined, ballotModeRevision,
          );
      res.json(createSuccessResponse(toClientVoteProjection(vote), "Vote updated."));
    } catch (error) {
      handleServiceError(res, error);
    }
  },
);

/** Authenticated workspace write gate — same cast, for clients that require the gate. */
initiativeCollectiveDecisionVoteRouter.post(
  "/:decisionId/vote/authenticated",
  ...authenticatedWorkspaceWriteMiddleware,
  async (req, res) => {
    res.set("Cache-Control", "private, no-store");
    try {
      const input = {
        ...validateCastInitiativeDecisionVoteInput(req.body),
        ballotModeRevision: getBallotModeRevision(req),
      };
      const identity = await resolveRequestIdentity(req);
      const vote = await castOrUpdateInitiativeDecisionVote(identity, getDecisionId(req), input);

      res.status(201).json(createSuccessResponse(toClientVoteProjection(vote), "Vote recorded."));
    } catch (error) {
      handleServiceError(res, error);
    }
  },
);

export default initiativeCollectiveDecisionVoteRouter;
