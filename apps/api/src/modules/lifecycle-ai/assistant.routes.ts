import { Router, type Response } from "express";

import type { HumanityUnionAssistantSurfaceId, InitiativeLifecycleStageId } from "@hu/types";
import { isHumanityUnionAssistantSurfaceId } from "@hu/types";

import { AuthenticationRequiredError } from "../auth/auth.errors.js";
import { authenticationMiddleware } from "../auth/auth.middleware.js";
import { createSuccessResponse } from "../../shared/http-response.js";
import { resolveRequestIdentity } from "../initiatives/identity/resolve-request-identity.js";
import { resolvePetitionMutationActor } from "../petition/petition-mutation-authorization.js";

import {
  resolveLifecycleAiHttpStatus,
  toLifecycleAiPublicMessage,
} from "./lifecycle-ai.errors.js";
import { assistantAssistRateLimiter } from "./assistant-rate-limit.js";
import { anonymousAssistantAssistAllowed, anonymousAssistantSessionAllowed } from "./assistant-page-context.js";
import {
  getHumanityUnionAssistantSessionContext,
  requestHumanityUnionAssistantAssist,
  type PlatformAssistantAssistBody,
} from "./platform-assistant.service.js";
import type { RequestIdentity } from "../initiatives/identity/request-identity.types.js";

/**
 * Canonical Humanity Union Assistant HTTP surface (Pack 02).
 * Mounted at `/api/v1/assistant`. Uses the same LifecycleAiProvider seam.
 */
const assistantRouter = Router();

function createFailureResponse(message: string) {
  return {
    success: false,
    data: null,
    meta: {},
    links: {},
    message,
  };
}

function handleServiceError(res: Response, error: unknown): void {
  if (error instanceof AuthenticationRequiredError) {
    res.status(401).json(createFailureResponse("Authentication required."));
    return;
  }

  const message = toLifecycleAiPublicMessage(error);
  res.status(resolveLifecycleAiHttpStatus(error)).json(createFailureResponse(message));
}

function anonymousAssistantIdentity(): RequestIdentity {
  return { participantId: "" };
}

assistantRouter.get("/session-context", authenticationMiddleware, async (req, res) => {
  const pagePath = typeof req.query.pagePath === "string" ? req.query.pagePath : undefined;
  if (!req.auth?.id && !anonymousAssistantSessionAllowed(pagePath)) {
    res.status(401).json(createFailureResponse("Authentication required."));
    return;
  }

  try {
    const identity = req.auth?.id ? await resolveRequestIdentity(req) : anonymousAssistantIdentity();
    const surfaceRaw = typeof req.query.surfaceId === "string" ? req.query.surfaceId : "";
    const initiativeId =
      typeof req.query.initiativeId === "string" ? req.query.initiativeId : undefined;
    const stageId =
      typeof req.query.stageId === "string"
        ? (req.query.stageId as InitiativeLifecycleStageId)
        : undefined;

    if (!isHumanityUnionAssistantSurfaceId(surfaceRaw)) {
      res.status(400).json(createFailureResponse("This Assistant request could not be completed."));
      return;
    }

    const context = await getHumanityUnionAssistantSessionContext(identity, {
      surfaceId: surfaceRaw,
      initiativeId,
      stageId,
      pagePath,
    });

    res.json(createSuccessResponse(context, "Humanity Union Assistant ready."));
  } catch (error) {
    handleServiceError(res, error);
  }
});

assistantRouter.post(
  "/assist",
  authenticationMiddleware,
  assistantAssistRateLimiter,
  async (req, res) => {
  const body = req.body as PlatformAssistantAssistBody;
  if (
    !req.auth?.id &&
    !anonymousAssistantAssistAllowed({
      pagePath: body?.pagePath,
      operation: body?.operation,
      draftId: body?.draftId,
      currentDraftExcerpt: body?.currentDraftExcerpt,
    })
  ) {
    res.status(401).json(createFailureResponse("Authentication required."));
    return;
  }

  try {
    // HU-LC-05C.4B.2 — a Petition working draft needs a verified, non-bootstrap Participant.
    const identity = !req.auth?.id
      ? anonymousAssistantIdentity()
      : body?.draftId !== undefined && body?.draftId !== null
        ? await resolvePetitionMutationActor(req)
        : await resolveRequestIdentity(req);

    if (!isHumanityUnionAssistantSurfaceId(body.surfaceId)) {
      res.status(400).json(createFailureResponse("This Assistant request could not be completed."));
      return;
    }

    const result = await requestHumanityUnionAssistantAssist(identity, {
      ...body,
      surfaceId: body.surfaceId as HumanityUnionAssistantSurfaceId,
    });

    res.json(
      createSuccessResponse(
        result,
        result.outOfScope
          ? "Assistant stayed within Humanity Union scope."
          : "Humanity Union Assistant suggestion ready. Review before editing your draft.",
      ),
    );
  } catch (error) {
    handleServiceError(res, error);
  }
},
);

export default assistantRouter;
