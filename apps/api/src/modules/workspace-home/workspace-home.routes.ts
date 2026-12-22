import { Router, type Response } from "express";

/** @deprecated Legacy initiative-centric Workspace home. Canonical MVP read model: GET /api/v1/workspace */

import {
  createFailureResponse,
  createSuccessResponse,
  sendUnexpectedRequestError,
} from "../../shared/http-response.js";
import { requireJwtAuthenticationMiddleware } from "../auth/auth.middleware.js";
import { AuthenticationRequiredError } from "../auth/auth.errors.js";
import { getMemberById } from "../member/member-access.js";
import { resolveRequestIdentity } from "../initiatives/identity/resolve-request-identity.js";
import { buildAlliesSummary, getWorkspaceHomeForParticipant } from "./workspace-home.service.js";

const workspaceHomeRouter = Router();

function sendAuthenticationRequired(res: Response): void {
  res.status(401).json(createFailureResponse("Authentication required.", {
    code: "AUTHENTICATION_REQUIRED",
  }));
}

function handleWorkspaceHomeError(res: Response, error: unknown, operation: string): void {
  if (error instanceof AuthenticationRequiredError) {
    sendAuthenticationRequired(res);
    return;
  }

  sendUnexpectedRequestError(res, error, operation);
}

workspaceHomeRouter.get("/home", requireJwtAuthenticationMiddleware, async (req, res: Response) => {
  if (!req.auth?.id) {
    sendAuthenticationRequired(res);
    return;
  }

  try {
    const identity = await resolveRequestIdentity(req);
    const member = req.auth.memberId ? await getMemberById(req.auth.memberId) : null;
    const displayName = member?.profile.displayName ?? req.auth.email.split("@")[0] ?? "Member";

    const home = await getWorkspaceHomeForParticipant({
      identity,
      userId: req.auth.id,
      displayName,
    });

    res.json(createSuccessResponse(home, "Workspace home loaded."));
  } catch (error) {
    handleWorkspaceHomeError(res, error, "workspace.home");
  }
});

/**
 * Communication UX Pack 03.3.1 Part 4/11 — the Workspace Messages "Active
 * Allies" panel's dedicated read. Reuses the exact same `buildAlliesSummary`
 * aggregation as the full `/home` payload above (no duplicate service,
 * projection, or query), but as its own small route so the Messages page
 * never has to run every unrelated `/home` query (initiatives, decision
 * sessions, statistics, etc.) just to render this one panel.
 */
workspaceHomeRouter.get(
  "/home/allies",
  requireJwtAuthenticationMiddleware,
  async (req, res: Response) => {
    if (!req.auth?.id) {
      sendAuthenticationRequired(res);
      return;
    }

    try {
      const identity = await resolveRequestIdentity(req);
      const allies = await buildAlliesSummary(identity.participantId);

      res.json(createSuccessResponse(allies, "Active Allies loaded."));
    } catch (error) {
      handleWorkspaceHomeError(res, error, "workspace.active_allies");
    }
  },
);

export default workspaceHomeRouter;
