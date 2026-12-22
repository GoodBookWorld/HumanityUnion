import { Router } from "express";

import { authenticationMiddleware } from "../../auth/auth.middleware.js";
import {
  createFailureResponse,
  createSuccessResponse,
  sendUnexpectedRequestError,
} from "../../../shared/http-response.js";
import { getWorkspaceOverviewForMember } from "../application/workspace-query.service.js";
import {
  WorkspaceMemberNotRegisteredError,
  WorkspaceQueryUnavailableError,
} from "../workspace.errors.js";

const workspaceRouter = Router();

/** Canonical MVP Workspace read endpoint — projection-only, no legacy initiative data. */
workspaceRouter.get("/", authenticationMiddleware, async (req, res) => {
  if (!req.auth?.memberId) {
    res.status(401).json(createFailureResponse("Authentication required.", {
      code: "AUTHENTICATION_REQUIRED",
    }));
    return;
  }

  try {
    const overview = await getWorkspaceOverviewForMember(req.auth.memberId);

    res.json(createSuccessResponse(overview, "Workspace overview loaded."));
  } catch (error) {
    if (error instanceof WorkspaceMemberNotRegisteredError) {
      res.status(403).json(createFailureResponse(
        "Registered Member record is required to access Workspace.",
        { code: error.code },
      ));
      return;
    }

    if (error instanceof WorkspaceQueryUnavailableError) {
      sendUnexpectedRequestError(res, error, "workspace.overview", 503);
      return;
    }

    sendUnexpectedRequestError(res, error, "workspace.overview");
  }
});

export default workspaceRouter;
