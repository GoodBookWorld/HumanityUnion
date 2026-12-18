import { Router } from "express";
import { resolveInitiativeLifecycleProfile } from "@hu/types";

import { createSuccessResponse } from "../../shared/http-response.js";
import { ordinaryPublicNoStore } from "../../shared/ordinary-public-no-store.js";
import { getPreparedSocialPreview } from "../social-preview/social-preview.service.js";
import { resolveInitiativeSocialPreviewSource } from "../social-preview/social-preview-source.js";
import { getInitiativeById } from "./initiative.store.js";
import {
  canExposePublicInitiativeProjection,
  toPublicInitiativeProjection,
} from "./public-initiative.projection.js";

const publicInitiativeRouter = Router();

publicInitiativeRouter.use(ordinaryPublicNoStore);

function createFailureResponse(message: string) {
  return {
    success: false,
    data: null,
    meta: {},
    links: {},
    message,
  };
}

publicInitiativeRouter.get("/:initiativeId", async (req, res) => {
  const initiative = getInitiativeById(req.params.initiativeId);

  if (!initiative) {
    res.status(404).json(createFailureResponse("Initiative not found."));
    return;
  }

  if (!canExposePublicInitiativeProjection(initiative)) {
    res.status(404).json(createFailureResponse("Initiative not found."));
    return;
  }

  const [projection, socialImage] = await Promise.all([
    toPublicInitiativeProjection(initiative),
    getPreparedSocialPreview(resolveInitiativeSocialPreviewSource(initiative.metadata)),
  ]);
  res.json(createSuccessResponse({
    ...projection,
    lifecycleProfile: resolveInitiativeLifecycleProfile(initiative.lifecycleProfile),
    ...(socialImage ? { socialImage } : {}),
  }, "Public initiative loaded."));
});

export default publicInitiativeRouter;
